// Trips inbox: bookings and calendar copies that Instinct writes into a private Notion database, delivered to the Trips app
// when it opens. The service only reads and acknowledges rows; it never reads the contents of a booking beyond a fixed field list.
// Booking PINs and payment details have no field here, so they cannot be passed on even if a row contained them.
import { P, plain, type NotionClient, type NotionPage } from './notion';

export interface TripsFlight { label: string; date: string; route: string; times: string; flight: string; ref: string; seat: string }
export interface TripsHotel { name: string; conf: string; checkin: string; addr: string; inDate: string; outDate: string }
export interface TripsBooking {
  id: string;
  key: string;
  summary: string;
  op: 'add' | 'update' | 'cancel';
  type: 'flight' | 'hotel';
  provider: string;
  trip: { name: string; start: string; end: string; destination: string };
  flight: TripsFlight | null;
  hotel: TripsHotel | null;
}
export interface TripsCalendarItem { id: string; start: string; end: string; title: string; allDay: boolean; calendar: string }
export interface TripsFeed {
  bookings: TripsBooking[];
  calendar: { at: string; items: TripsCalendarItem[] };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/;
const s = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const day = (v: unknown): string => (typeof v === 'string' && DAY.test(v) ? v : '');
const stamp = (v: unknown): string => (typeof v === 'string' && STAMP.test(v) ? v : '');
/** Addresses are shown as plain text and turned into a maps link by the app, so a web address is never accepted here. */
const addr = (v: unknown): string => {
  const t = s(v, 200);
  return /^[a-z][a-z0-9+.-]*:/i.test(t) ? '' : t;
};

const readJson = (page: NotionPage): any => {
  try {
    return JSON.parse(plain(page.properties['Payload']));
  } catch {
    return null;
  }
};

export function parseBooking(page: NotionPage): TripsBooking | null {
  const p = readJson(page);
  if (!p || typeof p !== 'object') return null;
  const type = p.type === 'flight' || p.type === 'hotel' ? p.type : null;
  const op = p.op === 'update' || p.op === 'cancel' ? p.op : 'add';
  const key = s(plain(page.properties['Key']), 160);
  if (!type || !key) return null;
  const t = p.trip && typeof p.trip === 'object' ? p.trip : {};
  const f = p.flight && typeof p.flight === 'object' ? p.flight : null;
  const h = p.hotel && typeof p.hotel === 'object' ? p.hotel : null;
  const flight: TripsFlight | null =
    type === 'flight' && f
      ? { label: s(f.label, 30), date: day(f.date), route: s(f.route, 40), times: s(f.times, 40), flight: s(f.flight, 40), ref: s(f.ref, 20), seat: s(f.seat, 10) }
      : null;
  const hotel: TripsHotel | null =
    type === 'hotel' && h
      ? { name: s(h.name, 120), conf: s(h.conf, 40), checkin: s(h.checkin, 160), addr: addr(h.addr), inDate: day(h.inDate), outDate: day(h.outDate) }
      : null;
  if (!flight && !hotel) return null;
  return {
    id: page.id,
    key,
    summary: s(plain(page.properties['Name']), 160),
    op,
    type,
    provider: s(p.provider, 40),
    trip: { name: s(t.name, 80), start: day(t.start), end: day(t.end), destination: s(t.destination, 60) },
    flight,
    hotel,
  };
}

export function parseCalendarItem(page: NotionPage): TripsCalendarItem | null {
  const p = readJson(page);
  if (!p || typeof p !== 'object') return null;
  const start = stamp(p.start);
  const id = s(p.id, 120);
  if (!start || !id) return null;
  return { id, start, end: stamp(p.end), title: s(p.title, 120), allDay: p.allDay === true, calendar: s(p.calendar, 40) };
}

const eq = (property: string, name: string) => ({ property, select: { equals: name } });

export async function tripsFeed(notion: NotionClient, db: string): Promise<TripsFeed> {
  const [pending, active] = await Promise.all([
    notion.query(db, { and: [eq('Kind', 'booking'), eq('Status', 'Pending')] }, 100),
    notion.query(db, { and: [eq('Kind', 'calendar'), eq('Status', 'Active')] }, 100),
  ]);
  const bookings = pending.map(parseBooking).filter((b): b is TripsBooking => !!b);
  const items: TripsCalendarItem[] = [];
  let at = '';
  for (const page of active) {
    const it = parseCalendarItem(page);
    if (!it) continue;
    items.push(it);
    const copied: string = page.properties['Copied']?.date?.start ?? '';
    if (copied > at) at = copied;
  }
  items.sort((a, b) => a.start.localeCompare(b.start));
  return { bookings, calendar: { at, items: items.slice(0, 300) } };
}

export function parseAck(raw: unknown): string[] | string {
  const ids = (raw as { ids?: unknown })?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50) return 'ids must be a list of 1 to 50 booking ids.';
  if (!ids.every((i) => typeof i === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(i))) return 'ids must be Notion page ids.';
  return ids as string[];
}

const dashless = (x: string) => x.replace(/-/g, '');

/** Marks delivered bookings as applied, once the phone has saved them. Only pending booking rows of the inbox can be touched. */
export async function ackBookings(notion: NotionClient, db: string, ids: string[]): Promise<{ applied: string[]; skipped: string[] }> {
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const id of ids) {
    const page = await notion.getPage(id);
    const inInbox = !!page.parent?.database_id && dashless(page.parent.database_id) === dashless(db);
    const kind = page.properties['Kind']?.select?.name;
    const status = page.properties['Status']?.select?.name;
    if (!inInbox || kind !== 'booking' || (status !== 'Pending' && status !== 'Applied')) {
      skipped.push(id);
      continue;
    }
    if (status === 'Pending') await notion.updatePage(id, { Status: P.select('Applied') });
    applied.push(id);
  }
  return { applied, skipped };
}
