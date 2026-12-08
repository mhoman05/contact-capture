import { describe, expect, it } from 'vitest';
import { NotionClient } from '../src/notion';
import { decodeImage, readPhoto, setIcon, hasPhotoIcon } from '../src/photos';

const PEOPLE = '1af97b4b-1373-4867-b105-b6afc71ff37f';
const PNG = new Uint8Array([137, 80, 78, 71]);

function setup(page: Record<string, unknown>, blocks: unknown[] = []) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  const f = (async (input: any, init?: any) => {
    const u = String(input);
    const m = (init?.method ?? 'GET') as string;
    calls.push(m + ' ' + u.replace('https://api.notion.com/v1', ''));
    if (u.includes('/children')) return Response.json({ results: blocks });
    if (u.endsWith('/send')) return Response.json({ id: 'up1', status: 'uploaded' });
    if (u.endsWith('/file_uploads')) return Response.json({ id: 'up1' });
    if (m === 'PATCH') { bodies.patch = JSON.parse(init.body); return Response.json({ id: 'p1' }); }
    if (u.startsWith('https://img.test/')) return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    return Response.json({ id: 'p12345', url: 'x', properties: {}, parent: { database_id: PEOPLE }, ...page });
  }) as typeof fetch;
  const notion = new NotionClient('tok', f);
  return { d: { notion, peopleDb: PEOPLE, token: 'tok', fetchImpl: f }, calls, bodies };
}

describe('photos', () => {
  it('reads the icon first', async () => {
    const { d } = setup({ icon: { type: 'file', file: { url: 'https://img.test/a.png' } } });
    const p = await readPhoto(d, 'p12345');
    expect(p).not.toBeNull();
    expect((p as any).source).toBe('icon');
  });
  it('falls back to the first image block', async () => {
    const { d } = setup({ icon: null }, [{ type: 'paragraph' }, { type: 'image', image: { type: 'file', file: { url: 'https://img.test/b.png' } } }]);
    const p = await readPhoto(d, 'p12345');
    expect((p as any).source).toBe('block');
  });
  it('is null without any photo and unknown outside the People database', async () => {
    expect(await readPhoto(setup({}).d, 'p12345')).toBeNull();
    expect(await readPhoto(setup({ parent: { database_id: 'other' } }).d, 'p12345')).toBe('unknown');
  });
  it('sets the icon through a file upload', async () => {
    const { d, calls, bodies } = setup({ icon: null });
    expect(await setIcon(d, 'p12345', PNG.buffer as ArrayBuffer, 'image/png')).toBe('set');
    expect(calls).toEqual(['GET /pages/p12345', 'POST /file_uploads', 'POST /file_uploads/up1/send', 'PATCH /pages/p12345']);
    expect(bodies.patch).toEqual({ icon: { type: 'file_upload', file_upload: { id: 'up1' } } });
  });
  it('never overwrites a photo icon, but an emoji icon is not a photo', async () => {
    const a = setup({ icon: { type: 'external', external: { url: 'https://x/y.png' } } });
    expect(await setIcon(a.d, 'p12345', PNG.buffer as ArrayBuffer, 'image/png')).toBe('has_photo');
    expect(a.calls).toEqual(['GET /pages/p12345']);
    expect(hasPhotoIcon({ icon: { type: 'emoji', emoji: '🙂' } } as any)).toBe(false);
  });
  it('checks the uploaded photo', () => {
    expect(typeof decodeImage('hello')).toBe('string');
    expect(typeof decodeImage('data:text/html;base64,AAAA')).toBe('string');
    expect(typeof decodeImage('data:image/jpeg;base64,/9j/4AAQ')).toBe('object');
  });
});
