// After-event checklist: everyone you met at one event, who has been followed up since and who has not.
// Opened from People. The people come from the phone's copy; who was contacted since comes from Notion (the service).
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: nothing to remember */ } },
  };
  const read = (k, d) => { try { return JSON.parse(store.get(k, 'null')) ?? d; } catch { return d; } };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const today = () => ymd(new Date());
  const at = (day) => new Date(day + 'T12:00:00');
  const plus = (day, n) => { const d = at(day); d.setDate(d.getDate() + n); return ymd(d); };
  const short = (day) => at(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const REMOTE = ['Call', 'Online call', 'WhatsApp / Message', 'Email', 'LinkedIn', 'Meeting'];
  const WRITTEN = ['WhatsApp / Message', 'LinkedIn', 'Email'];
  const DONE_WORDS = { Email: 'emailed', Call: 'called', 'Online call': 'online call', 'WhatsApp / Message': 'messaged', LinkedIn: 'LinkedIn', 'In person': 'met', Meeting: 'meeting' };

  let name = '', filter = 'todo', busy = false;
  const cache = read('cc.after.cache', {}); // event name -> { at, start, end, status }
  const skipped = new Set(read('cc.after.skip', [])); // "event name|person id"
  const justLogged = []; // logged since the app was opened: shown as done before Notion's answer includes it

  const people = () => (window.CCRecent ? CCRecent.people() : []);
  /** Events that have people, the latest past one first, coming ones after. */
  function events() {
    const m = new Map();
    for (const p of people()) p.events.forEach((n, i) => { const e = m.get(n) || { name: n, date: p.event_dates[i] || '', people: [] }; e.people.push(p); m.set(n, e); });
    const rank = (e) => (!e.date ? 2 : e.date > today() ? 1 : 0);
    return [...m.values()].sort((a, b) => rank(a) - rank(b) || b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  }

  const endOf = (e) => (cache[e.name] && cache[e.name].end) || e.date;
  /** A "Followed up" line the editor's button added to the notes. */
  function markedDone(p, end) {
    const days = [...String(p.notes || '').matchAll(/^(\d{4}-\d{2}-\d{2}): Followed up\b/gm)].map((m) => m[1]).filter((d) => d > end);
    return days.sort().pop() || '';
  }
  /** Logged on this phone but perhaps not yet in Notion's answer (same rule as the service). */
  function localContact(p, end) {
    const waiting = window.CCOutbox ? CCOutbox.all().filter((o) => o.kind === 'log').map((o) => ({ ...o.body, waiting: true })) : [];
    const sentThatDay = (b) => b.date === end && b.direction === 'Outbound' && WRITTEN.includes(b.type);
    const found = [...justLogged, ...waiting].filter((b) => b.person_ids.includes(p.id) && b.type !== 'Event' && b.date <= today() && (sentThatDay(b) || b.date > (REMOTE.includes(b.type) ? end : plus(end, 2))));
    return found.find((b) => b.direction !== 'Inbound') || found[0] || null;
  }
  function stateOf(p, e) {
    const end = endOf(e), s = cache[e.name] && cache[e.name].status[p.id];
    if (s && s.state === 'done') return { state: 'done', date: s.date, word: DONE_WORDS[s.type] || 'contact' };
    if (end) {
      const l = localContact(p, end);
      if (l && l.direction !== 'Inbound') return { state: 'done', date: l.date, word: DONE_WORDS[l.type] || 'contact', waiting: l.waiting };
      const marked = markedDone(p, end);
      if (marked) return { state: 'done', date: marked, word: 'followed up' };
    }
    if (skipped.has(e.name + '|' + p.id)) return { state: 'skipped' };
    if (s) return { state: 'reply', date: s.date };
    return { state: 'open' };
  }

  const overdue = (p) => !!p.next_followup && p.next_followup <= today();
  const isKey = (p) => /^[AB]\b/.test(p.tier) || p.target_priority === 'High';
  const byName = (a, b) => a.p.name.localeCompare(b.p.name, undefined, { sensitivity: 'base' });
  const GROUPS = [
    { title: 'They got in touch, your turn', test: (r) => r.s.state === 'reply', sort: byName },
    { title: 'Follow-up date reached', test: (r) => r.s.state === 'open' && overdue(r.p), sort: (a, b) => a.p.next_followup.localeCompare(b.p.next_followup) || byName(a, b) },
    { title: 'Key contacts', test: (r) => r.s.state === 'open' && !overdue(r.p) && isKey(r.p), sort: (a, b) => (a.p.tier || 'Z').localeCompare(b.p.tier || 'Z') || byName(a, b) },
    { title: 'Everyone else', test: (r) => r.s.state === 'open' && !overdue(r.p) && !isKey(r.p), sort: byName },
    { title: 'Done', test: (r) => r.s.state === 'done', sort: (a, b) => b.s.date.localeCompare(a.s.date) || byName(a, b) },
    { title: 'Skipped', test: (r) => r.s.state === 'skipped', sort: byName },
  ];
  const shows = { todo: (s) => s === 'open' || s === 'reply', done: (s) => s === 'done', skipped: (s) => s === 'skipped', all: () => true };

  /** One thing to jog your memory: the newest line of "What's the latest", else your notes, else how you met. */
  function about(p) {
    const first = String(p.latest || '').split('\n').map((x) => x.trim()).find(Boolean);
    if (first) return first;
    for (const raw of String(p.notes || '').split('\n')) {
      const t = raw.replace(/^\d{4}-\d{2}-\d{2}:\s*/, '').replace(/Added from [^.]*? on \d{4}-\d{2}-\d{2}\.\s*/g, '').replace(/(^|·\s*)Event: [^·]*(·\s*|$)/g, '$1').replace(/^(Merged with|Filled in:|Followed up).*$/, '').replace(/[\s·]+$/, '').trim();
      if (t) return t;
    }
    return /^Met at /.test(p.how || '') ? '' : p.how || '';
  }

  function card(r, e) {
    const { p, s } = r;
    const box = el('div', 'afp');
    const top = el('div', 'ptop');
    const who = el('b', '', p.name); who.setAttribute('role', 'button'); who.tabIndex = 0; who.onclick = () => CCRecent.openPerson(p.id);
    top.append(who);
    if (s.state === 'done') top.append(el('span', 'tag ok', '✓ ' + s.word + ' ' + short(s.date)));
    else if (s.state === 'reply') top.append(el('span', 'tag due', 'wrote ' + short(s.date)));
    else if (s.state === 'open' && overdue(p)) top.append(el('span', 'tag due', 'due ' + short(p.next_followup)));
    else if (p.tier) top.append(el('span', 'tag', p.tier));
    else if (p.target_priority === 'High') top.append(el('span', 'tag', 'High target'));
    box.append(top);
    const sub = [p.role, p.company].filter(Boolean).join(' · ');
    if (sub) box.append(el('div', 'muted', sub));
    if (s.waiting) box.append(el('span', 'tag due', 'Waiting to be sent'));
    const text = about(p);
    box.append(el('div', text ? 'afsaid' : 'afsaid muted', text || 'No notes yet. Add what you remember.'));
    const acts = el('div', 'afacts');
    const link = (label, href) => { const a = el('a', 'btn', label); a.href = href; a.target = '_blank'; a.rel = 'noopener'; acts.append(a); };
    if (p.phone) link('WhatsApp', 'https://wa.me/' + p.phone.replace(/\D/g, ''));
    if (p.email) link('Email', 'mailto:' + p.email);
    if (p.linkedin) link('LinkedIn', p.linkedin);
    if (p.telegram) link('Telegram', p.telegram);
    if (!acts.childNodes.length) acts.append(el('span', 'muted', 'No contact details'));
    const log = el('button', 'log', '＋ Log'); log.type = 'button';
    log.onclick = () => CCRecent.openLog(p.id, { type: p.phone ? 'WhatsApp / Message' : p.email ? 'Email' : p.linkedin ? 'LinkedIn' : 'WhatsApp / Message', direction: 'Outbound', next: overdue(p) ? '14' : 'keep' });
    acts.append(log);
    if (s.state !== 'done') {
      const key = e.name + '|' + p.id, off = s.state === 'skipped';
      const b = el('button', 'skip', off ? 'Put back' : 'Skip'); b.type = 'button';
      b.onclick = () => { if (off) skipped.delete(key); else skipped.add(key); store.set('cc.after.skip', JSON.stringify([...skipped])); render(); };
      acts.append(b);
    }
    box.append(acts);
    return box;
  }

  function render() {
    const list = events();
    if (!list.some((e) => e.name === name)) name = list.length ? list[0].name : '';
    $('af-event').replaceChildren(...list.map((e) => new Option(e.name + (e.date ? ' · ' + short(e.date) : '') + ' (' + e.people.length + ')', e.name)));
    $('af-event').value = name;
    const e = list.find((x) => x.name === name);
    const box = $('af-list'); box.replaceChildren();
    if (!e) { $('af-one').classList.add('hidden'); $('af-sub').textContent = 'No events with people yet.'; $('af-count').textContent = ''; $('af-bar').style.width = '0'; return; }
    const rows = e.people.map((p) => ({ p, s: stateOf(p, e) }));
    const count = (f) => rows.filter((r) => shows[f](r.s.state)).length;
    const done = count('done'), skip = count('skipped'), counted = rows.length - skip;
    const known = !!cache[e.name];
    const end = endOf(e);
    const when = !e.date ? 'No date' : end && end !== e.date ? short(e.date) + ' to ' + short(end) : short(e.date);
    const days = end ? Math.round((at(today()) - at(end)) / 864e5) : -1;
    const ago = days < 0 ? '' : days === 0 ? 'today' : days === 1 ? 'yesterday' : days < 14 ? days + ' days ago' : Math.round(days / 7) + ' weeks ago';
    $('af-sub').textContent = [when, ago, rows.length + (rows.length === 1 ? ' person' : ' people')].filter(Boolean).join(' · ');
    $('af-bar').style.width = (known && counted ? Math.round((done / counted) * 100) : 0) + '%';
    const waiting = toMessage(e).filter((r) => reachable(r.p)).length;
    $('af-one').textContent = '💬 Message them one by one (' + waiting + ')';
    $('af-one').classList.toggle('hidden', !waiting);
    $('af-count').textContent = known ? done + ' of ' + counted + ' followed up' + (skip ? ' · ' + skip + ' skipped' : '') : busy ? 'Checking Notion…' : 'Not checked yet';
    const labels = { todo: 'To follow up', done: 'Done', skipped: 'Skipped', all: 'All' };
    document.querySelectorAll('#af-chips button').forEach((b) => { const f = b.dataset.f; b.textContent = labels[f] + ' ' + count(f); b.setAttribute('aria-pressed', String(f === filter)); b.classList.toggle('hidden', f === 'skipped' && !skip && filter !== 'skipped'); });
    for (const g of GROUPS) {
      const part = rows.filter((r) => shows[filter](r.s.state) && g.test(r)).sort(g.sort);
      if (!part.length) continue;
      box.append(el('div', 'afhead', g.title));
      for (const r of part) box.append(card(r, e));
    }
    if (!box.childNodes.length) box.append(el('div', 'muted', filter === 'todo' ? 'Nobody left to follow up. 🎉' : 'Nobody here.'));
  }

  // ---- message them one by one: send, log, next ----------------------------------
  const sentHere = new Set(); // "event name|person id" logged from here: not offered again, also while the event still runs
  let run = null, turn = 0; // run: { name, ids, at, sent, skipped, unreachable }

  const qrLink = (p) => (String(p.notes || '').match(/WhatsApp: (https:\/\/(?:wa\.me|api\.whatsapp\.com)\/qr\/\S+)/i) || [])[1] || '';
  const reachable = (p) => !!window.CCMessage && CCMessage.channels(p, qrLink(p)).length > 0;
  const stillOpen = (s) => s.state === 'open' || s.state === 'reply';
  /** Those still to follow up, in the order of the checklist. */
  function toMessage(e) {
    const rows = e.people.map((p) => ({ p, s: stateOf(p, e) })).filter((r) => stillOpen(r.s) && !sentHere.has(e.name + '|' + r.p.id));
    return GROUPS.flatMap((g) => rows.filter(g.test).sort(g.sort));
  }

  function startRun() {
    const e = events().find((x) => x.name === name);
    if (!e) return;
    const all = toMessage(e);
    run = { name: e.name, ids: all.filter((r) => reachable(r.p)).map((r) => r.p.id), at: 0, sent: 0, skipped: 0, unreachable: all.filter((r) => !reachable(r.p)).length };
    $('oneSheet').classList.remove('hidden');
    step('');
  }

  function step(note) {
    const mine = ++turn;
    const e = events().find((x) => x.name === run.name);
    let p = null, s = null;
    for (; run.at < run.ids.length; run.at++) { // someone dealt with meanwhile is passed over
      p = e && e.people.find((x) => x.id === run.ids[run.at]);
      s = p && stateOf(p, e);
      if (s && stillOpen(s)) break;
    }
    const total = run.ids.length, finished = run.at >= total;
    $('one-count').textContent = finished ? run.name : run.name + ' · ' + (run.at + 1) + ' of ' + total;
    $('one-bar').style.width = (total ? Math.round((Math.min(run.at, total) / total) * 100) : 100) + '%';
    $('one-msg').textContent = note;
    $('oneSheet').scrollTop = 0;
    const box = $('one-body');
    if (finished) {
      const passed = total - run.sent - run.skipped;
      const lines = [total ? 'That was everyone in this round.' : 'There is nobody to message.', run.sent ? run.sent + ' logged as sent.' : '', run.skipped ? run.skipped + ' put under Skipped.' : '', passed > 0 ? passed + ' not logged: they stay on the checklist until a follow-up is recorded.' : '',
        run.unreachable ? run.unreachable + (run.unreachable === 1 ? ' person has' : ' people have') + ' no phone, Telegram, LinkedIn or email, and ' + (run.unreachable === 1 ? 'was' : 'were') + ' left out.' : ''];
      const card = el('div', 'afp');
      for (const line of lines.filter(Boolean)) card.append(el('div', '', line));
      const back = el('button', 'btn main', 'Back to the checklist'); back.type = 'button'; back.onclick = endRun;
      box.replaceChildren(card, back);
      return;
    }
    const key = run.name + '|' + p.id;
    const card = el('div', 'afp');
    const top = el('div', 'ptop');
    top.append(el('b', '', p.name));
    if (s.state === 'reply') top.append(el('span', 'tag due', 'wrote ' + short(s.date)));
    else if (overdue(p)) top.append(el('span', 'tag due', 'due ' + short(p.next_followup)));
    else if (p.tier) top.append(el('span', 'tag', p.tier));
    card.append(top);
    const sub = [p.role, p.company].filter(Boolean).join(' · ');
    if (sub) card.append(el('div', 'muted', sub));
    const text = about(p);
    card.append(el('div', text ? 'afsaid' : 'afsaid muted', text || 'No notes yet. Add what you remember.'));
    if (s.state === 'reply') card.append(el('div', 'warn', 'They have already written to you: change the message so it answers them.'));
    card.append(CCMessage.panel({
      details: p, event: run.name, whatsappLink: qrLink(p), personId: p.id,
      logged: () => {
        sentHere.add(key); run.sent++;
        // a moment to see the tick, unless you have moved on already
        setTimeout(() => { if (turn === mine && !$('oneSheet').classList.contains('hidden')) { run.at++; step('Logged for ' + p.name + '.'); } }, 900);
      },
    }));
    const row = el('div', 'row');
    const skip = el('button', '', 'Skip: no follow-up'); skip.type = 'button';
    skip.onclick = () => { skipped.add(key); store.set('cc.after.skip', JSON.stringify([...skipped])); run.skipped++; run.at++; step(p.name + ' is under Skipped.'); };
    const next = el('button', '', 'Next →'); next.type = 'button';
    next.onclick = () => { run.at++; step(''); };
    row.append(skip, next);
    box.replaceChildren(card, row);
  }

  function endRun() { turn++; $('oneSheet').classList.add('hidden'); render(); }
  $('one-close').onclick = endRun;
  $('af-one').onclick = startRun;

  const message = (text) => { $('af-msg').textContent = text || ''; };
  async function check() {
    const e = events().find((x) => x.name === name);
    if (!e) return;
    const asked = e.name;
    busy = true; render();
    try {
      const res = await fetch(location.origin + '/events/followups', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + store.get('cc.tok') },
        body: JSON.stringify({ name: e.name, date: e.date, ids: e.people.slice(0, 200).map((p) => p.id), today: today() }), signal: AbortSignal.timeout(30000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'error ' + res.status);
      cache[asked] = { at: Date.now(), start: data.start, end: data.end, status: data.status };
      store.set('cc.after.cache', JSON.stringify(cache));
      if (name === asked) message(!data.end ? 'This event has no date in Notion, so follow-ups cannot be worked out.' : data.start > today() ? 'This event has not happened yet.' : '');
    } catch (err) {
      const old = cache[asked];
      if (name === asked) message('Could not check Notion (' + err.message + ').' + (old ? ' Showing the check of ' + new Date(old.at).toLocaleString() + '.' : ''));
    }
    busy = false; render();
  }

  const isOpen = () => !$('afterSheet').classList.contains('hidden');
  $('af-close').onclick = () => $('afterSheet').classList.add('hidden');
  $('af-event').onchange = () => { name = $('af-event').value; store.set('cc.after.event', name); message(''); check(); };
  document.querySelectorAll('#af-chips button').forEach((b) => { b.onclick = () => { filter = b.dataset.f; render(); }; });
  $('af-select').onclick = () => {
    if (!name) return;
    CCPick.open({
      events: [name],
      button: (n) => (n > 1 ? '＋ Log one entry for ' + n + ' people' : n ? '＋ Log an entry for 1 person' : 'Tick who was there'),
      done: (ids) => CCRecent.openLog(ids[0], { ids, type: 'In person', direction: '', next: 'keep' }),
    });
  };

  window.CCAfter = {
    open(preferred) {
      const list = events();
      const stored = store.get('cc.after.event');
      name = [preferred, stored].find((n) => n && list.some((e) => e.name === n)) || (list[0] && list[0].name) || '';
      filter = 'todo'; message('');
      $('afterSheet').classList.remove('hidden'); $('afterSheet').scrollTop = 0;
      check();
    },
    refreshView() { if (isOpen()) render(); },
    /** A logged entry was changed or deleted: what was noted here may no longer be true, so ask Notion again. */
    forget() { justLogged.length = 0; if (isOpen()) check(); },
    /** Something was logged. `sent` is the entry if Notion has it; null if it waits for signal (those are read from the outbox). */
    logged(sent, text) {
      if (sent) justLogged.push(sent);
      if (isOpen()) { message(text); render(); }
    },
  };
})();
