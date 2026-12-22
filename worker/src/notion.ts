import { companyKey, fold, linkedInSlug, telegramHandle, nameTokens, phoneDigits, sameName, similarName, truncate } from './normalize';

export const NOTION_VERSION = '2022-06-28';

export class NotionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

// Only the parts of the Notion page JSON this code reads.
export interface NotionPage {
  id: string;
  url: string;
  properties: Record<string, any>;
  parent?: { type?: string; database_id?: string };
  created_time?: string;
  last_edited_time?: string;
  archived?: boolean;
  icon?: any;
}

export class NotionClient {
  constructor(
    private readonly token: string,
    // Wrapped in an arrow function on purpose: Cloudflare Workers throw "Illegal invocation" if the global fetch is
    // stored on an object and called as a method (this.fetchImpl(...)).
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly deferRateLimits=false,
  ) {}

  async request<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, attempt = 0): Promise<T> {
    const res = await this.fetchImpl(`https://api.notion.com/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if(this.deferRateLimits&&(res.status===429||res.status===529)){const raw=Number(res.headers.get('retry-after')??'60');throw new NotionError('Notion is busy. Retry after the requested pause.',429,Number.isFinite(raw)?Math.max(1,raw):60);}
    if (res.status === 429 && attempt < 2) {
      const wait = Math.min(Number(res.headers.get('retry-after') ?? '1'), 5) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      return this.request<T>(method, path, body, attempt + 1);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      if (res.status === 401) throw new NotionError('Notion rejected the integration token.', 502);
      if (res.status === 404) {
        const id = path.match(/\/(?:databases|pages)\/([0-9a-f-]{8,})/i)?.[1] ?? '';
        throw new NotionError(`Notion cannot see ${id ? `the database or page ${id.slice(0, 8)}…` : 'a database the app needs'}. In Notion open it, tap ••• → Connections and add the app's connection.`, 502);
      }
      throw new NotionError(`Notion error ${res.status}: ${truncate(detail, 300)}`, 502);
    }
    return (await res.json()) as T;
  }

  async query(dbId: string, filter: unknown, pageSize = 25): Promise<NotionPage[]> {
    const res = await this.request<{ results: NotionPage[] }>('POST', `/databases/${dbId}/query`, {
      filter,
      page_size: pageSize,
    });
    return res.results;
  }

  /** Every row of a (small) database. Notion's text filters are accent-sensitive, so names are compared in code instead. */
  async queryAll(dbId: string, max = 500): Promise<NotionPage[]> {
    const rows: NotionPage[] = [];
    let cursor: string | undefined;
    do {
      const res = await this.request<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }>(
        'POST',
        `/databases/${dbId}/query`,
        { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
      );
      rows.push(...res.results);
      cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
    } while (cursor && rows.length < max);
    return rows;
  }

  /** Move a page to Notion's trash (restorable there for 30 days). */
  archivePage(pageId: string): Promise<NotionPage> {
    return this.request<NotionPage>('PATCH', `/pages/${pageId}`, { archived: true });
  }

  /** Is anything written in the page itself (notes, a transcript …)? */
  async hasContent(pageId: string): Promise<boolean> {
    const res = await this.request<{ results: unknown[] }>('GET', `/blocks/${pageId}/children?page_size=1`);
    return res.results.length > 0;
  }

  /** Who the token belongs to: the name of the connection (integration) and its workspace. */
  getMe(): Promise<{ name?: string; bot?: { workspace_name?: string } }> {
    return this.request('GET', '/users/me');
  }

  /** The databases this connection can see (title and id), at most 50. */
  async visibleDatabases(): Promise<{ title: string; id: string }[]> {
    const res = await this.request<{ results: { id: string; title?: { plain_text?: string }[] }[] }>('POST', '/search', {
      filter: { property: 'object', value: 'database' },
      page_size: 50,
    });
    return res.results.map((d) => ({ id: d.id, title: (d.title ?? []).map((t) => t.plain_text ?? '').join('') || '(untitled)' }));
  }

  /** The database object (title and properties), used to check the integration can see it. */
  getDatabase(dbId: string): Promise<{ id: string; title?: { plain_text?: string }[]; properties: Record<string, any> }> {
    return this.request('GET', `/databases/${dbId}`);
  }

  getPage(pageId: string): Promise<NotionPage> {
    return this.request<NotionPage>('GET', `/pages/${pageId}`);
  }

  /** One page of a database query with any filter/sorts; returns Notion's cursor so callers can page. */
  queryPage(dbId: string, body: Record<string, unknown>): Promise<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }> {
    return this.request('POST', `/databases/${dbId}/query`, body);
  }

  createPage(dbId: string, properties: Record<string, unknown>): Promise<NotionPage> {
    return this.request<NotionPage>('POST', '/pages', { parent: { database_id: dbId }, properties });
  }

  updatePage(pageId: string, properties: Record<string, unknown>): Promise<NotionPage> {
    return this.request<NotionPage>('PATCH', `/pages/${pageId}`, { properties });
  }
}

