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
  return { notion, call, booking, cal };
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
  it('returns pending bookings and the active calendar copy only', async () => {
    const { call, booking, cal } = setup();
    booking(hotel);
    booking({ ...hotel }, 'old', 'Applied');
    cal({ id: 'e1', start: '2027-03-05T19:30:00+01:00', title: 'Opera' });
    cal({ id: 'e0', start: '2027-03-05T09:00:00+01:00', title: 'Old copy' }, '2026-11-20T06:00:00Z', 'Archived');
    const r = await call('/trips/feed', { headers: authed });
    expect(r.status).toBe(200);
    const b: any = await r.json();
    expect(b.bookings).toHaveLength(1);
    expect(b.bookings[0].hotel.name).toBe('Hotel X');
    expect(b.calendar.items.map((i: any) => i.title)).toEqual(['Opera']);
    expect(b.calendar.at).toBe('2026-11-28T06:00:00Z');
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
});
