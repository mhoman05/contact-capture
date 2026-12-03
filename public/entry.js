// Fix or delete a logged entry, opened with "✎ Edit" in a person's meetings and interactions. The entry is read from
// Notion first, and only what you change is written back. Needs a connection.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const token = () => { try { return localStorage.getItem('cc.tok') || ''; } catch { return ''; } };
  const TYPES = ['In person', 'Call', 'Online call', 'WhatsApp / Message', 'Email', 'LinkedIn', 'Event'];
  const DIRECTION_TYPES = ['Call', 'Online call', 'WhatsApp / Message', 'Email', 'LinkedIn'];
  const MAX = 1900; // what one Notion text field takes
  const TAIL = /\s*Auto-logged from Gmail:.*$/s; // the link to the email thread: kept as it is
  const bare = (id) => id.replace(/-/g, '').toLowerCase();

  let entry = null; // as read from Notion
  let who = []; // ids of the people it will be about
  let session = 0; // goes up when the screen is opened or closed, so late answers are ignored
  let busy = false;

  const mic = window.CCMic ? CCMic.attach({ box: $('e-summary'), button: $('e-mic'), lang: $('e-miclang'), side: $('e-micside'), status: $('e-micmsg'), changed: () => count() }) : { stop() {} };
  if (!window.CCMic) $('e-micside').classList.add('hidden');

  async function api(path, body) {
    let res;
    try {
      res = await fetch(location.origin + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    } catch { throw new Error('no connection. Changing and deleting need signal.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'error ' + res.status);
    return data;
  }

  const say = (text, bad) => { $('e-msg').textContent = text || ''; $('e-msg').classList.toggle('bad', !!bad); };
  const working = (on) => { busy = on; $('e-save').disabled = on; $('e-delete').disabled = on; };
  const body = () => entry.summary.replace(TAIL, '').trim();
  const tail = () => (entry.summary.match(TAIL) || [''])[0].trim();
  const text = () => [$('e-summary').value.trim(), tail()].filter(Boolean).join('\n');
  function count() {
    if (!entry) return;
    const n = text().length;
    $('e-count').classList.toggle('hidden', n < MAX - 400);
    $('e-count').classList.toggle('late', n > MAX);
    $('e-count').textContent = n > MAX ? 'Too long by ' + (n - MAX) + ' characters to be saved from here.' : n + ' of ' + MAX + ' characters';
  }
  $('e-summary').addEventListener('input', count);

  const known = () => who.filter((id) => CCRecent.get(id));
  const unknown = () => who.filter((id) => !CCRecent.get(id)); // linked in Notion, not in the phone's copy: left alone
  function showPeople() {
    const list = known(), locked = entry.people_locked;
    CCPick.chips($('e-people'), list, !locked && who.length > 1 ? (id) => { who = who.filter((x) => x !== id); showPeople(); } : null);
    $('e-add').classList.toggle('hidden', locked);
    const others = unknown().length;
    $('e-more').textContent = locked ? 'Too many people to change here. Use “Open in Notion”.' : others ? '+ ' + others + ' more linked in Notion who are not in the list on this phone.' : '';
  }
  $('e-add').onclick = () => {
    mic.stop();
    const events = known().flatMap((id) => CCRecent.get(id).events);
    CCPick.open({ ids: known(), events: [...new Set(events)], button: (n) => (n ? 'Done (' + n + (n === 1 ? ' person)' : ' people)') : 'Tick who was there'), done: (ids) => { who = [...ids, ...unknown()]; showPeople(); } });
  };

  function typeChanged() { $('e-dirwrap').classList.toggle('hidden', entry.kind === 'meeting' || !DIRECTION_TYPES.includes($('e-type').value)); }
  $('e-type').onchange = typeChanged;

  function fill() {
    const meeting = entry.kind === 'meeting';
    const types = meeting ? ['Meeting'] : TYPES.includes(entry.type) ? TYPES : [entry.type, ...TYPES];
    $('e-type').replaceChildren(...types.map((t) => new Option(meeting ? 'Meeting (calendar log)' : t || '—', t)));
    $('e-type').value = entry.type; $('e-type').disabled = meeting;
    who = [...entry.person_ids];
    $('e-date').value = entry.date; $('e-dir').value = entry.direction; $('e-name').value = entry.title; $('e-summary').value = body(); $('e-fu').checked = entry.needs_followup;
    $('e-fuwrap').classList.toggle('hidden', meeting);
    $('e-tail').classList.toggle('hidden', !tail());
    $('e-date').disabled = !!tail(); // a logged email: the daily email check keeps its date
    $('e-notion').href = entry.url;
    showPeople(); typeChanged(); count();
  }

  /** What differs from the entry as it was read. */
  function changes() {
    const c = {};
    const type = $('e-type').value, title = $('e-name').value.trim();
    if (entry.kind !== 'meeting') {
      if (type !== entry.type) c.type = type;
      const direction = DIRECTION_TYPES.includes(type) ? $('e-dir').value : c.type ? '' : entry.direction;
      if (direction !== entry.direction) c.direction = direction;
      if ($('e-fu').checked !== entry.needs_followup) c.needs_followup = $('e-fu').checked;
    }
    if ($('e-date').value && $('e-date').value !== entry.date) c.date = $('e-date').value;
    if (title !== entry.title.trim()) c.title = title; // empty: made again from the type and the names
    if ($('e-summary').value.trim() !== body()) c.summary = text();
    const before = new Set(entry.person_ids.map(bare)), after = new Set(who.map(bare));
    const add = who.filter((id) => !before.has(bare(id))), remove = entry.person_ids.filter((id) => !after.has(bare(id)));
    if (add.length) c.add_people = add;
    if (remove.length) c.remove_people = remove;
    return c;
  }

  const close = () => { session++; mic.stop(); entry = null; working(false); $('entrySheet').classList.add('hidden'); };
  $('e-close').onclick = close;

  $('e-save').onclick = async () => {
    if (!entry || busy) return;
    mic.stop(); count();
    const c = changes(), mine = session, id = entry.id;
    if (!Object.keys(c).length) { say('Nothing has been changed.'); return; }
    if (c.summary !== undefined && c.summary.length > MAX) { say('Not saved: the text is too long.', true); return; }
    working(true); say('Saving to Notion…');
    try {
      const { entry: saved, last_contact: lastContact } = await api('/interactions/update', { id, ...c });
      const message = 'Saved: ' + saved.title + '.';
      const here = session === mine;
      if (here) close();
      CCRecent.entryChanged(id, saved, lastContact, message);
    } catch (e) { if (session === mine) { working(false); say('Not saved: ' + e.message, true); } }
  };

  $('e-delete').onclick = async () => {
    if (!entry || busy) return;
    mic.stop();
    const n = entry.person_ids.length, mine = session, id = entry.id;
    const question = 'Delete “' + entry.title + '”?' + (n > 1 ? ' It is removed for all ' + n + ' people.' : '') + (entry.has_notes ? ' Its Notion page has notes written on it; they go too.' : '')
      + ' It goes to Notion’s trash, restorable there for 30 days. Anything already written in “What’s the latest” stays.'
      + (tail() ? ' This email thread will not be logged again, new replies included: a small “Ignored email” row without people stays in Interactions for that.' : '');
    if (!confirm(question)) return;
    working(true); say('Deleting…');
    try {
      const { removed, last_contact: lastContact } = await api('/interactions/delete', { id });
      const here = session === mine;
      if (here) close();
      CCRecent.entryChanged(id, null, lastContact, 'Deleted: ' + removed.title + '.');
    } catch (e) { if (session === mine) { working(false); say('Not deleted: ' + e.message, true); } }
  };

  window.CCEntry = {
    async open(id) {
      close();
      const mine = session;
      $('e-form').classList.add('hidden'); $('e-notion').removeAttribute('href'); $('e-micmsg').textContent = '';
      say('Reading the entry from Notion…');
      $('entrySheet').classList.remove('hidden'); $('entrySheet').scrollTop = 0;
      try {
        const data = await api('/interactions/entry?id=' + encodeURIComponent(id));
        if (session !== mine) return;
        entry = data.entry; fill(); say('');
        $('e-form').classList.remove('hidden');
      } catch (e) { if (session === mine) say('Could not open it: ' + e.message, true); }
    },
  };
})();
