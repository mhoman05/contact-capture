// Fix or delete a logged entry from the app: a row of Interactions, or of Meetings (the calendar log).
// Only what you changed is written, so the rest of the Notion page stays as it is.
import { autoTitle, DIRECTIONS, INTERACTION_TYPES, joinNames } from './interactions';
import { truncate } from './normalize';
import { P, pageTitle, plain, type NotionClient, type NotionPage } from './notion';
import { addDays } from './people';

export interface EntryDeps {
  notion: NotionClient;
  peopleDb: string;
  interactionsDb: string;
  meetingsDb?: string;
}

export type EntryKind = 'interaction' | 'meeting';

export interface Entry {
  id: string;
  url: string;
  kind: EntryKind;
  title: string;
  type: string;
  date: string; // YYYY-MM-DD or ''
  summary: string;
  direction: string;
  needs_followup: boolean;
  person_ids: string[];
  people_locked: boolean; // too many people to change here without losing some
}

export interface EntryEdit {
  id: string;
  type?: string;
  date?: string;
  title?: string; // '' = make it again from the type and the names
  summary?: string;
  direction?: string;
  needs_followup?: boolean;
  add_people: string[];
  remove_people: string[];
}

export class EntryError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const ID = /^[0-9a-z-]{6,40}$/i;
const MAX_PEOPLE = 10; // what the app can show and tick
export const isEntryId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

export function parseEdit(raw: unknown): EntryEdit | string {
  if (!raw || typeof raw !== 'object') return 'Body must be a JSON object.';
  const o = raw as Record<string, unknown>;
  if (!isEntryId(o.id)) return 'Send the id of the entry.';
  const edit: EntryEdit = { id: o.id, add_people: [], remove_people: [] };
  if (o.type !== undefined) {
    if (typeof o.type !== 'string' || !INTERACTION_TYPES.includes(o.type)) return `Type must be one of: ${INTERACTION_TYPES.join(', ')}.`;
    edit.type = o.type;
  }
  if (o.date !== undefined) {
    if (typeof o.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) return 'The date must look like 2026-10-28.';
    edit.date = o.date;
  }
  if (o.title !== undefined) {
    if (typeof o.title !== 'string' || o.title.trim().length > 150) return 'The title is too long (150 characters at most).';
    edit.title = o.title.trim();
  }
  if (o.summary !== undefined) {
    // never cut silently: this replaces what is there
    if (typeof o.summary !== 'string' || o.summary.trim().length > 1900) return 'The text is too long (1900 characters at most).';
    edit.summary = o.summary.trim();
  }
  if (o.direction !== undefined) {
    if (typeof o.direction !== 'string' || (o.direction && !DIRECTIONS.includes(o.direction))) return 'Direction must be Outbound or Inbound.';
    edit.direction = o.direction;
  }
  if (o.needs_followup !== undefined) edit.needs_followup = o.needs_followup === true;
  for (const key of ['add_people', 'remove_people'] as const) {
    const list = o[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > MAX_PEOPLE || !list.every(isEntryId)) return 'Send the ids of the people to add or remove.';
    edit[key] = [...new Set(list as string[])];
  }
  if (Object.keys(edit).length === 3 && !edit.add_people.length && !edit.remove_people.length) return 'Nothing to change.';
  return edit;
}

const bare = (id: string) => id.replace(/-/g, '').toLowerCase();
const inDb = (page: NotionPage, db?: string) => !!db && !!page.parent?.database_id && bare(page.parent.database_id) === bare(db);
const peopleProp = (kind: EntryKind) => (kind === 'meeting' ? 'Attendees' : 'People');
const titleProp = (kind: EntryKind) => (kind === 'meeting' ? 'Name' : 'Title');
const textProp = (kind: EntryKind) => (kind === 'meeting' ? 'Topics Discussed' : 'Summary');
const related = (page: NotionPage, kind: EntryKind): string[] => (page.properties[peopleProp(kind)]?.relation ?? []).map((r: any) => r.id);

/**
 * The note the daily email check puts at the end of an email it logged. It logs the thread again unless some entry
 * still carries that note, and it does not look in Notion's trash.
 */
