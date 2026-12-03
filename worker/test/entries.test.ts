import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { moveDate, parseEdit } from '../src/entries';
import worker from '../src/index';
import { FakeNotion, rich, title } from './fake-notion';

describe('checking an edit', () => {
  it('wants an id and something to change', () => {
    expect(typeof parseEdit({})).toBe('string');
    expect(parseEdit({ id: 'page-1' })).toBe('Nothing to change.');
    expect(parseEdit({ id: 'page-1', summary: ' New ' })).toEqual({ id: 'page-1', summary: 'New', add_people: [], remove_people: [] });
  });
  it('refuses a text that would be cut, and unknown types', () => {
    expect(typeof parseEdit({ id: 'page-1', summary: 'x'.repeat(1901) })).toBe('string');
    expect(typeof parseEdit({ id: 'page-1', type: 'Meeting' })).toBe('string');
    expect(typeof parseEdit({ id: 'page-1', date: 'tomorrow' })).toBe('string');
    expect(typeof parseEdit({ id: 'page-1', add_people: ['..'] })).toBe('string');
  });
  it('keeps the time of a meeting when its day changes', () => {
    expect(moveDate({ start: '2026-11-12T10:00:00.000+01:00', end: '2026-11-12T11:00:00.000+01:00' }, '2026-11-14')).toEqual({ start: '2026-11-14T10:00:00.000+01:00', end: '2026-11-14T11:00:00.000+01:00' });
    expect(moveDate({ start: '2026-11-12' }, '2026-11-10')).toEqual({ start: '2026-11-10' });
    expect(moveDate(undefined, '2026-11-10')).toEqual({ start: '2026-11-10' });
  });
});

