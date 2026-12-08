import { NOTION_VERSION, NotionError, type NotionClient, type NotionPage } from './notion';

/**
 * A person's photo is the icon of their Notion page. Some people (about 11 in the first import) carry the photo as an
 * image block in the page body instead; that one is read as a fallback and can be copied into the icon.
 */
export interface PhotoDeps {
  notion: NotionClient;
  peopleDb: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export const MAX_PHOTO_BYTES = 1_500_000;
const ID = /^[0-9a-z-]{6,40}$/i;
export const validId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

const norm = (id: string) => id.replace(/-/g, '').toLowerCase();

/** The URL of the picture in a page icon, or '' when the icon is empty or an emoji. */
export function iconUrl(icon: any): string {
  if (!icon) return '';
  if (icon.type === 'file') return icon.file?.url ?? '';
  if (icon.type === 'external') return icon.external?.url ?? '';
  return '';
}

export const hasPhotoIcon = (page: NotionPage): boolean => !!iconUrl(page.icon);

async function personPage(d: PhotoDeps, id: string): Promise<NotionPage | null> {
  const page = await d.notion.getPage(id);
  if (page.archived || !page.parent?.database_id || norm(page.parent.database_id) !== norm(d.peopleDb)) return null;
  return page;
}

/** The first image block at the top of the page, as a signed URL. */
async function blockImageUrl(d: PhotoDeps, pageId: string): Promise<string> {
  const res = await d.notion.request<{ results: any[] }>('GET', `/blocks/${pageId}/children?page_size=10`);
  for (const b of res.results ?? []) {
    if (b.type !== 'image') continue;
    const u = b.image?.type === 'external' ? b.image.external?.url : b.image?.file?.url;
    if (u) return u as string;
  }
  return '';
}

export interface Photo {
  bytes: ArrayBuffer;
  type: string;
  source: 'icon' | 'block';
}

/** The photo of a person, or null (not a person of the database → 'unknown'). */
export async function readPhoto(d: PhotoDeps, id: string): Promise<Photo | null | 'unknown'> {
  const f = d.fetchImpl ?? ((i, n) => fetch(i, n));
  const page = await personPage(d, id);
  if (!page) return 'unknown';
  let url = iconUrl(page.icon);
  let source: Photo['source'] = 'icon';
  if (!url) {
    url = await blockImageUrl(d, id);
    source = 'block';
  }
  if (!url) return null;
  const res = await f(url);
  if (!res.ok) return null;
  const type = (res.headers.get('content-type') ?? '').split(';')[0] || 'image/jpeg';
  if (!type.startsWith('image/')) return null;
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > 10_000_000) return null;
  return { bytes, type, source };
}

/** Put image bytes on the page as its icon. The page must be a person without a picture icon. */
export async function setIcon(d: PhotoDeps, id: string, bytes: ArrayBuffer, type: string): Promise<'set' | 'has_photo' | 'unknown'> {
  const f = d.fetchImpl ?? ((i, n) => fetch(i, n));
  const page = await personPage(d, id);
  if (!page) return 'unknown';
  if (hasPhotoIcon(page)) return 'has_photo';
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  const created = await d.notion.request<{ id: string }>('POST', '/file_uploads', { filename: `photo.${ext}`, content_type: type });
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), `photo.${ext}`);
  const sent = await f(`https://api.notion.com/v1/file_uploads/${created.id}/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${d.token}`, 'Notion-Version': NOTION_VERSION },
    body: form,
  });
  if (!sent.ok) throw new NotionError(`Notion did not take the photo (${sent.status}).`, 502);
  await d.notion.request('PATCH', `/pages/${id}`, { icon: { type: 'file_upload', file_upload: { id: created.id } } });
  return 'set';
}

/** "data:image/jpeg;base64,..." or bare base64 → bytes and type. */
export function decodeImage(v: unknown): { bytes: ArrayBuffer; type: string } | string {
  if (typeof v !== 'string' || !v) return 'Send the photo.';
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(v);
  if (!m) return 'The photo must be a JPEG, PNG or WebP.';
  const bin = atob(m[2]);
  if (bin.length > MAX_PHOTO_BYTES) return 'The photo is too large.';
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return { bytes: u.buffer, type: m[1] };
}
