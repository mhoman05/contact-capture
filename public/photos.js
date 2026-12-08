// Contact photos. A person's photo is the icon of their Notion page; the worker serves it (/people/photo), sets it from
// the camera (/people/photo/set) and copies an older photo from the page body into the icon (/people/photo/promote).
(() => {
  const store = window.localStorage;
  const cfg = () => ({ url: location.origin, tok: (() => { try { return store.getItem('cc.tok') || ''; } catch { return ''; } })() });
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const cache = new Map(); // person id -> Promise<{ url, source } | null>
  const initials = (name) => String(name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('') || '?';
  const headers = () => ({ Authorization: 'Bearer ' + cfg().tok });

  /** The photo of one person as an object URL, or null. `source` says whether it came from the icon or the page body. */
  function load(id, force) {
    if (!cfg().tok) return Promise.resolve(null);
    if (force) cache.delete(id);
    if (!cache.has(id)) {
      cache.set(id, fetch(cfg().url + '/people/photo?id=' + encodeURIComponent(id), { headers: headers() })
        .then(async (res) => {
          if (!res.ok) { if (res.status !== 404) cache.delete(id); return null; }
          return { url: URL.createObjectURL(await res.blob()), source: res.headers.get('X-Photo-Source') || 'icon' };
        })
        .catch(() => { cache.delete(id); return null; }));
    }
    return cache.get(id);
  }

  /** A round picture, or the initials until (or unless) there is a photo. */
  function avatar(p, size, opts) {
    const box = el('span', 'avatar', initials(p.name));
    box.style.cssText = 'flex:none;width:' + size + 'px;height:' + size + 'px;border-radius:50%;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;background:var(--line,#8883);color:var(--mute,#888);font-size:' + Math.round(size * 0.4) + 'px;font-weight:600';
    const show = (r) => { if (!r) return; const img = el('img'); img.alt = ''; img.src = r.url; img.style.cssText = 'width:100%;height:100%;object-fit:cover'; box.replaceChildren(img); };
    if (p.has_photo || (opts && opts.always)) {
      const run = () => load(p.id).then(show);
      if ('IntersectionObserver' in window && !(opts && opts.now)) {
        const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); run(); } });
        io.observe(box);
      } else run();
    }
    return box;
  }

  /** A square picture of about 400 px, as a JPEG data URL. */
  async function shrink(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const side = Math.min(bmp.width, bmp.height), S = 400;
    const c = document.createElement('canvas'); c.width = c.height = S;
    c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, S, S);
    return c.toDataURL('image/jpeg', 0.82);
  }

  async function post(path, body) {
    const res = await fetch(cfg().url + path, { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong (' + res.status + ').'); e.status = res.status; throw e; }
    return data;
  }

  /** "📷 Take photo" and "🖼 From gallery" buttons: the picture is saved as the person's Notion icon (never over an existing photo). */
  function addButton(p, done, cls) {
    const wrap = el('span'); wrap.style.cssText = 'display:inline-flex;flex-direction:column;gap:4px';
    const row = el('span'); row.style.cssText = 'display:inline-flex;gap:8px;flex-wrap:wrap';
    const msg = el('span', 'muted'); msg.style.fontSize = '13px';
    const buttons = [];
    const make = (label, camera) => {
      const b = el('button', cls || 'chip', label); b.type = 'button';
      const input = el('input'); input.type = 'file'; input.accept = 'image/*'; input.hidden = true;
      if (camera) input.setAttribute('capture', 'environment');
      b.onclick = () => input.click();
      input.onchange = async () => {
        const f = input.files && input.files[0]; input.value = '';
        if (!f) return;
        buttons.forEach((x) => { x.disabled = true; }); b.textContent = 'Saving photo…'; msg.textContent = '';
        try {
          await post('/people/photo/set', { id: p.id, image: await shrink(f) });
          cache.delete(p.id); p.has_photo = true;
          b.textContent = 'Photo saved ✓';
          if (done) done(await load(p.id, true));
        } catch (e) {
          buttons.forEach((x) => { x.disabled = false; }); b.textContent = label; msg.textContent = 'Not saved: ' + e.message;
        }
      };
      buttons.push(b); row.append(b, input);
    };
    make('📷 Take photo', true);
    make('🖼 From gallery', false);
    wrap.append(row, msg);
    return wrap;
  }

  /** Opening a person whose photo sits in the page body (not the icon): show it and copy it into the icon once. */
  async function ensureIcon(p) {
    if (p.has_photo) return load(p.id);
    const r = await load(p.id);
    if (r && r.source === 'block') {
      try { await post('/people/photo/promote', { id: p.id }); p.has_photo = true; } catch { /* shown anyway; tried again next time */ }
    }
    return r;
  }

  window.CCPhotos = { avatar, addButton, load, ensureIcon, initials };
})();
