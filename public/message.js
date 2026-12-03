// A ready-made message for someone you just added: filled in with their first name and the event, opened in the channel you
// have for them, and logged with one tap. The app sends nothing itself: you press send in Telegram, WhatsApp, LinkedIn or
// email. Your standard texts stay on this phone (and in its shared backup).
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TPL = 'cc.msg.tpl', LANG = 'cc.msg.lang', MAX = 1900;
  const LANGS = [['en', 'English'], ['es', 'Spanish'], ['de', 'German']];
  const STANDARD = {
    en: "Hi {name}, great meeting you[ at {event}]. Let's stay in touch.",
    es: 'Hola {name}, un placer conocerte[ en {event}]. Seguimos en contacto.',
    de: 'Hallo {name}, es war schön, dich[ bei {event}] kennenzulernen. Lass uns in Kontakt bleiben.',
  };
  const SUBJECT = { en: 'Great meeting you', es: 'Un placer conocerte', de: 'Schön, dich kennenzulernen' };

  const read = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage full or off */ } };
  const own = () => { try { const v = JSON.parse(read(TPL) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
  const template = (lang) => String(own()[lang] || '').trim() || STANDARD[lang];
  const language = () => (STANDARD[read(LANG)] ? read(LANG) : 'en');
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const day = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  function firstName(full) {
    let s = String(full || '').trim();
    if (s.includes(',')) s = s.split(',')[1].trim() || s; // "Adams, Ann"
    const parts = s.split(/\s+/).filter(Boolean);
    while (parts.length > 1 && /^(dr|prof|mr|mrs|ms|mag|ing|dipl\.-?\p{L}*)\.?$/iu.test(parts[0])) parts.shift();
    const first = parts[0] || '';
    if (first !== first.toLowerCase() && !(first.length > 2 && first === first.toUpperCase())) return first;
    return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  }

  /** {name}, {event} and {company} are filled in; a part in [square brackets] is left out when what it needs is not known. */
  function fill(text, values) {
    const v = { name: firstName(values.name), event: String(values.event || '').trim(), company: String(values.company || '').trim() };
    const word = /\{(name|event|company)\}/g;
    return String(text)
      .replace(/\[([^[\]]*)\]/g, (all, inner) => { const needs = [...inner.matchAll(word)].map((m) => m[1]); return !needs.length ? all : needs.every((k) => v[k]) ? inner : ''; })
      .replace(word, (_, k) => v[k])
      .replace(/[ \t]+([,.!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
  }

  const telegramUser = (value) => {
    const v = String(value || '').trim();
    const m = v.match(/(?:(?:t|telegram)\.me\/|[?&]domain=)([a-z][a-z0-9_]{3,31})(?=[/?#&]|$)/i) || v.match(/^@?([a-z][a-z0-9_]{3,31})$/i);
    return m ? m[1] : '';
  };
  const linkedinAddress = (value) => {
    const v = String(value || '').trim();
    if (!/(^|\/\/|\.)(linkedin\.com|lnkd\.in)\//i.test(v)) return '';
    return /^https?:\/\//i.test(v) ? v : 'https://' + v.replace(/^\/+/, '');
  };

  /** The ways this person can be reached, best first. `link`: where a message goes; `copy`: it has to be pasted there. */
  function channels(details, whatsappLink) {
    const d = details || {}, out = [], enc = encodeURIComponent;
    const user = telegramUser(d.telegram);
    if (user) out.push({ key: 'telegram', name: 'Telegram', type: 'WhatsApp / Message', link: (t) => 'https://t.me/' + user + '?text=' + enc(t) });
    const raw = String(d.phone || '').replace(/[^\d+]/g, ''), digits = raw.replace(/\D/g, '');
    const international = /^(\+|00)/.test(raw), number = raw.startsWith('00') ? digits.slice(2) : digits;
    if (number.length >= 6) out.push({ key: 'whatsapp', name: 'WhatsApp', type: 'WhatsApp / Message', link: (t) => 'https://wa.me/' + number + '?text=' + enc(t), warn: international ? '' : 'The phone number has no country code, so WhatsApp may not find it.' });
    else if (/^https:\/\/(wa\.me|api\.whatsapp\.com)\/qr\//i.test(whatsappLink || '')) out.push({ key: 'whatsapp', name: 'WhatsApp', type: 'WhatsApp / Message', copy: true, link: () => whatsappLink });
    const profile = linkedinAddress(d.linkedin);
    if (profile) out.push({ key: 'linkedin', name: 'LinkedIn', type: 'LinkedIn', copy: true, link: () => profile });
    if (/^[^\s@]+@[^\s@]+$/.test(d.email || '')) out.push({ key: 'email', name: 'Email', type: 'Email', link: (t, lang) => 'mailto:' + d.email + '?subject=' + enc(SUBJECT[lang]) + '&body=' + enc(t) });
    return out;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  }

  /** Writes the entry; without signal it waits on the phone like any other. Returns what to tell. */
  async function log(body, label) {
    let res = null, data = {};
    try {
      res = await fetch(location.origin + '/interactions/create', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + read('cc.tok') }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      data = await res.json().catch(() => ({}));
    } catch { /* no connection */ }
    if (res && res.ok) { if (window.CCRecent) { CCRecent.noteLogged(body); CCRecent.invalidate(); } return 'Logged in Notion.'; }
    if (res && res.status !== 429 && res.status < 500) throw new Error(data.error || 'error ' + res.status);
    if (!window.CCOutbox) throw new Error('no connection');
    CCOutbox.add({ kind: 'log', path: '/interactions/create', body, label, personId: body.person_ids[0], personIds: body.person_ids });
    return 'No signal: saved on this phone. It goes to Notion by itself.';
  }

  /** o: { details: {name, company, phone, email, linkedin, telegram}, event, whatsappLink, personId, logged() } */
  function panel(o) {
    const d = o.details || {}, list = channels(d, o.whatsappLink);
    let lang = language(), used = null;
    const box = el('div', 'msgbox');
    const head = el('b', '', 'Message to ' + (firstName(d.name) || 'this person'));
    const langs = el('div', 'chips');
    const text = el('textarea'); text.setAttribute('aria-label', 'The message');
    const aims = []; // the links carry the message as it is now, also when long-pressed
    text.addEventListener('input', () => aims.forEach((aim) => aim()));
    const redraw = () => { text.value = fill(template(lang), { name: d.name, event: o.event, company: d.company }); aims.forEach((aim) => aim()); for (const b of langs.children) { const on = b.dataset.lang === lang; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } };
    for (const [key, name] of LANGS) { const b = el('button', 'chip', name); b.type = 'button'; b.dataset.lang = key; b.onclick = () => { lang = key; write(LANG, key); redraw(); }; langs.append(b); }
    const actions = el('div', 'row'); actions.style.marginTop = '8px';
    const status = el('p', 'muted'); status.setAttribute('role', 'status'); status.style.margin = '8px 0 0';
    const after = el('div');

    // After a channel (or Copy) was used: offer to write it down.
    const offer = (channel, sent) => {
      after.replaceChildren();
      if (channel && channel.key === 'email') { after.append(el('div', 'muted', 'Nothing to log here: the daily email check picks up emails sent from your Gmail.')); return; }
      if (!o.personId) { after.append(el('div', 'muted', 'You can log it on their page once they have reached Notion.')); return; }
      const type = channel ? channel.type : 'WhatsApp / Message';
      const b = el('button', 'chip', '✓ Sent it: log it'); b.type = 'button';
      const note = el('span', 'muted'); note.setAttribute('role', 'status'); note.style.marginLeft = '8px';
      b.onclick = async () => {
        b.disabled = true; note.textContent = 'Saving…';
        const summary = ((channel ? 'Sent via ' + channel.name : 'Sent') + ': ' + sent).slice(0, MAX);
        try {
          note.textContent = await log({ type, person_ids: [o.personId], date: day(), today: day(), title: '', summary, direction: 'Outbound', needs_followup: false }, type + ' with ' + (d.name || 'a new contact'));
          b.textContent = 'Logged ✓';
        } catch (e) { b.disabled = false; note.textContent = 'Not logged: ' + e.message; return; }
        if (o.logged) o.logged();
      };
      after.append(b, note);
    };

    list.forEach((c, i) => {
      const a = el('a', 'btn' + (i === 0 ? ' main' : ''), (c.copy ? 'Copy and open ' : 'Open ') + c.name);
      a.target = '_blank'; a.rel = 'noopener';
      const aim = () => { a.href = c.link(text.value.trim(), lang); };
      aims.push(aim);
      a.addEventListener('click', (ev) => {
        const sent = text.value.trim();
        if (!sent) { ev.preventDefault(); status.textContent = 'The message is empty.'; return; }
        aim();
        status.textContent = c.warn || (c.copy ? '' : 'Press send in ' + c.name + '.');
        if (c.copy) copyText(sent).then((ok) => { status.textContent = ok ? 'Copied. Paste it in ' + c.name + ' and press send.' : 'Could not copy by itself: copy the message above, then paste it in ' + c.name + '.'; });
        offer(c, sent);
      });
      actions.append(a);
    });
    const copy = el('button', '', '📋 Copy'); copy.type = 'button';
    copy.onclick = async () => {
      const sent = text.value.trim(); if (!sent) { status.textContent = 'The message is empty.'; return; }
      if (await copyText(sent)) { status.textContent = 'Copied. Paste it wherever you like.'; offer(null, sent); }
      else { text.select(); status.textContent = 'Could not copy by itself: the message is selected, use the phone\'s Copy.'; }
    };
    actions.append(copy);
    if (!list.length) status.textContent = 'No phone, Telegram, LinkedIn or email saved for them: copy the message instead.';
    redraw();
    box.append(head, langs, text, actions, status, after);
    return box;
  }

  // ---- your standard texts, in Settings -----------------------------------------
  function settings() {
    if (!$('msg-en')) return;
    const show = () => { for (const [key] of LANGS) $('msg-' + key).value = template(key); };
    for (const [key] of LANGS) {
      $('msg-' + key).addEventListener('input', () => {
        const all = own(), v = $('msg-' + key).value.trim();
        if (v && v !== STANDARD[key]) all[key] = v; else delete all[key];
        write(TPL, Object.keys(all).length ? JSON.stringify(all) : '');
        $('msg-note').textContent = 'Saved.';
      });
    }
    $('msg-reset').onclick = () => { if (!confirm('Replace your three messages with the standard ones?')) return; write(TPL, ''); show(); $('msg-note').textContent = 'Back to the standard messages.'; };
    show();
  }
  settings();

  window.CCMessage = { panel, fill, firstName, channels };
})();
