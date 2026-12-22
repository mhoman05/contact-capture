// The "People" tab: your whole People database on the phone. A list you can search, sort and filter; tap a name for
// the details (contact info, notes, meetings and interactions), then edit, call, message, save to the phone or delete.
// The phone keeps its own copy (IndexedDB): the first open reads everything once, later opens only fetch what changed.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: nothing to remember */ } },
  };
  const cfg = () => ({ url: location.origin, tok: store.get('cc.tok') });
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const today = () => ymd(new Date());
  const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };

  // ---- the phone's copy of the database ------------------------------------------
  let dbp = null;
  const idb = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('cc-people', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const kvGet = async () => { try { const d = await idb(); return await new Promise((res) => { const q = d.transaction('kv').objectStore('kv').get('state'); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); } catch { return null; } };
  const kvSet = async (v) => { try { const d = await idb(); await new Promise((res) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, 'state'); t.oncomplete = res; t.onerror = res; }); } catch { /* storage unavailable: the list is then re-read each time */ } };

  const FORMAT = 5; // bump when the people records gain a field: the phone's old copy is then read in full once
  let state = { items: {}, syncedAt: '', fullAt: '', v: FORMAT };
  let stale = true, syncing = false, loadedAt = 0, current = null, editing = false, pairs = null;
  const ui = { filter: 'all', sort: store.get('cc.p.sort', 'az'), tier: '', space: store.get('cc.p.space', ''), event: '', city: '' };
  const all = () => Object.values(state.items);
  const dismissed = (() => { try { return new Set(JSON.parse(store.get('cc.dupe.no', '[]'))); } catch { return new Set(); } })();
  const pairKey = (p) => [p.a.id, p.b.id].sort().join('|');

  // The day of the last contact; for someone with none logged yet, the day they were added.
  const lastSeen = (p) => p.last_contact || (p.created || '').slice(0, 10);
  const ageText = (p) => (p.last_contact ? 'last contact ' + agoDay(p.last_contact) : 'no contact logged');
  // ---- cities (taken from the Location text) ------------------------------------------------------
  const COUNTRIES = new Set(['spain', 'espana', 'germany', 'deutschland', 'switzerland', 'schweiz', 'suisse', 'united kingdom', 'uk', 'england', 'united states', 'usa', 'us', 'france', 'italy', 'italia', 'portugal', 'netherlands', 'nederland', 'austria', 'osterreich', 'belgium', 'luxembourg', 'ireland', 'sweden', 'norway', 'denmark', 'finland', 'poland', 'malta', 'cyprus', 'greece', 'turkey', 'uae', 'united arab emirates', 'singapore', 'hong kong', 'canada']);
  const CITY_NAMES = { 'frankfurt am main': 'Frankfurt', 'frankfurt main': 'Frankfurt', zurich: 'Zurich', munchen: 'Munich', koln: 'Cologne', geneve: 'Geneva', lisboa: 'Lisbon', wien: 'Vienna', roma: 'Rome', milano: 'Milan', 'new york city': 'New York', nyc: 'New York', 'palma de mallorca': 'Palma' };
  /** { key, name } of the city in a Location text, or null. "Mainzer Landstraße 10, 60325 Frankfurt am Main" and "Madrid, Community of Madrid, Spain" both work. */
  function cityOf(location) {
    const text = String(location || '').trim();
    if (!text) return null;
    const parts = text.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    const POST = /(^|\s)(\d{4,5}|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})(\s|$)/; // 60325 · 8001 · SW1A 2AA
    let city = '';
    const i = parts.findIndex((x) => POST.test(x) && /\p{L}{3,}/u.test(x.replace(POST, ' ')));
    if (i >= 0) city = parts[i].replace(POST, ' ').trim();                       // an address: the city is in the part with the postcode
    else if (parts.length > 1 && /\d/.test(parts[0])) city = parts.filter((x) => !COUNTRIES.has(fold(x)) && !/\d/.test(x)).pop() || ''; // a street address without a postcode
    else city = parts.find((x) => !COUNTRIES.has(fold(x))) || '';                // "City, Region, Country": the first part that is not a country
    city = city.replace(/\b(greater|metropolitan area|area|region)\b/gi, '').replace(/\s+/g, ' ').trim();
    if (!city || /\d/.test(city)) return null;
    const key = fold(city);
    return { key: CITY_NAMES[key] ? fold(CITY_NAMES[key]) : key, name: CITY_NAMES[key] || city };
  }
  const cityKey = (p) => { const c = cityOf(p.location); return c ? c.key : '__none'; };
  const due = (p) => !!p.next_followup && p.next_followup <= today();
  function updateBadge() {
    const n = all().filter(due).length;
    $('tabRecent').textContent = n ? 'People (' + n + ')' : 'People';
    if (window.CCBadge) CCBadge.set('people', n);
  }
  const words = (d, date) => (d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? d + ' days ago' : d < 365 ? Math.max(1, Math.round(d / 30)) + (Math.max(1, Math.round(d / 30)) === 1 ? ' month ago' : ' months ago') : date.toLocaleDateString());
  function ago(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    return words(Math.floor((Date.now() - date) / 864e5), date);
  }
  /** "3 days ago" for a YYYY-MM-DD, counted in calendar days (not hours since noon). */
  function agoDay(day) {
    const [y, m, d] = day.split('-').map(Number), date = new Date(y, m - 1, d), now = new Date();
    return words(Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - date) / 864e5), date);
  }
  const setStatus = (msg, bad) => { const s = $('recStatus'); s.textContent = msg; s.classList.toggle('bad', !!bad); };
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  async function api(path, init = {}) {
    const c = cfg();
    if (!c.tok) throw new Error('Connect the service first: open Add and tap ⚙.');
    let res;
    try { res = await fetch(c.url + path, { ...init, headers: { Authorization: 'Bearer ' + c.tok, 'Content-Type': 'application/json' } }); }
    catch { const err = new Error('No connection.'); err.retryable = true; throw err; }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error('The access token was not accepted. Check it under ⚙ on Add.');
    if (!res.ok) { const err = new Error(data.error || 'Something went wrong (' + res.status + ').'); err.retryable = res.status === 429 || res.status >= 500; throw err; }
    return data;
  }
  const LISTS = ['events', 'event_dates', 'contact_type', 'previous_companies', 'can_introduce_companies', 'potential_intro_ids', 'introduced_by_ids', 'introduced_ids', 'can_introduce_ids'];
  const norm = (p) => { const q = { ...p, tier: p.tier || '', space: p.space || '', notes: p.notes || '', last_contact: p.last_contact || '' }; for (const k of LISTS) q[k] = p[k] || []; return q; };
  const persist = () => kvSet(state);

  // ---- syncing ---------------------------------------------------------------------
  async function sync(full) {
    if (syncing) return;
    if (window.CCOutbox) {
      await CCOutbox.flush();
      if (CCOutbox.count('person')) { renderOutbox(); return; } // edits are still waiting: reading now would overwrite them on this phone
    }
    syncing = true;
    const started = new Date().toISOString();
    const doFull = full || !state.syncedAt || state.v !== FORMAT || Date.now() - Date.parse(state.fullAt || 0) > 864e5; // everything again once a day, to notice people deleted in Notion
    const items = doFull ? {} : { ...state.items };
    const since = doFull ? '' : new Date(Date.parse(state.syncedAt) - 120000).toISOString();
    let cursor = '';
    try {
      do {
        const q = new URLSearchParams(); if (cursor) q.set('cursor', cursor); if (since) q.set('since', since);
        const data = await api('/people/list' + (q.toString() ? '?' + q : ''));
        for (const p of data.people) items[p.id] = norm(p);
        cursor = data.next_cursor || '';
        if (doFull) { setStatus('Loading people… ' + Object.keys(items).length); if (!state.syncedAt) { state = { ...state, items: { ...items } }; render(); } }
      } while (cursor);
      state = { items, syncedAt: started, fullAt: doFull ? started : state.fullAt, v: FORMAT };
      await persist(); stale = false; loadedAt = Date.now(); setStatus('');
    } catch (e) {
      setStatus(all().length ? 'Could not reach Notion (' + e.message + '). Showing the copy on this phone.' : e.message, !all().length);
    }
    syncing = false; render();
  }

  // ---- the list ---------------------------------------------------------------------
  function visible() {
    const q = fold($('recFilter').value.trim());
    const quietBefore = plusDays(-90);
    let list = all().filter((p) => (ui.filter === 'review' ? p.needs_review : ui.filter === 'due' ? due(p) : ui.filter === 'quiet' ? lastSeen(p) < quietBefore : true))
      .filter((p) => !ui.event || p.events.includes(ui.event))
      .filter((p) => !ui.city || cityKey(p) === ui.city)
      .filter((p) => !ui.space || (ui.space === 'Personal' ? p.space === 'Personal' || p.space === 'Both' : p.space !== 'Personal')) // empty counts as Work, Both shows on both sides
      .filter((p) => !ui.tier || (ui.tier === 'none' ? !p.tier : p.tier === ui.tier))
      .filter((p) => !q || fold([p.name, p.company, p.role, p.email, p.phone, p.how, p.notes, p.latest, p.events.join(' '), p.location, p.tier].join(' ')).includes(q));
    if (ui.filter === 'due') list.sort((a, b) => a.next_followup.localeCompare(b.next_followup));
    else if (ui.filter === 'quiet' || ui.sort === 'quiet') list.sort((a, b) => lastSeen(a).localeCompare(lastSeen(b)));
    else if (ui.sort === 'new') list.sort((a, b) => (b.created || '').localeCompare(a.created || ''));
    else list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return list;
  }

  /** event name -> date, from what the people carry */
  function eventDates() {
    const m = new Map();
    for (const p of all()) p.events.forEach((n, i) => { if (p.event_dates[i] && !m.has(n)) m.set(n, p.event_dates[i]); });
    return m;
  }
  let eventSig = '';
  function fillEventSelect() {
    const m = eventDates();
    const names = [...new Set(all().flatMap((p) => p.events))].sort((a, b) => (m.get(b) || '').localeCompare(m.get(a) || '') || a.localeCompare(b));
    const sig = names.join('|');
    if (sig !== eventSig) { eventSig = sig; $('recEvent').replaceChildren(new Option('Any event', ''), ...names.map((n) => new Option(n + (m.get(n) ? ' · ' + m.get(n) : ''), n))); }
    if (ui.event && !names.includes(ui.event)) ui.event = '';
    $('recEvent').value = ui.event;
  }

  let citiesExpanded = false;
  function renderCities() {
    const box = $('recCities');
    const counts = new Map(); // key -> { name, n, spellings }
    for (const p of all()) {
      const c = cityOf(p.location); const key = c ? c.key : '__none';
      const e = counts.get(key) || { name: c ? c.name : 'No city', n: 0, spell: new Map() };
      e.n++; if (c) e.spell.set(c.name, (e.spell.get(c.name) || 0) + 1); counts.set(key, e);
    }
    for (const e of counts.values()) if (e.spell.size) e.name = [...e.spell.entries()].sort((a, b) => b[1] - a[1])[0][0]; // the most used spelling
    const list = [...counts.entries()].filter(([k]) => k !== '__none').sort((a, b) => b[1].n - a[1].n || a[1].name.localeCompare(b[1].name));
    if (ui.city && !counts.has(ui.city)) ui.city = '';
    box.classList.toggle('hidden', list.length < 2);
    const top = citiesExpanded ? list : list.slice(0, 5);
    const chips = top.map(([k, e]) => { const b = el('button', 'chip', e.name + ' ' + e.n); b.type = 'button'; b.dataset.city = k; b.setAttribute('aria-pressed', String(ui.city === k)); b.onclick = () => { ui.city = ui.city === k ? '' : k; render(); }; return b; });
    // a chosen city that is not among the first five stays visible
    if (ui.city && !top.some(([k]) => k === ui.city) && counts.has(ui.city)) { const e = counts.get(ui.city); const b = el('button', 'chip', e.name + ' ' + e.n); b.type = 'button'; b.dataset.city = ui.city; b.setAttribute('aria-pressed', 'true'); b.onclick = () => { ui.city = ''; render(); }; chips.unshift(b); }
    if (list.length > 5) { const more = el('button', 'chip', citiesExpanded ? 'Fewer' : '+' + (list.length - 5)); more.type = 'button'; more.onclick = () => { citiesExpanded = !citiesExpanded; renderCities(); }; chips.push(more); }
    if (counts.has('__none') && citiesExpanded) { const e = counts.get('__none'); const b = el('button', 'chip', 'No city ' + e.n); b.type = 'button'; b.dataset.city = '__none'; b.setAttribute('aria-pressed', String(ui.city === '__none')); b.onclick = () => { ui.city = ui.city === '__none' ? '' : '__none'; render(); }; chips.push(b); }
    box.replaceChildren(el('span', 'muted', 'City'), ...chips);
    box.style.flexWrap = 'wrap'; box.style.alignItems = 'center';
  }

  /** The line of "What's the latest" that holds what you searched for, when the name, company and role do not. */
  function latestMatch(p) {
    const q = fold($('recFilter').value.trim());
    if (!q || fold([p.name, p.company, p.role].join(' ')).includes(q)) return '';
    const line = String(p.latest || '').split('\n').map((x) => x.trim()).find((x) => fold(x).includes(q));
    if (!line) return '';
    const from = Math.max(0, fold(line).indexOf(q) - 50);
    return (from ? '…' : '') + line.slice(from, from + 120) + (line.length > from + 120 ? '…' : '');
  }

  function render() {
    const dupMode = ui.filter === 'dupes';
    const opt = (v, text) => { $('recShow').querySelector('[value=' + v + ']').textContent = text; };
    opt('dupes', 'Duplicates' + (pairs ? ' (' + pairs.filter((p) => !dismissed.has(pairKey(p))).length + ')' : ''));
    const personal = all().filter((p) => p.space === 'Personal' || p.space === 'Both').length;
    const chipText = { '': 'All ' + all().length, Work: 'Work ' + (all().length - all().filter((p) => p.space === 'Personal').length), Personal: 'Personal ' + personal };
    document.querySelectorAll('#recChips button').forEach((b) => { b.textContent = chipText[b.dataset.s]; b.setAttribute('aria-pressed', String(b.dataset.s === ui.space)); });
    $('recShow').value = ui.filter;
    for (const id of ['recList', 'recFilter', 'recTools', 'recCount']) $(id).classList.toggle('hidden', dupMode);
    $('dupList').classList.toggle('hidden', !dupMode);
    $('recSort').value = ui.sort; $('recTier').value = ui.tier; fillEventSelect();
    $('recAfter').classList.toggle('hidden', dupMode || !all().some((p) => p.events.length));
    if (window.CCAfter) CCAfter.refreshView();
    const quiet = all().filter((p) => lastSeen(p) < plusDays(-90)).length;
    opt('quiet', 'Quiet 90+ days' + (quiet ? ' (' + quiet + ')' : ''));
    opt('due', 'Follow up' + (all().filter(due).length ? ' (' + all().filter(due).length + ')' : ''));
    opt('review', 'To review' + (all().some((p) => p.needs_review) ? ' (' + all().filter((p) => p.needs_review).length + ')' : ''));
    updateBadge(); renderOutbox();
    if (dupMode) { renderDupes(); return; }

    renderCities();
    const list = visible();
    $('recCount').textContent = list.length === all().length ? all().length + ' people' : list.length + ' of ' + all().length + ' people';
    const box = $('recList'); box.replaceChildren();
    // Rows, each with an optional heading above it: letters for A–Z, events (newest first) for "By event".
    const rows = [];
    if (ui.sort === 'event' && ui.filter !== 'due' && ui.filter !== 'quiet') {
      const groups = new Map();
      for (const p of list) for (const n of (ui.event ? [ui.event] : p.events.length ? p.events : [''])) { if (!groups.has(n)) groups.set(n, []); groups.get(n).push(p); }
      const evDate = eventDates();
      const order = [...groups.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : (evDate.get(b) || '').localeCompare(evDate.get(a) || '') || a.localeCompare(b)));
      for (const n of order) groups.get(n).forEach((p, i) => rows.push({ p, head: i ? '' : (n || 'No event') + (evDate.get(n) ? ' · ' + evDate.get(n) : '') + ' (' + groups.get(n).length + ')' }));
    } else {
      let letter = '';
      for (const p of list) {
        let head = '';
        if (ui.sort === 'az' && ui.filter !== 'due') { const l = fold(p.name).charAt(0).toUpperCase(); const h = /[A-Z]/.test(l) ? l : '#'; if (h !== letter) { letter = h; head = h; } }
        rows.push({ p, head });
      }
    }
    for (const { p, head } of rows) {
      if (head) box.append(el('div', 'muted letter', head));
      const b = el('button', 'person'); b.type = 'button';
      const nm = el('span'); nm.style.cssText = 'display:flex;align-items:center;gap:10px;min-width:0'; nm.append(...(window.CCPhotos && p.has_photo ? [CCPhotos.avatar(p, 36)] : []), el('b', '', p.name));
      const top = el('div', 'ptop'); top.append(nm, el('span', 'muted', ui.sort === 'new' ? 'added ' + ago(p.created) : ageText(p)));
      b.append(top);
      const sub = [p.company, p.role].filter(Boolean).join(' · ');
      if (sub) b.append(el('div', 'muted', sub));
      const said = latestMatch(p);
      if (said) b.append(el('div', 'said', said));
      const tags = el('div');
      { const sp = p.space || 'Work'; tags.append(el('span', 'tag sp-' + sp.toLowerCase(), sp)); }
      if (p.tier) tags.append(el('span', 'tag', p.tier.split(' ')[0]));
      if (due(p)) tags.append(el('span', 'tag due', 'Follow up ' + (p.next_followup < today() ? 'overdue' : 'today')));
      else if (p.next_followup) tags.append(el('span', 'tag', 'Follow up ' + p.next_followup));
      if (p.needs_review) tags.append(el('span', 'tag', 'Needs review'));
      for (const e of p.events.slice(0, 1)) tags.append(el('span', 'tag', e));
      if (tags.childNodes.length) b.append(tags);
      b.onclick = () => openSheet(p);
      box.append(b);
    }
    if (!list.length) box.append(el('div', 'muted', all().length ? 'Nobody matches.' : syncing ? 'Loading…' : 'Nobody yet. People you add appear here.'));
  }

  // ---- one person: details first, editing on request -----------------------------------
  const pid = (k) => (k === 'phone' ? 'p-phone-field' : 'p-' + k);
  const FIELDS = ['name', 'company', 'role', 'phone', 'email', 'linkedin', 'telegram', 'location'];
  const history = new Map();
  let lastEl = null;
  const lastText = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' (' + agoDay(d) + ')' : 'None logged yet');

  function line(label, value, href) {
    const row = el('div', 'kv'); row.append(el('span', 'muted', label));
    if (href) { const a = el('a', '', value); a.href = href; a.target = '_blank'; a.rel = 'noopener'; row.append(a); } else row.append(el('span', '', value));
    return row;
  }
  function showPhoto(p) {
    const box = $('pv-photo'); box.replaceChildren();
    if (!window.CCPhotos) return;
    const token = (showPhoto.n = (showPhoto.n || 0) + 1);
    const av = CCPhotos.avatar(p, 72, { always: true, now: true });
    box.append(av);
    CCPhotos.ensureIcon(p).then((r) => {
      if (token !== showPhoto.n) return;
      if (!r) box.append(CCPhotos.addButton(p, (got) => { if (got && token === showPhoto.n) showPhoto(p); persist(); render(); }));
      else persist();
    });
  }
  function showView(p) {
    showPhoto(p);
    $('pv-name').textContent = p.name;
    $('pv-sub').textContent = [p.company, p.role].filter(Boolean).join(' · ');
    const tags = $('pv-tags'); tags.replaceChildren();
    { const sp = p.space || 'Work'; tags.append(el('span', 'tag sp-' + sp.toLowerCase(), sp)); }
    if (p.tier) tags.append(el('span', 'tag', p.tier));
    for (const t of p.contact_type) tags.append(el('span', 'tag', t));
    if (due(p)) tags.append(el('span', 'tag due', 'Follow up ' + (p.next_followup < today() ? 'overdue' : 'today')));
    else if (p.next_followup) tags.append(el('span', 'tag', 'Follow up ' + p.next_followup));
    if (p.needs_review) tags.append(el('span', 'tag', 'Needs review'));
    if (p._pending) tags.append(el('span', 'tag due', 'Waiting to be sent'));
    const acts = $('p-actions'); acts.replaceChildren();
    const link = (label, href) => { const a = el('a', 'btn', label); a.href = href; a.target = '_blank'; a.rel = 'noopener'; acts.append(a); };
    if (p.phone) { link('📞 Call', 'tel:' + p.phone.replace(/[^\d+]/g, '')); link('💬 WhatsApp', 'https://wa.me/' + p.phone.replace(/\D/g, '')); }
    if (p.email) link('✉ Email', 'mailto:' + p.email);
    if (p.telegram) link('Telegram', p.telegram);
    if (p.linkedin) link('LinkedIn', p.linkedin);
    const info = $('pv-info'); info.replaceChildren();
    if (p.company) { const row = line('Company', p.company); if (window.CCCompanies && CCCompanies.byName(p.company)) { const b = row.lastChild; b.style.textDecoration = 'underline'; b.style.cursor = 'pointer'; b.onclick = () => { closeSheet(); CCCompanies.openByName(p.company); }; } info.append(row); }
    if (p.phone) info.append(line('Phone', p.phone, 'tel:' + p.phone.replace(/[^\d+]/g, '')));
    if (p.email) info.append(line('Email', p.email, 'mailto:' + p.email));
    if (p.linkedin) info.append(line('LinkedIn', p.linkedin.replace(/^https?:\/\/(www\.)?/, ''), p.linkedin));
    if (p.telegram) info.append(line('Telegram', p.telegram.replace(/^https?:\/\//, ''), p.telegram));
    if (p.location) info.append(line('Location', p.location));
    if (p.how) info.append(line('How we met', p.how));
    if (p.events.length) info.append(line('Events', p.events.join(', ')));
    lastEl = line('Last contact', lastText(p.last_contact)); info.append(lastEl);
    if (p.next_followup) info.append(line('Next follow-up', p.next_followup));
    if (p.created) info.append(line('Added', new Date(p.created).toLocaleDateString()));
    if (!info.childNodes.length) info.append(el('div', 'muted', 'No contact details yet. Tap Edit to add some.'));
    $('p-notes').textContent = p.notes || 'No notes yet.';
    $('p-notion').href = p.url;
    $('pv-latestcard').classList.toggle('hidden', !p.latest);
    $('pv-latest').textContent = p.latest || '';
    renderMore(p);
    renderPersonTasks(p);
    loadHistory(p);
  }
  // Every other Notion field of the person, shown when the section is opened (empty ones as a dash).
  function renderMore(p) {
    const body = $('pv-more-body'); body.replaceChildren();
    const names = (ids) => { const out = el('span'); ids.forEach((id, i) => { const q = state.items[id]; if (!q) return; if (out.childNodes.length) out.append(', '); const a = el('a', '', q.name); a.href = '#'; a.onclick = (e) => { e.preventDefault(); openSheet(q); }; out.append(a); }); return out; };
    const add = (label, v) => {
      const row = el('div', 'kv'); row.append(el('span', 'muted', label));
      const empty = v == null || v === '' || (Array.isArray(v) && !v.length) || (v instanceof Node && !v.childNodes.length);
      row.append(empty ? el('span', 'muted', '—') : v instanceof Node ? v : el('span', '', Array.isArray(v) ? v.join(', ') : String(v)));
      body.append(row);
    };
    const day = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
    add('Space', p.space || 'Work (not set)'); add('Tier', p.tier); add('Contact type', p.contact_type);
    add('Follow-up status', p.follow_up_status); add('Next contact due', day(p.next_contact_due)); add('Cadence (days)', p.cadence); add('Last enriched', day(p.last_enriched));
    add('Target status', p.target_status); add('Target priority', p.target_priority); add('Why they matter', p.why); add('Potential intro', names(p.potential_intro_ids));
    add('Introduced by', names(p.introduced_by_ids)); add('Introduced', names(p.introduced_ids)); add('Can introduce', names(p.can_introduce_ids)); add('Can introduce (companies)', p.can_introduce_companies);
    add('Previous companies', p.previous_companies); add('Birthday', day(p.birthday));
    add('Meetings', p.meetings_count); add('Open tasks', p.open_tasks); add('Needs enrichment', p.needs_enrichment); add('Review', p.review);
    add('Last edited in Notion', p.edited ? new Date(p.edited).toLocaleDateString() : '');
    const open = el('a', '', 'Open this page in Notion'); open.href = p.url; open.target = '_blank'; open.rel = 'noopener'; open.style.display = 'inline-block'; open.style.margin = '8px 0';
    body.append(open);
  }
  function renderPersonTasks(p) {
    const box = $('pv-tasks'); box.replaceChildren();
    const list = window.CCTasks ? CCTasks.forPerson(p.id) : [];
    for (const t of list) {
      const row = el('div', 'kv'); row.style.cursor = 'pointer';
      row.append(el('span', 'muted', t.due || '—')); const b = el('span'); b.append(el('b', '', t.title)); if (t.waiting) b.append(el('span', 'muted', ' · waiting on'));
      row.append(b); row.onclick = () => { if (window.CCTasks) CCTasks.openTask(t.id); };
      box.append(row);
    }
    if (!list.length) box.append(el('div', 'muted', 'No open tasks for this person.'));
  }
  // ---- log a meeting or interaction -------------------------------------------------------------
  const DIRECTION_TYPES = ['Call', 'Online call', 'WhatsApp / Message', 'Email', 'LinkedIn'];
  const LOG_MAX = 1900; // what one Notion text field takes; the service would cut off the rest
  const mic = window.CCMic ? CCMic.attach({ box: $('l-summary'), button: $('l-mic'), lang: $('l-miclang'), side: $('l-micside'), status: $('l-micmsg'), changed: () => countLog() }) : { stop() {} };
  if (!window.CCMic) $('l-micside').classList.add('hidden');
  function countLog() {
    const n = $('l-summary').value.trim().length;
    $('l-count').classList.toggle('hidden', n < LOG_MAX - 400);
    $('l-count').classList.toggle('late', n > LOG_MAX);
    $('l-count').textContent = n > LOG_MAX ? 'Too long by ' + (n - LOG_MAX) + ' characters. Shorten it before saving.' : n + ' of ' + LOG_MAX + ' characters';
  }
  $('l-summary').addEventListener('input', countLog);
  let fromList = false; // opened from the after-event checklist: go back there after saving
  let group = []; // the ids of the people this entry is about
  let autoNext = false; // the follow-up choice was preselected for one person, not picked by you
  const groupPeople = () => group.map((id) => state.items[id] || (current && current.id === id ? current : null)).filter(Boolean);
  /** "Ann Adams", "Ann Adams and Bob Brown" or "Ann Adams and 3 others", as the service words its titles. */
  const withNames = (list) => (list.length > 2 ? list[0].name + ' and ' + (list.length - 1) + ' others' : list.map((p) => p.name).join(' and '));
  function showGroup() {
    const list = groupPeople(), many = list.length > 1;
    $('l-who').textContent = many ? list.length + ' people' : list[0] ? list[0].name : '';
    if (window.CCPick) CCPick.chips($('l-people'), group, many ? (id) => { group = group.filter((x) => x !== id); showGroup(); } : null);
    $('l-nexthead').textContent = many ? 'Next follow-up for all ' + list.length : 'Next follow-up with this person';
    $('l-cur').textContent = many ? 'Your choice applies to each of them.' : list[0] && list[0].next_followup ? 'Currently: ' + list[0].next_followup : 'Currently: none set';
    if (many && autoNext) { $('l-next').value = 'keep'; autoNext = false; }
  }
  $('l-next').onchange = () => { autoNext = false; };
  $('l-add').onclick = () => {
    mic.stop();
    const events = groupPeople().flatMap((p) => p.events.map((n, i) => ({ n, d: p.event_dates[i] || '' }))).sort((a, b) => b.d.localeCompare(a.d)).map((x) => x.n);
    CCPick.open({ ids: group, events: [...new Set(events)], button: (n) => (n ? 'Done (' + n + (n === 1 ? ' person)' : ' people)') : 'Tick who was there'), done: (ids) => { group = ids; showGroup(); } });
  };
  /** start: { type, direction, next, ids } preselects those fields (used by the after-event checklist). */
  function openLog(p, start) {
    current = p; fromList = !!start;
    mic.stop(); $('l-micmsg').textContent = '';
    group = (start && start.ids) || [p.id];
    $('l-type').value = (start && start.type) || store.get('cc.log.type', 'In person'); $('l-date').value = today();
    $('l-dir').value = (start && start.direction) || ''; $('l-title').value = ''; $('l-summary').value = ''; $('l-fu').checked = false; $('l-next').value = (start && start.next) || 'keep';
    countLog(); $('l-save').disabled = false;
    autoNext = !!(start && start.next && start.next !== 'keep'); showGroup();
    $('l-msg').textContent = ''; $('l-msg').classList.remove('bad'); typeChanged();
    $('logSheet').classList.remove('hidden'); $('logSheet').scrollTop = 0;
  }
  function typeChanged() {
    const t = $('l-type').value;
    $('l-dirwrap').classList.toggle('hidden', !DIRECTION_TYPES.includes(t));
    $('l-fuwrap').classList.toggle('hidden', t === 'Meeting'); // the Meetings database has no such flag
  }
  $('l-type').onchange = typeChanged;
  document.querySelectorAll('[data-ldate]').forEach((b) => { b.onclick = () => { $('l-date').value = plusDays(Number(b.dataset.ldate)); }; });
  const closeLog = () => { mic.stop(); $('logSheet').classList.add('hidden'); if (fromList) current = null; };
  $('l-close').onclick = closeLog;
  $('pv-log').onclick = () => { if (current) openLog(current); };
  /** A just-logged entry, shown at once in the person's history and counted as their last contact. */
  function localLog(p, body, logged, names) {
    const item = { kind: body.type === 'Meeting' ? 'meeting' : 'interaction', title: (logged && logged.title) || body.title || body.type + ' with ' + (names || p.name), type: body.type, date: body.date, summary: body.summary, url: (logged && logged.url) || '', pending: !logged };
    if (logged) history.delete(p.id); // read again from Notion, with the link to the page
    else if (history.has(p.id)) history.set(p.id, [item, ...history.get(p.id)].sort((a, b) => b.date.localeCompare(a.date)));
    const q = { ...(state.items[p.id] || p) };
    if (body.date <= today() && body.date > (q.last_contact || '')) q.last_contact = body.date;
    state.items[p.id] = q;
    return q;
  }
  $('l-save').onclick = async () => {
    if (!current) return;
    mic.stop(); countLog();
    if ($('l-summary').value.trim().length > LOG_MAX) { $('l-msg').classList.add('bad'); $('l-msg').textContent = 'Not saved yet: the text is too long.'; return; }
    const people = groupPeople();
    if (!people.length) return;
    const origin = people.find((x) => x.id === current.id) || people[0], names = withNames(people);
    const type = $('l-type').value, back = fromList;
    const body = { type, person_ids: people.map((x) => x.id), date: $('l-date').value || today(), today: today(), title: $('l-title').value.trim(), summary: $('l-summary').value.trim(), direction: DIRECTION_TYPES.includes(type) ? $('l-dir').value : '', needs_followup: type !== 'Meeting' && $('l-fu').checked };
    const n = $('l-next').value;
    const followDate = n === 'keep' ? null : n === 'clear' ? '' : plusDays(Number(n));
    $('l-save').disabled = true; $('l-msg').classList.remove('bad'); $('l-msg').textContent = 'Saving to Notion…';
    let logged = null, queued = false;
    try {
      ({ logged } = await api('/interactions/create', { method: 'POST', body: JSON.stringify(body) }));
    } catch (e) {
      if (!e.retryable) { $('l-msg').classList.add('bad'); $('l-msg').textContent = 'Not saved: ' + e.message; $('l-save').disabled = false; return; }
      CCOutbox.add({ kind: 'log', path: '/interactions/create', body, label: type + ' with ' + names, personId: people[0].id, personIds: body.person_ids }); queued = true;
    }
    store.set('cc.log.type', type);
    const after = people.map((p) => localLog(p, body, logged, names));
    const failed = [];
    if (followDate !== null) {
      for (let i = 0; i < after.length; i++) {
        const p = people[i], followBody = { id: p.id, today: today(), next_followup: followDate };
        if (after.length > 1) $('l-msg').textContent = 'Saving the follow-up date, ' + (i + 1) + ' of ' + after.length + '…';
        try {
          if (!logged) throw Object.assign(new Error('waiting'), { retryable: true }); // keep the order: the log first, then the follow-up date
          const { person } = await api('/people/update', { method: 'POST', body: JSON.stringify(followBody) });
          after[i] = { ...norm(person), last_contact: after[i].last_contact };
        } catch (e) {
          if (e.retryable) { CCOutbox.add({ kind: 'person', path: '/people/update', body: followBody, label: 'Follow-up date for ' + p.name, personId: p.id }); after[i] = applyPatch(after[i], followBody); queued = true; }
          else failed.push(p.name + ' (' + e.message + ')');
        }
      }
    }
    for (const q of after) state.items[q.id] = q;
    await persist(); render();
    if (logged) stale = true;
    closeLog();
    const message = (queued ? 'No signal: saved on this phone. It goes to Notion by itself when you are online.' : 'Logged: ' + logged.title + ' (' + logged.date + ').') + (failed.length ? ' The follow-up date was not saved for ' + failed.join(', ') + '.' : '');
    if (window.CCAfter) CCAfter.logged(logged ? body : null, message);
    if (!back) { openSheet(state.items[origin.id]); $('p-vmsg').textContent = message; }
    $('l-save').disabled = false;
  };

  $('pv-addtask').onclick = () => { if (!current || !window.CCTasks) return; const p = current; closeSheet(); CCTasks.startAdd({ id: p.id, name: p.name }); };
  async function loadHistory(p) {
    const box = $('pv-history');
    const draw = (items) => {
      const best = items.filter((h) => h.date && h.date <= today()).map((h) => h.date).concat(p.last_contact || '').sort().at(-1) || '';
      if (lastEl && current && current.id === p.id && best !== (p.last_contact || '')) lastEl.lastChild.textContent = lastText(best);
      const kept = state.items[p.id];
      if (kept && best > (kept.last_contact || '')) { kept.last_contact = best; persist(); render(); } // the list learns it too
      box.replaceChildren();
      if (!items.length) { box.append(el('div', 'muted', 'No meetings or interactions logged yet.')); return; }
      for (const h of items) {
        const row = el('div', 'kv');
        row.append(el('span', 'muted', h.date || '—'));
        const t = el('span'); t.append(el('b', '', h.title), el('span', 'muted', ' · ' + h.type)); if (h.pending) t.append(el('span', 'tag due', 'Waiting to be sent'));
        // Emails logged from Gmail carry a link to the thread; show it as a button and keep the text short.
        const mail = (h.summary || '').match(/https:\/\/mail\.google\.com\/\S+/);
        const text = (h.summary || '').replace(/\s*Auto-logged from Gmail:.*$/s, '').trim();
        if (text) t.append(el('div', 'muted', text.length > 160 ? text.slice(0, 157) + '…' : text));
        const links = el('div', '');
        links.style.marginTop = '4px';
        const open = (label, href) => { const a = el('a', 'btn chip', label); a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.style.cssText = 'display:inline-block;text-decoration:none;margin:0 6px 4px 0;padding:6px 12px'; links.append(a); };
        if (h.url) open(h.kind === 'meeting' ? '📝 Open meeting notes' : '↗ Open in Notion', h.url);
        if (mail) open('✉ Open email', mail[0]);
        if (h.id && !h.pending && window.CCEntry) { const b = el('button', 'chip', '✎ Edit'); b.type = 'button'; b.style.cssText = 'margin:0 6px 4px 0;padding:6px 12px'; b.onclick = () => CCEntry.open(h.id); links.append(b); }
        if (links.childNodes.length) t.append(links);
        row.append(t); box.append(row);
      }
    };
    if (history.has(p.id)) { draw(history.get(p.id)); return; }
    box.replaceChildren(el('div', 'muted', 'Loading…'));
    try {
      const { history: items } = await api('/people/history?id=' + encodeURIComponent(p.id));
      history.set(p.id, items);
      if (current && current.id === p.id) draw(items);
    } catch (e) { if (current && current.id === p.id) box.replaceChildren(el('div', 'muted', 'Could not load the history (' + e.message + ').')); }
  }
  function openSheet(p, edit) {
    current = p; setEditing(!!edit);
    for (const k of FIELDS) $(pid(k)).value = p[k] || '';
    $('p-note').value = ''; $('p-follow').value = p.next_followup || ''; $('p-review').checked = !!p.needs_review; $('p-tier').value = p.tier || ''; $('p-space').value = p.space || '';
    $('p-msg').textContent = ''; $('p-msg').classList.remove('bad'); $('p-vmsg').textContent = '';
    showView(p);
    $('personSheet').classList.remove('hidden'); $('personSheet').scrollTop = 0;
  }
  function setEditing(on) { editing = on; $('pv').classList.toggle('hidden', on); $('pe').classList.toggle('hidden', !on); }
  const closeSheet = () => { $('personSheet').classList.add('hidden'); current = null; if (window.CCAfter) CCAfter.refreshView(); };
  $('p-close').onclick = () => (editing ? setEditing(false) : closeSheet());
  $('p-edit').onclick = () => { setEditing(true); $('personSheet').scrollTop = 0; };
  $('p-cancel').onclick = () => { openSheet(current); };

  // What a saved edit looks like on the phone before Notion has confirmed it (the service's answer replaces it later).
  function applyPatch(p, patch) {
    const q = { ...p, _pending: true };
    for (const k of [...FIELDS, 'tier', 'space', 'needs_review', 'next_followup']) if (k in patch) q[k] = patch[k];
    if (patch.note) { const line = (patch.today || today()) + ': ' + patch.note; q.notes = p.notes ? p.notes + '\n' + line : line; }
    return q;
  }
  async function queuePersonEdit(p, body, label) {
    const q = applyPatch(p, body);
    state.items[p.id] = q; await persist();
    CCOutbox.add({ kind: 'person', path: '/people/update', body, label, personId: p.id });
    render();
    return q;
  }

  /** Changes fields of one person without opening them (used by the meeting briefing). 'saved', 'queued' (no signal) or 'error'. */
  async function quickUpdate(id, fields) {
    const p = state.items[id]; if (!p) return 'error';
    const body = { id, today: today(), ...fields };
    try {
      const { person } = await api('/people/update', { method: 'POST', body: JSON.stringify(body) });
      state.items[id] = norm(person); await persist(); render();
      return 'saved';
    } catch (e) {
      if (e.retryable) { await queuePersonEdit(p, body, 'Edit ' + p.name); return 'queued'; }
      return 'error';
    }
  }

  async function save(extra) {
    if (!current) return;
    const body = { id: current.id, today: today(), ...extra };
    for (const k of FIELDS) { const v = $(pid(k)).value.trim(); if (v !== (current[k] || '')) body[k] = v; }
    const note = $('p-note').value.trim(); if (note) body.note = note;
    if ($('p-tier').value !== (current.tier || '')) body.tier = $('p-tier').value;
    if ($('p-space').value !== (current.space || '')) body.space = $('p-space').value;
    if ($('p-review').checked !== !!current.needs_review) body.needs_review = $('p-review').checked;
    if (!('next_followup' in body) && $('p-follow').value !== (current.next_followup || '')) body.next_followup = $('p-follow').value;
    if (Object.keys(body).length <= 2) { $('p-msg').textContent = 'Nothing changed.'; return; }
    $('p-save').disabled = true; $('p-msg').classList.remove('bad'); $('p-msg').textContent = 'Saving to Notion…';
    try {
      const { person } = await api('/people/update', { method: 'POST', body: JSON.stringify(body) });
      state.items[person.id] = norm(person); await persist();
      render(); openSheet(state.items[person.id]); $('p-vmsg').textContent = 'Saved to Notion.';
    } catch (e) {
      if (e.retryable) {
        // No signal (or the service has a hiccup): keep the change on the phone and send it later.
        const q = await queuePersonEdit(current, body, 'Edit ' + current.name);
        openSheet(q); $('p-vmsg').textContent = 'No signal: saved on this phone. It goes to Notion by itself when you are online.';
      } else { $('p-msg').classList.add('bad'); $('p-msg').textContent = 'Not saved: ' + e.message; }
    }
    $('p-save').disabled = false;
  }
  $('p-save').onclick = () => save({});
  $('p-done').onclick = () => { $('p-follow').value = ''; if (!$('p-note').value.trim()) $('p-note').value = 'Followed up'; save({ next_followup: '' }); };
  document.querySelectorAll('[data-snooze]').forEach((b) => { b.onclick = () => { $('p-follow').value = plusDays(Number(b.dataset.snooze)); }; });
  $('p-savephone').onclick = async () => {
    if (!current) return;
    $('p-vmsg').textContent = 'Saving to Google Contacts…';
    const m = await CCVcard.addToContacts({ ...current, note: current.how || '' });
    $('p-vmsg').textContent = m;
  };
  $('p-delete').onclick = async () => {
    if (!current || !confirm('Delete ' + current.name + '? They (and the meeting logged for them) go to Notion\'s trash, restorable there for 30 days.')) return;
    $('p-delete').disabled = true;
    try {
      await api('/people/delete', { method: 'POST', body: JSON.stringify({ id: current.id }) });
      delete state.items[current.id]; await persist();
      if (pairs) pairs = pairs.filter((p) => p.a.id !== current.id && p.b.id !== current.id);
      closeSheet(); render(); setStatus('Deleted.');
    } catch (e) { $('p-vmsg').textContent = 'Not deleted: ' + e.message; }
    $('p-delete').disabled = false;
  };

  // ---- duplicate suggestions --------------------------------------------------------
  async function loadPairs() {
    setStatus('Looking for duplicates…');
    try { pairs = (await api('/people/duplicates')).pairs; setStatus(''); }
    catch (e) { setStatus(e.message, true); }
    render();
  }
  function who(p, suggested, onKeep) {
    const d = el('div', 'who');
    const head = el('div', 'ptop'); head.append(el('b', '', p.name), el('span', 'muted', 'added ' + ago(p.created)));
    d.append(head);
    const lines = [[p.company, p.role].filter(Boolean).join(' · '), [p.email, p.phone].filter(Boolean).join(' · '), [p.linkedin && 'LinkedIn', p.telegram && 'Telegram'].filter(Boolean).join(' · '), p.events.join(', '), p.notes ? p.notes.split('\n').pop() : ''];
    for (const l of lines) if (l) d.append(el('div', 'muted', l));
    const b = el('button', suggested ? 'primary' : '', 'Keep this one' + (suggested ? ' (suggested)' : '')); b.type = 'button'; b.style.marginTop = '6px'; b.style.minHeight = '40px'; b.style.width = '100%';
    b.onclick = onKeep; d.append(b);
    return d;
  }
  async function merge(pair, keepSide) {
    const keep = pair[keepSide], gone = pair[keepSide === 'a' ? 'b' : 'a'];
    if (!confirm('Keep "' + keep.name + '" and merge "' + gone.name + '" into it?\n\n' + gone.name + '’s details fill empty fields of ' + keep.name + ', their links and notes move over, and ' + gone.name + ' goes to Notion’s trash (restorable for 30 days).')) return;
    setStatus('Merging…');
    try {
      await api('/people/merge', { method: 'POST', body: JSON.stringify({ keep_id: keep.id, remove_id: gone.id, today: today() }) });
      pairs = pairs.filter((p) => ![p.a.id, p.b.id].includes(gone.id));
      delete state.items[gone.id]; await persist(); stale = true;
      setStatus('Merged ' + gone.name + ' into ' + keep.name + '.');
      sync(); // picks up the merged person as edited in Notion
    } catch (e) { setStatus('Not merged: ' + e.message, true); }
    render();
  }
  function renderDupes() {
    const box = $('dupList'); box.replaceChildren();
    if (!pairs) { loadPairs(); return; }
    const list = pairs.filter((p) => !dismissed.has(pairKey(p)));
    if (!list.length) box.append(el('div', 'muted', 'No duplicates found. People who look alike but have different emails are not suggested.'));
    for (const p of list) {
      const card = el('div', 'pair');
      const tags = el('div'); for (const r of p.reasons) tags.append(el('span', 'tag' + (p.strength === 'high' ? ' due' : ''), r)); card.append(tags);
      card.append(who(p.a, p.keep === 'a', () => merge(p, 'a')), who(p.b, p.keep === 'b', () => merge(p, 'b')));
      const no = el('button', 'chip', 'Different people'); no.type = 'button'; no.style.marginTop = '4px';
      no.onclick = () => { dismissed.add(pairKey(p)); store.set('cc.dupe.no', JSON.stringify([...dismissed])); render(); };
      card.append(no); box.append(card);
    }
  }

  // ---- controls ------------------------------------------------------------------------
  document.querySelectorAll('#recChips button').forEach((b) => { b.onclick = () => { ui.space = b.dataset.s; store.set('cc.p.space', ui.space); render(); }; });
  $('recShow').onchange = () => { ui.filter = $('recShow').value; if (ui.filter === 'dupes') pairs = null; render(); };
  $('recFilter').oninput = () => { render(); };
  $('recSort').onchange = () => { ui.sort = $('recSort').value; store.set('cc.p.sort', ui.sort); render(); };
  $('recTier').onchange = () => { ui.tier = $('recTier').value; render(); };
  $('recEvent').onchange = () => { ui.event = $('recEvent').value; render(); };
  $('recReload').onclick = () => sync(true);
  $('recAfter').onclick = () => { if (window.CCAfter) CCAfter.open(ui.event); };

  // ---- changes waiting to be sent, and notes about them ----------------------------------------------
  function renderOutbox() {
    const n = window.CCOutbox ? CCOutbox.count() : 0;
    $('recOutbox').classList.toggle('hidden', !n);
    $('recOutboxText').textContent = n ? (n === 1 ? '1 change is' : n + ' changes are') + ' waiting to be sent. They go to Notion by themselves when you are online.' : '';
    const fails = window.CCOutbox ? CCOutbox.failures() : [];
    const lastBackup = Number(store.get('cc.backup.at', '0')), snooze = Number(store.get('cc.backup.snooze', '0'));
    const needBackup = all().length >= 20 && Date.now() - lastBackup > 30 * 864e5 && Date.now() > snooze;
    let note = '', kind = '';
    if (fails.length) { note = 'Not saved: ' + fails.map((f) => f.label + ' (' + f.message + ')').join('; ') + '.' + (fails.some((f) => f.kind === 'person' || f.kind === 'log') ? ' The list was read again from Notion.' : ''); kind = 'fail'; }
    else if (needBackup) { note = lastBackup ? 'No backup for over 30 days.' : 'No backup yet.'; note += ' Open ⚙ Settings → Export everything.'; kind = 'backup'; }
    $('recNote').classList.toggle('hidden', !note);
    $('recNoteText').textContent = note; $('recNote').dataset.kind = kind;
  }
  $('recOutboxSend').onclick = async () => { $('recOutboxSend').disabled = true; await CCOutbox.flush(); $('recOutboxSend').disabled = false; };
  $('recNoteOk').onclick = () => { if ($('recNote').dataset.kind === 'fail') CCOutbox.clearFailures(); else store.set('cc.backup.snooze', String(Date.now() + 7 * 864e5)); renderOutbox(); };
  if (window.CCOutbox) {
    CCOutbox.handle('person', {
      done(op, data) { if (data.person) { state.items[data.person.id] = norm(data.person); persist(); render(); if (current && current.id === data.person.id && !editing) openSheet(state.items[data.person.id]); } },
      failed() { stale = true; sync(true); },
    });
    CCOutbox.handle('log', {
      done(op) { noteLogged(op.body); },
      failed(op) { for (const id of op.body.person_ids) history.delete(id); stale = true; sync(true); },
    });
    CCOutbox.onChange(() => { renderOutbox(); });
    renderOutbox(); CCOutbox.flush();
  }

  /** Notion has a new entry that was not logged from a person's page: their history and last contact follow. */
  function noteLogged(body) {
    stale = true;
    let changed = false;
    for (const id of body.person_ids) {
      history.delete(id);
      const q = state.items[id];
      if (q && body.date <= today() && body.date > (q.last_contact || '')) { q.last_contact = body.date; changed = true; }
    }
    if (changed) { persist(); render(); }
    if (current && body.person_ids.includes(current.id) && !editing) loadHistory(current);
    if (window.CCAfter) CCAfter.logged(body);
  }

  /**
   * A logged entry was changed (saved: as it is now) or deleted (saved: null). Notion's search can lag a few seconds
   * behind a change, so the histories already on the phone are corrected here rather than read again at once.
   */
  function entryChanged(id, saved, lastContact, message) {
    const bare = (x) => x.replace(/-/g, '').toLowerCase();
    const about = new Set(saved ? saved.person_ids.map(bare) : []);
    for (const [pid, list] of history) {
      const old = list.find((h) => h.id === id);
      const rest = list.filter((h) => h.id !== id);
      if (saved && about.has(bare(pid))) {
        const item = { id, kind: saved.kind, title: saved.title, type: saved.type || 'Interaction', date: saved.date, summary: saved.summary, url: saved.url };
        history.set(pid, [item, ...rest].sort((a, b) => b.date.localeCompare(a.date)));
      } else if (old) history.set(pid, rest);
    }
    for (const [pid, day] of Object.entries(lastContact || {})) if (state.items[pid]) state.items[pid].last_contact = day;
    stale = true; persist(); render();
    if (window.CCCompanies) CCCompanies.forgetHistory();
    if (window.CCAfter) CCAfter.forget();
    if (current && !$('personSheet').classList.contains('hidden') && state.items[current.id]) { openSheet(state.items[current.id]); $('p-vmsg').textContent = message; }
  }

  window.CCRecent = {
    entryChanged,
    noteLogged,
    people: () => all(),
    get: (id) => state.items[id] || null,
    quickUpdate,
    cityOf,
    openPerson(id) { const p = state.items[id]; if (p) openSheet(p); },
    openLog(id, start) { const p = state.items[id]; if (p) openLog(p, start || {}); },
    show() { render(); if (window.CCOutbox) CCOutbox.flush(); if (!syncing && (stale || Date.now() - loadedAt > 60000)) sync(); },
    invalidate() { stale = true; },
    refreshBadge() { if (cfg().tok && !syncing && (stale || Date.now() - loadedAt > 300000)) sync(); else updateBadge(); },
  };
  kvGet().then((saved) => { if (saved && saved.items) { state = saved; } render(); if (cfg().tok) setTimeout(() => window.CCRecent.refreshBadge(), 600); });
})();