// ---- property readers / writers -------------------------------------------------------------

const text = (s: string) => [{ type: 'text', text: { content: truncate(s, 1900) } }];
export const P = {
  title: (s: string) => ({ title: text(s) }),
  rich: (s: string) => ({ rich_text: text(s) }),
  email: (s: string) => ({ email: s }),
  phone: (s: string) => ({ phone_number: s }),
  url: (s: string) => ({ url: s }),
  relation: (ids: string[]) => ({ relation: ids.map((id) => ({ id })) }),
  select: (s: string) => ({ select: { name: s } }),
  date: (s: string) => ({ date: { start: s } }),
  checkbox: (b: boolean) => ({ checkbox: b }),
};

export function plain(prop: any): string {
  const arr = prop?.rich_text ?? prop?.title ?? [];
  return arr.map((t: any) => t.plain_text ?? t.text?.content ?? '').join('');
}

export function pageTitle(page: NotionPage, titleProp: string): string {
  return plain(page.properties[titleProp]);
}

// ---- people ---------------------------------------------------------------------------------

export interface PersonLookup {
  match: NotionPage | null;
  matchedBy: 'email' | 'linkedin' | 'telegram' | 'name' | null;
  similar: NotionPage[]; // possible duplicates, never merged automatically
}

export async function findPerson(
  notion: NotionClient,
  dbId: string,
  c: { full_name: string; email: string | null; linkedin_url: string | null; telegram_url?: string | null },
): Promise<PersonLookup> {
  if (c.email) {
    const hit = await notion.query(dbId, { property: 'Email', email: { equals: c.email } }, 1);
    if (hit[0]) return { match: hit[0], matchedBy: 'email', similar: [] };
  }
  const slug = linkedInSlug(c.linkedin_url);
  if (slug) {
    const hits = await notion.query(dbId, { property: 'LinkedIn', url: { contains: slug } }, 5);
    const exact = hits.find((h) => linkedInSlug(h.properties.LinkedIn?.url) === slug);
    if (exact) return { match: exact, matchedBy: 'linkedin', similar: [] };
  }
  const handle = telegramHandle(c.telegram_url);
  if (handle) {
    const hits = await notion.query(dbId, { property: 'Telegram', url: { contains: handle } }, 5);
    const exact = hits.find((h) => telegramHandle(h.properties.Telegram?.url) === handle);
    if (exact) return { match: exact, matchedBy: 'telegram', similar: [] };
  }
  if (nameTokens(c.full_name).length === 0) return { match: null, matchedBy: null, similar: [] };
  const candidates = await notion.queryAll(dbId);
  const exact = candidates.find((p) => sameName(pageTitle(p, 'Name'), c.full_name));
  if (exact) return { match: exact, matchedBy: 'name', similar: [] };
  const similar = candidates.filter((p) => similarName(pageTitle(p, 'Name'), c.full_name)).slice(0, 3);
  return { match: null, matchedBy: null, similar };
}

// ---- companies ------------------------------------------------------------------------------

export interface CompanyRef {
  id: string;
  name: string;
  created: boolean;
}

