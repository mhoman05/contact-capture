import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { parseBooking } from '../src/trips';
import type { Env } from '../src/types';
import { FakeNotion, rich, title } from './fake-notion';

const DB = 'trips-inbox';
const env: Env = { ANTHROPIC_API_KEY: 'k', NOTION_TOKEN: 's', CAPTURE_TOKEN: 'correct horse', NOTION_PEOPLE_DB: 'p', NOTION_COMPANIES_DB: 'c', NOTION_INTERACTIONS_DB: 'i', NOTION_TRIPS_INBOX_DB: DB } as Env;
const authed = { Authorization: 'Bearer correct horse', Origin: 'https://tripsmh.github.io' };
const sel = (n: string) => ({ select: { name: n } });

function setup() {
  const notion = new FakeNotion();
  const call = async (path: string, init: RequestInit = {}, e: Env = env) => {
    const real = globalThis.fetch;
    globalThis.fetch = ((i: any, n: any) => notion.fetch(i, n)) as typeof fetch;
    try { return await worker.fetch(new Request(`https://w.test${path}`, init), e); } finally { globalThis.fetch = real; }
  };
  const booking = (payload: unknown, key = 'booking.com:hotel:123', status = 'Pending') =>
    notion.seed(DB, { Name: title('Hotel X'), Kind: sel('booking'), Status: sel(status), Key: rich(key), Payload: rich(JSON.stringify(payload)) });
  const cal = (payload: unknown, copied = '2026-11-28T06:00:00Z', status = 'Active') =>
    notion.seed(DB, { Name: title('cal'), Kind: sel('calendar'), Status: sel(status), Key: rich('cal'), Payload: rich(JSON.stringify(payload)), Copied: { date: { start: copied } } });
  const snapRows = (snap: string, n: number) => { for (let i = 0; i < n; i++) notion.seed(DB, { Name: title('ev'), Kind: sel('calendar'), Status: sel('Pending'), Key: rich(`${snap}|e${i}@2027-03-05`), Payload: rich(JSON.stringify({ id: `e${i}`, start: '2027-03-05T10:00:00+01:00', title: `Event ${i}` })) }); };
  const commit = (snap: string, count: number, at: string) => notion.seed(DB, { Name: title('commit'), Kind: sel('calendar-commit'), Status: sel('Active'), Key: rich(snap), Payload: rich(JSON.stringify({ snap, count, at, windows: [{ start: '2027-03-04', end: '2027-03-07' }], tz: 'Europe/Madrid' })) });
  const feed = async (call: any) => (await (await call('/trips/feed', { headers: authed })).json()) as any;
  return { notion, call, booking, cal, snapRows, commit, feed };
}
const hotel = { type: 'hotel', op: 'add', provider: 'Booking.com', trip: { destination: 'Vienna', start: '2027-03-04', end: '2027-03-07' }, hotel: { name: 'Hotel X', conf: '123', checkin: '4-7 Mar', addr: 'Street 1, Wien', inDate: '2027-03-04', outDate: '2027-03-07' } };

