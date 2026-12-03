// Tick several people (for one entry about a dinner, a group call …). Search everyone, or look through the people of an
// event or the recent ones. Opened from the log screen and from the after-event checklist.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const MAX = 10; // what the service takes in one entry
  const RECENT = '\u0000recent', ALL = '\u0000all';

  let job = null, chosen = [], filter = ALL;
  const people = () => (window.CCRecent ? CCRecent.people() : []);
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const seen = (p) => [p.last_contact || '', String(p.created || '').slice(0, 10)].sort().pop();

  /** "Ann", or the full name when two of those chosen share a first name. */
  function shortNames(list) {
    const first = list.map((p) => p.name.split(/\s+/)[0]);
    return list.map((p, i) => (first.indexOf(first[i]) === first.lastIndexOf(first[i]) ? first[i] : p.name));
  }
  function chips(box, ids, remove) {
    const list = ids.map((id) => CCRecent.get(id)).filter(Boolean), short = shortNames(list);
    box.replaceChildren(...list.map((p, i) => {
      const b = el('button', 'who-chip', short[i] + (remove ? ' ✕' : '')); b.type = 'button';
      if (remove) { b.setAttribute('aria-label', 'Remove ' + p.name); b.onclick = () => remove(p.id); } else b.disabled = true;
      return b;
    }));
  }

  function toggle(id, on) {
    $('pk-msg').textContent = '';
    if (!on) chosen = chosen.filter((x) => x !== id);
    else if (chosen.length >= MAX) $('pk-msg').textContent = 'Up to ' + MAX + ' people in one entry.';
    else if (!chosen.includes(id)) chosen.push(id);
    render();
  }

  function visible() {
    const q = fold($('pk-search').value.trim());
    const all = people();
    if (q) return all.filter((p) => fold([p.name, p.company, p.role, p.events.join(' ')].join(' ')).includes(q)).sort(byName);
    if (filter === RECENT) return [...all].sort((a, b) => seen(b).localeCompare(seen(a)) || byName(a, b)).slice(0, 25);
    if (filter === ALL) return [...all].sort(byName);
    return all.filter((p) => p.events.includes(filter)).sort(byName);
  }

  function render() {
    const options = [...job.events.map((n) => [n, n]), [RECENT, 'Recent'], [ALL, 'Everyone']];
    $('pk-filters').replaceChildren(...options.map(([key, label]) => {
      const b = el('button', 'chip', label); b.type = 'button';
      b.setAttribute('aria-pressed', String(!$('pk-search').value.trim() && filter === key));
      b.onclick = () => { filter = key; $('pk-search').value = ''; render(); };
      return b;
    }));
    chips($('pk-chosen'), chosen, (id) => toggle(id, false));
    const list = visible();
    $('pk-list').replaceChildren(...list.map((p) => {
      const on = chosen.includes(p.id);
      const row = el('label', 'pick' + (on ? ' on' : ''));
      const box = el('input'); box.type = 'checkbox'; box.checked = on; box.onchange = () => toggle(p.id, box.checked);
      const text = el('span'); text.append(el('b', '', p.name));
      const sub = [p.role, p.company].filter(Boolean).join(' · ');
      if (sub) text.append(el('span', 'muted', sub));
      row.append(box, text);
      return row;
    }));
    if (!list.length) $('pk-list').append(el('div', 'muted', 'Nobody matches.'));
    $('pk-done').textContent = job.button(chosen.length);
    $('pk-done').disabled = !chosen.length;
  }

  const close = () => { $('pickSheet').classList.add('hidden'); job = null; };
  $('pk-close').onclick = close;
  $('pk-search').oninput = () => { if (job) render(); };
  $('pk-done').onclick = () => { if (!job || !chosen.length) return; const { done } = job, ids = [...chosen]; close(); done(ids); };

  window.CCPick = {
    MAX,
    shortNames,
    chips,
    /** ids: already ticked. events: event names offered as filters, the first is shown. button(n): the label. done(ids). */
    open({ ids = [], events = [], button, done }) {
      job = { events: events.slice(0, 3), button, done };
      chosen = ids.slice(0, MAX);
      filter = job.events[0] || RECENT;
      $('pk-search').value = ''; $('pk-msg').textContent = '';
      render();
      $('pickSheet').classList.remove('hidden'); $('pickSheet').scrollTop = 0;
    },
  };
})();
