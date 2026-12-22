import { describe, expect, it } from 'vitest';
import { parsePatch } from '../src/people';
import { createPerson } from '../src/notion';

describe('Space (Work / Personal / Both)', () => {
  it('accepts the three spaces and clearing', () => {
    for (const space of ['Work', 'Personal', 'Both', '']) {
      expect(parsePatch({ id: 'abc123', space })).toEqual({ id: 'abc123', patch: { space } });
    }
  });

  it('rejects anything else', () => {
    expect(parsePatch({ id: 'abc123', space: 'Friends' })).toMatch(/space/);
  });

  it('sets Space on a new person only when given', async () => {
    const made: Record<string, any>[] = [];
    const notion: any = { createPage: async (_db: string, props: Record<string, any>) => (made.push(props), { id: 'x', url: 'u', properties: {} }) };
    const base = { full_name: 'Anna Berg', email: null, phone: null, job_title: null, linkedin_url: null, location: null, notes: null, company: null, note: '', today: '2026-12-22', source: 'test' };
    await createPerson(notion, 'db', { ...base, space: 'Personal' });
    await createPerson(notion, 'db', base);
    expect(made[0].Space).toEqual({ select: { name: 'Personal' } });
    expect(made[1].Space).toBeUndefined();
  });
});