describe('trips feed', () => {
  it('needs the access token and the inbox to be set up', async () => {
    const { call } = setup();
    expect((await call('/trips/feed')).status).toBe(401);
    expect((await call('/trips/feed', { headers: authed }, { ...env, NOTION_TRIPS_INBOX_DB: undefined })).status).toBe(503);
    const pre = await call('/trips/feed', { method: 'OPTIONS', headers: { Origin: 'https://tripsmh.github.io' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('https://tripsmh.github.io');
  });
  it('returns pending bookings, and the calendar only through a complete commit marker', async () => {
    const { call, booking, cal, snapRows, commit, feed } = setup();
    booking(hotel);
    booking({ ...hotel }, 'old', 'Applied');
    cal({ id: 'legacy', start: '2027-03-05T19:30:00+01:00', title: 'Legacy row without marker' });
    snapRows('S1', 3);
    commit('S1', 3, '2026-11-28T06:00:00Z');
    const b = await feed(call);
    expect(b.bookings).toHaveLength(1);
    expect(b.calendar.items).toHaveLength(3);
    expect(b.calendar.at).toBe('2026-11-28T06:00:00Z');
    expect(b.calendar.snap).toBe('S1');
    expect(b.calendar.tz).toBe('Europe/Madrid');
    expect(b.calendar.error).toBeUndefined();
  });
  it('five rows without a marker are invisible', async () => {
    const { call, snapRows, feed } = setup();
    snapRows('S1', 5);
    const b = await feed(call);
    expect(b.calendar.items).toEqual([]);
    expect(b.calendar.at).toBe('');
    expect(b.calendar.error).toBeUndefined();
  });
  it('a marker that says 5 with 4 rows falls back to the older complete snapshot and flags it stale', async () => {
    const { call, snapRows, commit, feed } = setup();
    snapRows('S1', 2); commit('S1', 2, '2026-11-27T06:00:00Z');
    snapRows('S2', 4); commit('S2', 5, '2026-11-28T06:00:00Z');
    const b = await feed(call);
    expect(b.calendar.snap).toBe('S1');
    expect(b.calendar.stale).toBe(true);
    expect(b.calendar.items).toHaveLength(2);
  });
  it('returns an explicit error, with no items, when no snapshot verifies', async () => {
    const { call, snapRows, commit, feed } = setup();
    snapRows('S2', 4); commit('S2', 5, '2026-11-28T06:00:00Z');
    const b = await feed(call);
    expect(b.calendar.error).toBeTruthy();
    expect(b.calendar.items).toEqual([]);
    expect(b.calendar.at).toBe('');
  });
  it('150 complete rows come back whole, past the 100 row page size', async () => {
    const { call, snapRows, commit, feed } = setup();
    snapRows('S1', 150); commit('S1', 150, '2026-11-28T06:00:00Z');
    expect((await feed(call)).calendar.items).toHaveLength(150);
  });
  it('a new commit hides the old set', async () => {
    const { call, snapRows, commit, feed } = setup();
    snapRows('S1', 2); commit('S1', 2, '2026-11-27T06:00:00Z');
    snapRows('S2', 3); commit('S2', 3, '2026-11-28T06:00:00Z');
    const b = await feed(call);
    expect(b.calendar.snap).toBe('S2');
    expect(b.calendar.stale).toBe(false);
    expect(b.calendar.items).toHaveLength(3);
  });
  it('an interruption after the marker, before cleanup, keeps the new complete set', async () => {
    const { call, snapRows, commit, feed, notion } = setup();
    snapRows('S1', 2); commit('S1', 2, '2026-11-27T06:00:00Z');
    snapRows('S2', 3); commit('S2', 3, '2026-11-28T06:00:00Z');
    snapRows('S0', 1); // an older leftover that was never cleaned up
    expect(notion.rows.length).toBe(2 + 1 + 3 + 1 + 1);
    expect((await feed(call)).calendar.snap).toBe('S2');
  });
  it('an invalid newest commit makes the older complete snapshot stale instead of disappearing', async () => {
    const { call, snapRows, commit, feed } = setup();
    snapRows('S1', 2); commit('S1', 2, '2026-11-27T06:00:00Z');
    commit('S2', 501, '2026-11-28T06:00:00Z');
    const b = await feed(call);
    expect(b.calendar.snap).toBe('S1');
    expect(b.calendar.stale).toBe(true);
  });
  it('more than 500 events errors instead of truncating', async () => {
    const { call, snapRows, commit, feed } = setup();
    snapRows('S1', 501); commit('S1', 501, '2026-11-28T06:00:00Z');
    const b = await feed(call);
    expect(b.calendar.error).toBeTruthy();
    expect(b.calendar.items).toEqual([]);
  });
  it('a Notion failure while reading the calendar is an explicit calendar error, and bookings still arrive', async () => {
    const { call, booking, commit, notion } = setup();
    booking(hotel);
    commit('S1', 1, '2026-11-28T06:00:00Z');
    const orig = notion.fetch;
    notion.fetch = (async (i: any, n: any) => { const b = n?.body ? String(n.body) : ''; if (b.includes('calendar')) return new Response('boom', { status: 500 }); return orig(i, n); }) as typeof fetch;
    const b: any = await (await call('/trips/feed', { headers: authed })).json();
    expect(b.bookings).toHaveLength(1);
    expect(b.calendar.error).toBeTruthy();
  });
  it('passes on only the fixed fields: no PIN, no web addresses in an address, no bad dates', async () => {
    const { booking } = setup();
    const row = booking({ ...hotel, hotel: { ...hotel.hotel, pin: '9999', cardNumber: '4111', addr: 'https://evil.example/x', inDate: 'tomorrow' } });
    const parsed: any = parseBooking({ ...row, url: '', parent: undefined, properties: row.properties } as any);
    expect(JSON.stringify(parsed)).not.toMatch(/9999|4111|evil/);
    expect(parsed.hotel.addr).toBe('');
    expect(parsed.hotel.inDate).toBe('');
  });
  it('ignores rows with no usable booking', async () => {
    const { call, booking } = setup();
    booking({ type: 'car' });
    booking('not an object');
    const b: any = await (await call('/trips/feed', { headers: authed })).json();
    expect(b.bookings).toHaveLength(0);
  });
});

describe('trips ack', () => {
  it('marks pending bookings applied and leaves other rows alone', async () => {
    const { call, booking, cal, notion } = setup();
    const a = booking(hotel);
    const c = cal({ id: 'e1', start: '2027-03-05' });
    const other = notion.seed('some-other-db', { Kind: sel('booking'), Status: sel('Pending') });
    const post = (ids: string[]) => call('/trips/ack', { method: 'POST', headers: { ...authed, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    const r: any = await (await post([a.id, c.id, other.id])).json();
    expect(r.applied).toEqual([a.id]);
    expect(r.skipped).toEqual([c.id, other.id]);
    expect(a.properties.Status.select.name).toBe('Applied');
    expect(c.properties.Status.select.name).toBe('Active');
    expect(other.properties.Status.select.name).toBe('Pending');
    expect(((await post([a.id])).status)).toBe(200);
  });
  it('rejects bad requests', async () => {
    const { call } = setup();
    const bad = (body: string) => call('/trips/ack', { method: 'POST', headers: { ...authed, 'Content-Type': 'application/json' }, body });
    expect((await bad('{}')).status).toBe(400);
    expect((await bad('nope')).status).toBe(400);
    expect((await bad(JSON.stringify({ ids: ['../x'] }))).status).toBe(400);
    expect((await call('/trips/ack', { headers: authed })).status).toBe(405);
  });

  it('serves plan items and guide sections that are Active, and drops malformed or unsafe ones', async () => {
    const { notion, call, feed } = setup();
    const row = (kind: string, payload: unknown, key: string, status = 'Active') => notion.seed(DB, { Name: title('r'), Kind: sel(kind), Status: sel(status), Key: rich(key), Payload: rich(JSON.stringify(payload)) });
    const trip = { name: 'Benasque', start: '2027-02-12', end: '2027-02-19', destination: 'Benasque' };
    row('trip-item', { id: 'r1', rev: '2', type: 'restaurant', title: 'El Fogaril', trip, day: '2027-02-14', meal: 'dinner', time: '20:30', status: 'trying', note: 'Waiting for the restaurant', url: 'https://www.hotelciria.com/' }, 'r1@2');
    row('trip-item', { id: 'r2', rev: '1', type: 'restaurant', title: 'Bad link', trip, status: 'idea', url: 'javascript:alert(1)' }, 'r2@1');
    row('trip-item', { id: 'r3', rev: 'x', type: 'restaurant', title: 'Bad rev', trip, status: 'idea' }, 'r3@x');
    row('trip-item', { id: 'r4', rev: '1', type: 'flight', title: 'Wrong type', trip, status: 'idea' }, 'r4@1');
    row('trip-item', { id: 'r5', rev: '1', type: 'activity', title: 'Old', trip, status: 'idea' }, 'r5@1', 'Superseded');
    row('trip-guide', { id: 'g1', rev: '1', n: 2, of: 2, title: 'Benasque guide', trip, heading: 'Day 2', body: 'Dinner at El Fogaril.', at: '2026-11-28T10:00:00Z' }, 'g1@1|2');
    row('trip-guide', { id: 'g1', rev: '1', n: 1, of: 2, title: 'Benasque guide', trip, heading: 'Overview', body: 'Drive from Madrid.', at: '2026-11-28T10:00:00Z' }, 'g1@1|1');
    row('trip-guide', { id: 'g2', rev: '1', n: 3, of: 2, trip, heading: 'x', body: 'n above of' }, 'g2@1|3');
    const b = await feed(call);
    expect(b.items.map((x: any) => x.id).sort()).toEqual(['r1', 'r2']);
    expect(b.items.find((x: any) => x.id === 'r1')).toMatchObject({ status: 'trying', url: 'https://www.hotelciria.com/', trip: { name: 'Benasque' }, day: '2027-02-14' });
    expect(b.items.find((x: any) => x.id === 'r2').url).toBe('');
    expect(b.guides).toHaveLength(2);
    expect(b.guides.map((g: any) => g.n).sort()).toEqual([1, 2]);
    expect(b.planError).toBeUndefined();
    expect(b.bookings).toEqual([]);
  });
});