export function mailThread(summary: string): { id: string; note: string } | null {
  const m = summary.match(/Auto-logged from Gmail: thread ([0-9a-zA-Z_-]+).*$/s);
  return m ? { id: m[1]!, note: m[0].trim() } : null;
}
const threadOf = (page: NotionPage, kind: EntryKind) => (kind === 'interaction' ? mailThread(plain(page.properties.Summary)) : null);
const IGNORED = 'Deleted in Pocket CRM. Kept, without people, so the daily email check does not log this thread again.';

/** The page, refused unless it is a row of Interactions or Meetings: the app can never touch anything else with this. */
async function locate(d: EntryDeps, id: string): Promise<{ page: NotionPage; kind: EntryKind }> {
  const page = await d.notion.getPage(id);
  if (inDb(page, d.interactionsDb)) return { page, kind: 'interaction' };
  if (inDb(page, d.meetingsDb)) return { page, kind: 'meeting' };
  throw new EntryError('That entry is not in your Interactions or Meetings database.', 404);
}

function toEntry(page: NotionPage, kind: EntryKind): Entry {
  const p = page.properties;
  const ids = related(page, kind);
  return {
    id: page.id,
    url: page.url,
    kind,
    title: pageTitle(page, titleProp(kind)),
    type: kind === 'meeting' ? 'Meeting' : (p.Type?.select?.name ?? ''),
    date: (p.Date?.date?.start ?? '').slice(0, 10),
    summary: plain(p[textProp(kind)]).trim(),
    direction: kind === 'meeting' ? '' : (p.Direction?.select?.name ?? ''),
    needs_followup: !!p['Needs follow-up']?.checkbox,
    person_ids: ids,
    people_locked: !!p[peopleProp(kind)]?.has_more || ids.length > MAX_PEOPLE,
  };
}

/** The entry as it is in Notion now, and whether its page has something written in it. */
export async function readEntry(d: EntryDeps, id: string): Promise<Entry & { has_notes: boolean }> {
  const { page, kind } = await locate(d, id);
  if (page.archived) throw new EntryError('This entry has already been deleted in Notion.', 404);
  const has_notes = await d.notion.hasContent(page.id).catch(() => true); // not known: warn rather than not
  return { ...toEntry(page, kind), has_notes };
}

/** The same date with another day: a meeting keeps its time, and an end moves along with the start. */
export function moveDate(old: any, day: string): Record<string, unknown> {
  const start: string = old?.start ?? '';
  const out: Record<string, unknown> = { start: day + start.slice(10) };
  if (start && old.end) {
    const shift = Math.round((Date.parse(day) - Date.parse(start.slice(0, 10))) / 864e5);
    out.end = addDays(old.end.slice(0, 10), shift) + old.end.slice(10);
  }
  if (start && old.time_zone) out.time_zone = old.time_zone;
  return out;
}

