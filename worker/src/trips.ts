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
export interface TripsCalendar {
  at: string;
  items: TripsCalendarItem[];
  snap?: string;
  /** True when the newest snapshot was incomplete and an older complete one is served. */
  stale?: boolean;
  windows?: unknown;
  tz?: string;
  /** Set when no complete snapshot could be read. The client keeps its cached copy when this is present. */
  error?: string;
}
export type PlanType = 'restaurant' | 'hotel' | 'activity';
export type PlanStatus = 'idea' | 'trying' | 'booked' | 'failed' | 'needsok' | 'cancelled';
export interface TripsRef { name: string; start: string; end: string; destination: string }
/** One planned or suggested item of a trip: a restaurant meal, a hotel idea or an activity. A later rev replaces an earlier one. */
export interface TripsPlanItem { id: string; rev: string; type: PlanType; title: string; trip: TripsRef; day: string; meal: string; time: string; status: PlanStatus; note: string; url: string }
/** One section of a trip guide. A guide is complete when sections 1..of of its newest rev are all present. */
export interface TripsGuideSection { id: string; rev: string; n: number; of: number; title: string; trip: TripsRef; heading: string; body: string; at: string }
export interface TripsFeed {
  bookings: TripsBooking[];
  calendar: TripsCalendar;
  items?: TripsPlanItem[];
  guides?: TripsGuideSection[];
  planError?: string;
}
export const CAL_MAX = 500;
const PAGES = 12;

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

const PLAN_TYPES = ['restaurant', 'hotel', 'activity'];
const PLAN_STATUS = ['idea', 'trying', 'booked', 'failed', 'needsok', 'cancelled'];
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
/** Only web addresses are kept as links. */
const link = (v: unknown): string => {
  const t = s(v, 300);
  return /^https:\/\/[^\s]+$/i.test(t) ? t : '';
};
const tripRef = (v: any): TripsRef => {
  const t = v && typeof v === 'object' ? v : {};
  return { name: s(t.name, 80), start: day(t.start), end: day(t.end), destination: s(t.destination, 60) };
};

export function parsePlanItem(page: NotionPage): TripsPlanItem | null {
  const p = readJson(page);
  if (!p || typeof p !== 'object') return null;
  const id = typeof p.id === 'string' && ID.test(p.id) ? p.id : '';
  const rev = typeof p.rev === 'string' || typeof p.rev === 'number' ? String(p.rev).slice(0, 20) : '';
  if (!id || !/^\d+$/.test(rev) || !PLAN_TYPES.includes(p.type) || !PLAN_STATUS.includes(p.status)) return null;
  const title = s(p.title, 120);
  if (!title) return null;
  return { id, rev, type: p.type, title, trip: tripRef(p.trip), day: day(p.day), meal: s(p.meal, 20), time: s(p.time, 20), status: p.status, note: s(p.note, 400), url: link(p.url) };
}

export function parseGuideSection(page: NotionPage): TripsGuideSection | null {
  const p = readJson(page);
  if (!p || typeof p !== 'object') return null;
  const id = typeof p.id === 'string' && ID.test(p.id) ? p.id : '';
  const rev = typeof p.rev === 'string' || typeof p.rev === 'number' ? String(p.rev).slice(0, 20) : '';
  const n = p.n, of = p.of;
  if (!id || !/^\d+$/.test(rev) || !Number.isInteger(n) || !Number.isInteger(of) || n < 1 || of < 1 || of > 40 || n > of) return null;
  const body = typeof p.body === 'string' ? p.body.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1900) : '';
  const heading = s(p.heading, 100);
  if (!heading && !body) return null;
  return { id, rev, n, of, title: s(p.title, 100), trip: tripRef(p.trip), heading, body, at: stamp(p.at) };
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

async function all(notion: NotionClient, db: string, filter: unknown): Promise<NotionPage[]> {
  const out: NotionPage[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < PAGES; i++) {
    const r = await notion.queryPage(db, { filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...r.results);
    if (!r.has_more || !r.next_cursor) return out;
    cursor = r.next_cursor;
  }
  throw new Error('Too many rows to read completely.');
}

interface Commit { snap: string; count: number; at: string; windows: unknown; tz: string }
function parseCommit(page: NotionPage): Commit | null {
  const p = readJson(page);
  if (!p || typeof p !== 'object') return null;
  const snap = s(p.snap, 60);
  const count = p.count;
  const at = stamp(p.at);
  if (!snap || !/^[A-Za-z0-9_.:-]+$/.test(snap) || !Number.isInteger(count) || count < 0 || count > CAL_MAX || !at) return null;
  return { snap, count, at, windows: Array.isArray(p.windows) ? p.windows.slice(0, 50) : [], tz: s(p.tz, 40) };
}

/** A calendar snapshot is visible only through its commit marker, and only when every counted row can be read back. */
async function readCalendar(notion: NotionClient, db: string): Promise<TripsCalendar> {
  try {
    const marked = await all(notion, db, { and: [eq('Kind', 'calendar-commit'), { property: 'Status', select: { equals: 'Active' } }] });
    const commits = marked
      .map(parseCommit)
      .filter((c): c is Commit => !!c)
      .sort((x, y) => y.at.localeCompare(x.at));
    if (marked.length === 0) return { at: '', items: [] };
    for (let i = 0; i < Math.min(commits.length, 3); i++) {
      const c = commits[i];
      const rows = await all(notion, db, { and: [eq('Kind', 'calendar'), { property: 'Key', rich_text: { starts_with: c.snap + '|' } }] });
      if (rows.length > CAL_MAX) continue;
      const seen = new Map<string, TripsCalendarItem>();
      for (const page of rows) {
        const key = plain(page.properties['Key']);
        const it = key.startsWith(c.snap + '|') ? parseCalendarItem(page) : null;
        if (it) seen.set(key, it);
      }
      if (seen.size !== c.count || rows.length !== c.count) continue;
      const items = [...seen.values()].sort((a, b) => a.start.localeCompare(b.start));
      return { at: c.at, items, snap: c.snap, stale: i > 0 || marked.length !== commits.length, windows: c.windows, tz: c.tz };
    }
    return { at: '', items: [], error: 'No complete calendar snapshot could be read.' };
  } catch {
    return { at: '', items: [], error: 'The calendar could not be read.' };
  }
}

/** Plan items and guide sections stay Active until Instinct supersedes them. They are read, never acknowledged or changed here. */
async function readPlan(notion: NotionClient, db: string): Promise<{ items: TripsPlanItem[]; guides: TripsGuideSection[]; planError?: string }> {
  try {
    const rowsI = await all(notion, db, { and: [eq('Kind', 'trip-item'), eq('Status', 'Active')] });
    const rowsG = await all(notion, db, { and: [eq('Kind', 'trip-guide'), eq('Status', 'Active')] });
    const items = rowsI.map(parsePlanItem).filter((x): x is TripsPlanItem => !!x).slice(0, 300);
    const guides = rowsG.map(parseGuideSection).filter((x): x is TripsGuideSection => !!x).slice(0, 400);
    return { items, guides };
  } catch {
    return { items: [], guides: [], planError: 'The trip plan could not be read.' };
  }
}

export async function tripsFeed(notion: NotionClient, db: string): Promise<TripsFeed> {
  const pending = await all(notion, db, { and: [eq('Kind', 'booking'), eq('Status', 'Pending')] });
  const bookings = pending.map(parseBooking).filter((b): b is TripsBooking => !!b);
  return { bookings, calendar: await readCalendar(notion, db), ...(await readPlan(notion, db)) };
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
