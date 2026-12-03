// Dictation for a text box: a microphone button that writes down what you say, next to typing as usual. It uses the
// browser's own speech recognition (in Chrome the sound goes to Google to be turned into text): no API key, no cost.
(() => {
  'use strict';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LANG_KEY = 'cc.mic.lang';
  const store = {
    get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: nothing to remember */ } },
  };

  // Chrome on Android sometimes repeats the whole sentence so far in each new piece; a piece that starts with what we
  // already have replaces it instead of being added again.
  function merge(parts) {
    let out = '';
    for (const raw of parts) {
      const t = String(raw).trim();
      if (!t) continue;
      if (out && t.toLowerCase().startsWith(out.toLowerCase())) out = t;
      else out = out ? out + ' ' + t : t;
    }
    return out;
  }
  const glue = (before, said) => {
    if (!said) return before;
    const b = before.replace(/[ \t]+$/, '');
    if (!b || /[.!?\n]$/.test(b)) said = said.charAt(0).toUpperCase() + said.slice(1);
    return b ? b + (b.endsWith('\n') ? '' : ' ') + said : said;
  };

  const MESSAGES = {
    'not-allowed': 'The microphone is blocked. Allow it for this app in Chrome (site settings), or type.',
    'service-not-allowed': 'This phone does not allow dictation here. Use the microphone on your keyboard, or type.',
    'audio-capture': 'No microphone was found. Type instead.',
    network: 'Dictation needs a connection. Use the microphone on your keyboard, or type.',
    'language-not-supported': 'This language is not available for dictation. Pick another, or type.',
  };

  /** Wires a microphone button (and a language menu) to a text box. Returns { stop() } to end listening at once. */
  function attach({ box, button, lang, side, status, changed }) {
    if (!SR) { side.classList.add('hidden'); return { stop() {} }; }
    let rec = null, wanted = false, silent = 0;
    const saved = store.get(LANG_KEY) || ({ es: 'es-ES', de: 'de-DE' })[String(navigator.language).slice(0, 2)] || 'en-GB';
    lang.value = saved;

    const show = (on) => {
      button.classList.toggle('on', on);
      button.textContent = on ? '⏹' : '🎤';
      button.setAttribute('aria-label', on ? 'Stop dictating' : 'Dictate');
      button.setAttribute('aria-pressed', String(on));
    };
    /** Ends listening now and ignores anything still on its way; what is in the box stays. */
    function stop(message = '') {
      wanted = false;
      const r = rec; rec = null;
      if (r) { r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch { /* already ended */ } }
      show(false);
      status.textContent = message;
    }
    function session() {
      const r = new SR(), before = box.value;
      let heard = false;
      r.lang = lang.value; r.continuous = true; r.interimResults = true;
      r.onresult = (e) => {
        const said = merge(Array.from(e.results, (x) => x[0].transcript));
        if (!said) return;
        heard = true; box.value = glue(before, said); box.scrollTop = box.scrollHeight; changed();
      };
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return; // onend decides what happens next
        stop(MESSAGES[e.error] || 'Dictation stopped (' + e.error + '). Tap the microphone to try again, or type.');
      };
      // The browser ends a session after a pause; carry on until you tap stop, but not for ever in silence.
      r.onend = () => {
        rec = null;
        silent = heard ? 0 : silent + 1;
        if (wanted && silent < 2) session();
        else stop(silent >= 2 ? 'Stopped after a long pause. Tap the microphone to carry on.' : '');
      };
      rec = r;
      try { r.start(); } catch { stop('Dictation could not start. Try again, or type.'); }
    }
    button.onclick = () => {
      if (wanted) { stop(); return; }
      if (navigator.onLine === false) { status.textContent = MESSAGES.network; return; }
      wanted = true; silent = 0; box.blur(); show(true);
      status.textContent = 'Listening… tap ⏹ to stop.';
      session();
    };
    lang.onchange = () => { store.set(LANG_KEY, lang.value); if (wanted) { stop(); button.onclick(); } };
    box.addEventListener('input', () => { if (wanted) stop('Dictation stopped because you typed.'); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible' && wanted) stop(); });
    show(false);
    return { stop: () => stop() };
  }

  window.CCMic = { attach, merge, glue, supported: !!SR };
})();