describe('fixing and deleting a logged entry', () => {
  const env = { ANTHROPIC_API_KEY: 'a', NOTION_TOKEN: 'n', CAPTURE_TOKEN: 'correct horse', NOTION_PEOPLE_DB: 'people-db', NOTION_COMPANIES_DB: 'companies-db', NOTION_INTERACTIONS_DB: 'interactions-db', NOTION_MEETINGS_DB: 'meetings-db' };
  let notion: FakeNotion;
  const real = globalThis.fetch;
  beforeEach(() => {
    notion = new FakeNotion();
    globalThis.fetch = ((i: any, n: any) => notion.fetch(i, n)) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
  });
  const call = (path: string, body?: unknown, token = true) => {
    const headers: Record<string, string> = token ? { Authorization: 'Bearer correct horse' } : {};
    return worker.fetch(new Request(`https://w.test${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  };
  const read = async (res: Response) => (await res.json()) as any;
  const person = (name: string) => notion.seed('people-db', { Name: title(name) });
  const rel = (...ids: string[]) => ({ relation: ids.map((id) => ({ id })) });
  const entry = (titleText: string, ids: string[], extra: Record<string, unknown> = {}) =>
    notion.seed('interactions-db', { Title: title(titleText), Type: { select: { name: 'Call' } }, Date: { date: { start: '2026-11-02' } }, Summary: rich('Old text'), Direction: { select: { name: 'Outbound' } }, People: rel(...ids), ...extra });

  it('needs the access token', async () => {
    expect((await call('/interactions/entry?id=page-1', undefined, false)).status).toBe(401);
    expect((await call('/interactions/update', {}, false)).status).toBe(401);
    expect((await call('/interactions/delete', {}, false)).status).toBe(401);
  });

  it('reads an entry, and says whether its page has notes', async () => {
    const ann = person('Ann Adams');
    const e = entry('Call with Ann Adams', [ann.id]);
    expect((await read(await call(`/interactions/entry?id=${e.id}`))).entry).toMatchObject({ kind: 'interaction', title: 'Call with Ann Adams', type: 'Call', date: '2026-11-02', summary: 'Old text', direction: 'Outbound', person_ids: [ann.id], people_locked: false, has_notes: false });
    e.children = [{ type: 'paragraph' }];
    expect((await read(await call(`/interactions/entry?id=${e.id}`))).entry.has_notes).toBe(true);
  });

  it('writes only what changed', async () => {
    const ann = person('Ann Adams');
    const e = entry('Call with Ann Adams', [ann.id]);
    const res = await call('/interactions/update', { id: e.id, summary: 'New text' });
    expect(res.status).toBe(200);
    expect((await read(res)).entry).toMatchObject({ summary: 'New text', title: 'Call with Ann Adams', type: 'Call', date: '2026-11-02', direction: 'Outbound' });
  });

  it('swaps the wrong person, and a title the app wrote follows', async () => {
    const ann = person('Ann Adams');
    const bob = person('Bob Brown');
    const e = entry('Call with Ann Adams', [ann.id]);
    const out = await read(await call('/interactions/update', { id: e.id, add_people: [bob.id], remove_people: [ann.id] }));
    expect(out.entry).toMatchObject({ title: 'Call with Bob Brown', person_ids: [bob.id] });
    expect(Object.keys(out.last_contact)).toEqual([ann.id, bob.id]);
  });

  it('keeps a title somebody wrote, and clears direction when asked', async () => {
    const ann = person('Ann Adams');
    const e = entry('Padel and plans', [ann.id]);
    const out = await read(await call('/interactions/update', { id: e.id, type: 'In person', direction: '', date: '2026-11-05' }));
    expect(out.entry).toMatchObject({ title: 'Padel and plans', type: 'In person', direction: '', date: '2026-11-05' });
    expect((await read(await call('/interactions/update', { id: e.id, title: '' }))).entry.title).toBe('In person with Ann Adams');
  });

  it('refuses to leave an entry with nobody, to add a stranger, or to touch other pages', async () => {
    const ann = person('Ann Adams');
    const e = entry('Call with Ann Adams', [ann.id]);
    const task = notion.seed('tasks-db', { Name: title('A task') });
    expect((await call('/interactions/update', { id: e.id, remove_people: [ann.id] })).status).toBe(400);
    expect((await call('/interactions/update', { id: e.id, add_people: [task.id] })).status).toBe(404);
    expect((await call('/interactions/update', { id: ann.id, summary: 'x' })).status).toBe(404);
    expect((await call('/interactions/delete', { id: ann.id })).status).toBe(404);
    expect(ann.archived).toBeFalsy();
    expect(task.archived).toBeFalsy();
  });

  it('edits a meeting in the calendar log without changing its type', async () => {
    const ann = person('Ann Adams');
    const m = notion.seed('meetings-db', { Name: title('Meeting with Ann Adams'), Date: { date: { start: '2026-11-12T10:00:00.000+01:00' } }, Attendees: rel(ann.id) });
    expect((await call('/interactions/update', { id: m.id, type: 'Call' })).status).toBe(400);
    const out = await read(await call('/interactions/update', { id: m.id, date: '2026-11-13', summary: 'Moved a day' }));
    expect(out.entry).toMatchObject({ kind: 'meeting', date: '2026-11-13', summary: 'Moved a day' });
    expect(m.properties.Date.date.start).toBe('2026-11-13T10:00:00.000+01:00');
  });

  it('moves an entry to the trash, once or twice', async () => {
    const ann = person('Ann Adams');
    const e = entry('Call with Ann Adams', [ann.id]);
    expect((await read(await call('/interactions/delete', { id: e.id }))).removed).toEqual({ id: e.id, title: 'Call with Ann Adams' });
    expect(e.archived).toBe(true);
    expect((await call('/interactions/delete', { id: e.id })).status).toBe(200);
    expect((await call(`/interactions/entry?id=${e.id}`)).status).toBe(404);
    expect((await read(await call(`/people/history?id=${ann.id}`))).history).toEqual([]);
  });

  const note = 'Auto-logged from Gmail: thread 19abc0000000000a https://mail.google.com/mail/#all/thread-f:1';
  const email = (ids: string[]) => entry('Plans for May', ids, { Type: { select: { name: 'Email' } }, Summary: rich(`About May. ${note}`) });
  const ignored = () => notion.rows.filter((r) => r.db === 'interactions-db' && !r.archived && !r.properties.People);

  it('leaves a row with nobody on it when a logged email is deleted, so it is not logged again', async () => {
    const ann = person('Ann Adams');
    const e = email([ann.id]);
    expect((await call('/interactions/delete', { id: e.id })).status).toBe(200);
    expect((await call('/interactions/delete', { id: e.id })).status).toBe(200); // twice leaves one
    expect(e.archived).toBe(true);
    expect(ignored()).toHaveLength(1);
    const row = ignored()[0]!;
    expect(row.properties.Title.title[0].plain_text).toBe('Ignored email: Plans for May');
    expect(row.properties.Date.date.start).toBe('2026-11-02');
    // what the daily email check looks for
    expect(row.properties.Summary.rich_text[0].plain_text).toContain(note);
    expect(row.properties.Summary.rich_text[0].plain_text).not.toContain('About May');
    expect((await read(await call(`/people/history?id=${ann.id}`))).history).toEqual([]);
    // deleting that row itself lets the thread be logged again
    expect((await call('/interactions/delete', { id: row.id })).status).toBe(200);
    expect(ignored()).toHaveLength(0);
  });

  it('keeps the date of a logged email, and lets the rest be changed', async () => {
    const ann = person('Ann Adams');
    const e = email([ann.id]);
    expect((await call('/interactions/update', { id: e.id, date: '2026-11-01' })).status).toBe(400);
    expect((await call('/interactions/update', { id: e.id, summary: `About June.\n${note}` })).status).toBe(200);
    expect(e.properties.Date.date.start).toBe('2026-11-02');
  });
});
