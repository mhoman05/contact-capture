import { describe, expect, it } from 'vitest';
import { countsAsFollowup, eventFollowups, followupState, parseFollowups } from '../src/followups';
import { NotionClient } from '../src/notion';
import { FakeNotion } from './fake-notion';

const END = '2026-10-28', TODAY = '2026-12-03';
const c = (date: string, type: string, direction = '') => ({ date, type, direction });

describe('what counts as following up an event', () => {
  it('counts a message from the next day, but "in person" only from the third day', () => {
    expect(countsAsFollowup(c('2026-10-28', 'WhatsApp / Message'), END, TODAY)).toBe(false);
    expect(countsAsFollowup(c('2026-10-29', 'WhatsApp / Message'), END, TODAY)).toBe(true);
    expect(countsAsFollowup(c('2026-10-30', 'In person'), END, TODAY)).toBe(false);
    expect(countsAsFollowup(c('2026-10-31', 'In person'), END, TODAY)).toBe(true);
    expect(countsAsFollowup(c('2026-10-29', 'Meeting'), END, TODAY)).toBe(true);
  });
  it('never counts the event entry itself or something still to come', () => {
    expect(countsAsFollowup(c('2026-11-20', 'Event'), END, TODAY)).toBe(false);
    expect(countsAsFollowup(c('2026-12-10', 'Meeting'), END, TODAY)).toBe(false);
  });
  it('counts a message you sent already on the last day of the event, but nothing else from that day', () => {
    for (const type of ['WhatsApp / Message', 'LinkedIn', 'Email']) expect(countsAsFollowup(c(END, type, 'Outbound'), END, TODAY)).toBe(true);
    expect(countsAsFollowup(c(END, 'Email', 'Inbound'), END, TODAY)).toBe(false);
    for (const type of ['In person', 'Call', 'Meeting', 'Event']) expect(countsAsFollowup(c(END, type, 'Outbound'), END, TODAY)).toBe(false);
    expect(countsAsFollowup(c('2026-10-27', 'LinkedIn', 'Outbound'), END, TODAY)).toBe(false);
  });

  it('is "your turn" when only they have written since', () => {
    expect(followupState([c('2026-11-02', 'Email', 'Inbound')], END, TODAY)).toEqual({ state: 'reply', date: '2026-11-02', type: 'Email' });
    expect(followupState([c('2026-11-02', 'Email', 'Inbound'), c('2026-11-03', 'Email', 'Outbound')], END, TODAY)).toEqual({ state: 'done', date: '2026-11-03', type: 'Email' });
    expect(followupState([c('2026-10-27', 'Call')], END, TODAY)).toBe(null);
  });
});

describe('the follow-up check of one event', () => {
  const ids = ['person-a', 'person-b', 'person-c'];
  const rel = (...x: string[]) => ({ relation: x.map((id) => ({ id })) });
  const date = (start: string, end?: string) => ({ date: { start, ...(end ? { end } : {}) } });
  const name = (t: string) => ({ title: [{ plain_text: t }] });

  it('reads interactions and meetings after the end of the event', async () => {
    const fake = new FakeNotion();
    fake.seed('events', { Name: name('Merge'), Date: date('2026-10-27', '2026-10-28') });
    fake.seed('interactions', { Date: date('2026-10-29'), Type: { select: { name: 'Event' } }, People: rel('person-a', 'person-b') });
    fake.seed('interactions', { Date: date('2026-11-09'), Type: { select: { name: 'Email' } }, Direction: { select: { name: 'Outbound' } }, People: rel('person-a') });
    fake.seed('meetings', { Date: date('2026-11-12T10:00:00.000+01:00'), Attendees: rel('person-c') });
    const real = globalThis.fetch;
    globalThis.fetch = fake.fetch;
    try {
      const out = await eventFollowups({ notion: new NotionClient('t'), eventsDb: 'events', interactionsDb: 'interactions', meetingsDb: 'meetings' }, { name: 'Merge', date: '2026-10-27', ids, today: TODAY });
      expect(out).toEqual({ start: '2026-10-27', end: '2026-10-28', status: { 'person-a': { state: 'done', date: '2026-11-09', type: 'Email' }, 'person-c': { state: 'done', date: '2026-11-12', type: 'Meeting' } } });
      expect(await eventFollowups({ notion: new NotionClient('t'), eventsDb: 'events', interactionsDb: 'interactions' }, { name: 'Other', date: '', ids, today: TODAY })).toBe(null);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('checks what the app sends', () => {
    expect(typeof parseFollowups({ name: 'Merge', ids: [] }, TODAY)).toBe('string');
    expect(typeof parseFollowups({ ids: ['abcdef'] }, TODAY)).toBe('string');
    expect(parseFollowups({ name: ' Merge ', ids: ['abcdef', 'abcdef'] }, TODAY)).toEqual({ name: 'Merge', date: '', ids: ['abcdef'], today: TODAY });
  });
});