export async function updateEntry(d: EntryDeps, edit: EntryEdit): Promise<{ entry: Entry; affected: string[] }> {
  const { page, kind } = await locate(d, edit.id);
  if (page.archived) throw new EntryError('This entry has already been deleted in Notion.', 404);
  const old = toEntry(page, kind);
  if (kind === 'meeting' && edit.type !== undefined) throw new EntryError('A meeting from the calendar log keeps its type.');
  // the daily email check would put an earlier date back
  if (edit.date !== undefined && threadOf(page, kind)) throw new EntryError('A logged email keeps the date of the latest message in its thread.');

  const names = new Map<string, string>();
  const nameOf = async (id: string): Promise<string> => {
    const known = names.get(bare(id));
    if (known !== undefined) return known;
    const name = pageTitle(await d.notion.getPage(id), 'Name');
    names.set(bare(id), name);
    return name;
  };
  const titleFor = async (type: string, ids: string[]) => {
    const list: string[] = [];
    for (const id of ids) list.push(await nameOf(id));
    return autoTitle(type, joinNames(list));
  };

  // People are changed by adding and removing, so links the app does not know about are never lost.
  const asked = edit.add_people.length > 0 || edit.remove_people.length > 0;
  if (asked && page.properties[peopleProp(kind)]?.has_more) throw new EntryError('This entry has too many people to change here. Change them in Notion.', 409);
  const gone = new Set(edit.remove_people.map(bare));
  const next = old.person_ids.filter((id) => !gone.has(bare(id)));
  for (const id of edit.add_people) {
    if (next.some((x) => bare(x) === bare(id))) continue;
    const person = await d.notion.getPage(id);
    if (!inDb(person, d.peopleDb)) throw new EntryError('That person is not in your People database.', 404);
    names.set(bare(id), pageTitle(person, 'Name'));
    next.push(person.id);
  }
  if (asked && !next.length) throw new EntryError('An entry needs at least one person.');
  const peopleChanged = asked && (next.length !== old.person_ids.length || next.some((id, i) => bare(id) !== bare(old.person_ids[i])));

  const type = edit.type ?? old.type;
  let title: string | undefined = edit.title || undefined;
  if (edit.title === '') title = await titleFor(type, next);
  else if (edit.title === undefined && (peopleChanged || type !== old.type) && old.person_ids.length <= MAX_PEOPLE) {
    // a title the app wrote ("Call with Ann Adams") follows the change; one written by anyone else stays
    if (old.title === (await titleFor(old.type, old.person_ids))) title = await titleFor(type, next);
  }

  const props: Record<string, unknown> = {};
  if (title !== undefined) props[titleProp(kind)] = P.title(title);
  if (edit.date !== undefined) props.Date = { date: moveDate(page.properties.Date?.date, edit.date) };
  if (peopleChanged) props[peopleProp(kind)] = P.relation(next);
  if (edit.summary !== undefined) props[textProp(kind)] = edit.summary ? P.rich(edit.summary) : { rich_text: [] };
  if (kind === 'interaction') {
    if (edit.type !== undefined) props.Type = P.select(edit.type);
    if (edit.direction !== undefined) props.Direction = edit.direction ? P.select(edit.direction) : { select: null };
    if (edit.needs_followup !== undefined) props['Needs follow-up'] = P.checkbox(edit.needs_followup);
  }
  const updated = Object.keys(props).length ? await d.notion.updatePage(page.id, props) : page;
  const affected = [...old.person_ids];
  for (const id of next) if (!affected.some((x) => bare(x) === bare(id))) affected.push(id);
  return { entry: toEntry(updated, kind), affected };
}

/** A row with nobody on it that still names the thread: it shows in no history and counts as no contact. */
async function ignoreThread(d: EntryDeps, page: NotionPage, mail: { id: string; note: string }): Promise<void> {
  const named = await d.notion.query(d.interactionsDb, { property: 'Summary', rich_text: { contains: `thread ${mail.id}` } }, 20);
  if (named.some((p) => bare(p.id) !== bare(page.id) && !related(p, 'interaction').length)) return;
  const day = (page.properties.Date?.date?.start ?? '').slice(0, 10);
  await d.notion.createPage(d.interactionsDb, {
    Title: P.title(truncate(`Ignored email: ${pageTitle(page, 'Title')}`, 150)),
    Type: P.select('Email'),
    ...(day ? { Date: P.date(day) } : {}),
    Summary: P.rich(truncate(`${IGNORED} ${mail.note}`, 1900)),
    'Needs follow-up': P.checkbox(false),
  });
}

/** Move an entry to Notion's trash (restorable there for 30 days). Deleting it twice is not an error. */
export async function deleteEntry(d: EntryDeps, id: string): Promise<{ id: string; title: string; affected: string[] }> {
  const { page, kind } = await locate(d, id);
  const affected = related(page, kind);
  const mail = threadOf(page, kind);
  // first, so that a failure here leaves the entry where it is; an ignored row itself (nobody on it) can simply go
  if (mail && affected.length) await ignoreThread(d, page, mail);
  if (!page.archived) await d.notion.archivePage(page.id);
  return { id: page.id, title: pageTitle(page, titleProp(kind)), affected };
}