export async function findOrCreateCompany(
  notion: NotionClient,
  dbId: string,
  name: string,
  website: string | null,
): Promise<CompanyRef> {
  const key = companyKey(name);
  if (key) {
    const candidates = await notion.queryAll(dbId);
    const hit = candidates.find((p) => companyKey(pageTitle(p, 'Name')) === key);
    if (hit) return { id: hit.id, name: pageTitle(hit, 'Name'), created: false };
  }
  const props: Record<string, unknown> = { Name: P.title(name) };
  if (website) props.Website = P.url(website);
  const page = await notion.createPage(dbId, props);
  return { id: page.id, name, created: true };
}

// ---- upsert ---------------------------------------------------------------------------------

export interface PersonInput {
  full_name: string;
  email: string | null;
  phone: string | null;
  job_title: string | null;
  linkedin_url: string | null;
  telegram_url?: string | null;
  location: string | null;
  notes: string | null;
  company: CompanyRef | null;
  note: string; // the user's note about this person
  event?: { id: string; name: string } | null; // the event they were met at
  follow_up?: string | null; // Next Follow-up date for a new person (YYYY-MM-DD)
  space?: string | null; // Work, Personal or Both: set on new people only, an existing person's Space is never touched
  today: string;
  source: string; // "business card", "email signature" ...
}

export interface UpsertOutcome {
  page: NotionPage;
  action: 'created' | 'updated' | 'unchanged';
  added: string[];
  warnings: string[];
}

/** One dated line for the Notes field: what you typed, what the card said, and which fields this capture filled in. */
function noteLine(input: PersonInput, filled: string[] = []): string {
  const bits = [input.note, input.event ? `Event: ${input.event.name}` : '', input.notes, filled.length ? `Filled in: ${filled.join(', ')}` : ''].filter(Boolean).join(' · ');
  return bits ? `${input.today}: ${bits}` : '';
}

export async function createPerson(notion: NotionClient, dbId: string, input: PersonInput): Promise<UpsertOutcome> {
  const props: Record<string, unknown> = { Name: P.title(input.full_name) };
  const added: string[] = [];
  const set = (field: string, value: unknown, label = field) => {
    props[field] = value;
    added.push(label);
  };
  if (input.email) set('Email', P.email(input.email));
  if (input.phone) set('Phone', P.phone(input.phone));
  if (input.linkedin_url) set('LinkedIn', P.url(input.linkedin_url));
  if (input.telegram_url) set('Telegram', P.url(input.telegram_url));
  if (input.job_title) set('Role', P.rich(input.job_title));
  if (input.location) set('Location', P.rich(input.location));
  if (input.company) set('Company', P.relation([input.company.id]));
  if (input.event) set('Events', P.relation([input.event.id]), 'Event');
  const how = input.event ? `Met at ${input.event.name}` : input.note;
  if (how) set('How We Know Each Other', P.rich(how));
  if (input.follow_up) props['Next Follow-up'] = P.date(input.follow_up); // new people only: an existing date is never touched
  if (input.space) props.Space = P.select(input.space);
  props['Needs review'] = P.checkbox(true); // shows up in the "To review (captured)" view until you untick it
  props.Notes = P.rich([`Added from ${input.source} on ${input.today}.`, input.note, input.notes].filter(Boolean).join(' '));
  const page = await notion.createPage(dbId, props);
  return { page, action: 'created', added, warnings: [] };
}

