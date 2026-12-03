// "After the event": of the people you met at one event, who has been followed up since?
import { addDays } from './people';
import { pageTitle, type NotionClient, type NotionPage } from './notion';

export interface FollowupDeps {
  notion: NotionClient;
  eventsDb: string;
  interactionsDb: string;
  meetingsDb?: string;
}

export interface Contact {
  date: string; // YYYY-MM-DD
  type: string; // interaction type, or '' ; 'Meeting' for the Meetings database
  direction: string; // '', Outbound or Inbound
}

/** Only people with a contact after the event are listed. 'reply': so far only they wrote to you. */
export interface FollowupStatus {
  state: 'done' | 'reply';
  date: string;
  type: string;
}

export interface FollowupRequest {
  name: string;
  date: string; // the start date the app knows, '' if none; tells apart two events with the same name
  ids: string[];
  today: string;
}

const ID = /^[0-9a-z-]{6,40}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REMOTE = ['Call', 'Online call', 'WhatsApp / Message', 'Email', 'LinkedIn', 'Meeting'];
const WRITTEN = ['WhatsApp / Message', 'LinkedIn', 'Email'];

export function parseFollowups(raw: unknown, fallbackToday: string): FollowupRequest | string {
  if (!raw || typeof raw !== 'object') return 'Body must be a JSON object.';
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 200) : '';
  if (!name) return 'Send the name of the event.';
  const ids = o.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200 || !ids.every((x) => typeof x === 'string' && ID.test(x))) return 'Send the ids of 1 to 200 people.';
  const date = typeof o.date === 'string' && DAY.test(o.date) ? o.date : '';
  const today = typeof o.today === 'string' && DAY.test(o.today) ? o.today : fallbackToday;
  return { name, date, ids: [...new Set(ids as string[])], today };
}

/**
 * Does this contact count as following up an event that ended on `end`?
 * A message, email, call or meeting counts from the next day, and a message you sent already on the last day. "In person"
 * (or no type) only from the third day, because "I met them" is often written down a day or two late. An "Event" entry is
 * the meeting itself and never counts.
 */
export function countsAsFollowup(c: Contact, end: string, today: string): boolean {
  if (!c.date || c.date > today || c.type === 'Event') return false;
  if (c.date === end && c.direction === 'Outbound' && WRITTEN.includes(c.type)) return true;
  return c.date > (REMOTE.includes(c.type) ? end : addDays(end, 2));
}

export function followupState(contacts: Contact[], end: string, today: string): FollowupStatus | null {
  const found = contacts.filter((c) => countsAsFollowup(c, end, today)).sort((a, b) => b.date.localeCompare(a.date));
  if (!found.length) return null;
  const mine = found.find((c) => c.direction !== 'Inbound');
  const c = mine ?? found[0];
  return { state: mine ? 'done' : 'reply', date: c.date, type: c.type };
}

const bare = (id: string) => id.replace(/-/g, '').toLowerCase();

async function since(notion: NotionClient, db: string, peopleProp: string, ids: string[], after: string): Promise<NotionPage[]> {
  const out: NotionPage[] = [];
  // Notion accepts at most 100 conditions in one "or"; 50 keeps the request small.
  for (let i = 0; i < ids.length; i += 50) {
    const filter = { and: [{ property: 'Date', date: { on_or_after: after } }, { or: ids.slice(i, i + 50).map((id) => ({ property: peopleProp, relation: { contains: id } })) }] };
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await notion.queryPage(db, { filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
      out.push(...res.results);
      cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
    } while (cursor && ++pages < 5);
  }
  return out;
}

export async function eventFollowups(d: FollowupDeps, f: FollowupRequest): Promise<{ start: string; end: string; status: Record<string, FollowupStatus> } | null> {
  const named = (await d.notion.queryAll(d.eventsDb, 300)).filter((p) => pageTitle(p, 'Name').trim() === f.name);
  const startOf = (p: NotionPage) => (p.properties.Date?.date?.start ?? '').slice(0, 10);
  const event = named.find((p) => startOf(p) === f.date) ?? named[0];
  if (!event) return null;
  const start = startOf(event);
  const end = (event.properties.Date?.date?.end ?? '').slice(0, 10) || start;
  const status: Record<string, FollowupStatus> = {};
  if (!end) return { start, end, status }; // without a date there is no "after"

  const interactions = await since(d.notion, d.interactionsDb, 'People', f.ids, end);
  // A Meetings database the app cannot see must not hide the interactions.
  const meetings = d.meetingsDb ? await since(d.notion, d.meetingsDb, 'Attendees', f.ids, addDays(end, 1)).catch(() => []) : [];

  const byPerson = new Map<string, Contact[]>(f.ids.map((id) => [bare(id), []]));
  const add = (page: NotionPage, prop: string, c: Omit<Contact, 'date'>) => {
    const date = (page.properties.Date?.date?.start ?? '').slice(0, 10);
    for (const r of page.properties[prop]?.relation ?? []) byPerson.get(bare(r.id))?.push({ ...c, date });
  };
  for (const p of interactions) add(p, 'People', { type: p.properties.Type?.select?.name ?? '', direction: p.properties.Direction?.select?.name ?? '' });
  for (const p of meetings) add(p, 'Attendees', { type: 'Meeting', direction: '' });

  for (const id of f.ids) {
    const s = followupState(byPerson.get(bare(id)) ?? [], end, f.today);
    if (s) status[id] = s;
  }
  return { start, end, status };
}