export async function updatePerson(
  notion: NotionClient,
  existing: NotionPage,
  input: PersonInput,
): Promise<UpsertOutcome> {
  const p = existing.properties;
  const props: Record<string, unknown> = {};
  const added: string[] = [];
  const warnings: string[] = [];
  const empty = (prop: any, kind: 'email' | 'phone_number' | 'url' | 'rich_text' | 'relation') => {
    if (kind === 'rich_text') return plain(prop).trim() === '';
    if (kind === 'relation') return (prop?.relation ?? []).length === 0;
    return !prop?.[kind];
  };

  if (input.email) {
    if (empty(p.Email, 'email')) {
      props.Email = P.email(input.email);
      added.push('Email');
    } else if (p.Email.email.toLowerCase() !== input.email) {
      warnings.push(`The CRM has ${p.Email.email}; the card shows ${input.email}. Left unchanged.`);
    }
  }
  if (input.phone) {
    if (empty(p.Phone, 'phone_number')) {
      props.Phone = P.phone(input.phone);
      added.push('Phone');
    } else if (phoneDigits(p.Phone.phone_number) !== phoneDigits(input.phone)) {
      warnings.push(`The CRM has ${p.Phone.phone_number}; the card shows ${input.phone}. Left unchanged.`);
    }
  }
  if (input.linkedin_url && empty(p.LinkedIn, 'url')) {
    props.LinkedIn = P.url(input.linkedin_url);
    added.push('LinkedIn');
  }
  if (input.telegram_url && empty(p.Telegram, 'url')) {
    props.Telegram = P.url(input.telegram_url);
    added.push('Telegram');
  }
  if (input.job_title) {
    if (empty(p.Role, 'rich_text')) {
      props.Role = P.rich(input.job_title);
      added.push('Role');
    } else if (fold(plain(p.Role)) !== fold(input.job_title)) {
      warnings.push(`Role on the card is "${input.job_title}"; the CRM has "${plain(p.Role)}". Left unchanged.`);
    }
  }
  if (input.location && empty(p.Location, 'rich_text')) {
    props.Location = P.rich(input.location);
    added.push('Location');
  }
  if (input.company) {
    if (empty(p.Company, 'relation')) {
      props.Company = P.relation([input.company.id]);
      added.push('Company');
    } else if (!(p.Company.relation ?? []).some((r: any) => r.id === input.company!.id)) {
      warnings.push(`The card shows ${input.company.name}, which differs from the company in the CRM. Left unchanged.`);
    }
  }
  if (input.event) {
    const ids: string[] = (p.Events?.relation ?? []).map((r: any) => r.id);
    if (!ids.includes(input.event.id)) {
      props.Events = P.relation([...ids, input.event.id]); // adds the event, keeps the ones already there
      added.push('Event');
    }
  }
  const how = input.event ? `Met at ${input.event.name}` : input.note;
  if (how && empty(p['How We Know Each Other'], 'rich_text')) {
    props['How We Know Each Other'] = P.rich(how);
    added.push('How We Know Each Other');
  }
  const line = noteLine(input, added);
  if (line) {
    const current = plain(p.Notes).trim();
    if (!current.includes(line)) {
      props.Notes = P.rich(current ? `${current}\n${line}` : line);
      added.push('Notes');
    }
  }

  if (Object.keys(props).length === 0) return { page: existing, action: 'unchanged', added, warnings };
  const page = await notion.updatePage(existing.id, props);
  return { page, action: 'updated', added, warnings };
}

// ---- interactions ---------------------------------------------------------------------------

export async function createMeeting(
  notion: NotionClient,
  dbId: string,
  personId: string,
  personName: string,
  note: string,
  today: string,
  event: { name: string } | null = null,
): Promise<NotionPage> {
  const summary = [note, event ? `Event: ${event.name}` : ''].filter(Boolean).join(' · ');
  const titleText = event ? `Met ${personName} at ${event.name}` : `Met ${personName}`;
  // A capture that is sent twice (a lost reply, or the offline queue retrying) must not log the meeting twice.
  const same = await notion.query(dbId, { property: 'Title', title: { contains: titleText } }, 10);
  const existing = same.find(
    (m) => m.properties.Date?.date?.start === today && (m.properties.People?.relation ?? []).some((r: any) => r.id === personId),
  );
  if (existing) return existing;
  return notion.createPage(dbId, {
    Title: P.title(titleText),
    Type: P.select(event ? 'Event' : 'In person'),
    Date: P.date(today),
    People: P.relation([personId]),
    'Needs follow-up': P.checkbox(false),
    Summary: P.rich(summary || 'Met in person. Added from the contact capture app.'),
  });
}
