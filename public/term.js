// Terminal view: xterm.js on an `hc attach` WebSocket, with a customizable key bar,
// a draggable D-pad, and touch gestures (scroll, pinch zoom, flick for arrows).
import { Terminal } from '/vendor/xterm.mjs';
import { FitAddon } from '/vendor/addon-fit.mjs';

const $ = (sel, root = document) => root.querySelector(sel);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------- key catalog ----------
// seq: bytes to send; fn(term) for cursor keys that depend on the app's cursor mode.
const cur = (c) => (term) => (term.modes.applicationCursorKeysMode ? `\x1bO${c}` : `\x1b[${c}`);
export const KEYS = {
  esc: { label: 'Esc', seq: '\x1b' },
  tab: { label: 'Tab', seq: '\t' },
  stab: { label: '⇤Tab', seq: '\x1b[Z' },
  ctrl: { label: 'Ctrl', mod: 'ctrl' },
  alt: { label: 'Alt', mod: 'alt' },
  up: { label: '↑', fn: cur('A'), repeat: true },
  down: { label: '↓', fn: cur('B'), repeat: true },
  left: { label: '←', fn: cur('D'), repeat: true },
  right: { label: '→', fn: cur('C'), repeat: true },
  enter: { label: '⏎', seq: '\r' },
  cc: { label: '^C', seq: '\x03' },
  cd: { label: '^D', seq: '\x04' },
  cr: { label: '^R', seq: '\x12' },
  cl: { label: '^L', seq: '\x0c' },
  home: { label: 'Home', seq: '\x1b[H' },
  end: { label: 'End', seq: '\x1b[F' },
  pgup: { label: 'PgUp', seq: '\x1b[5~', repeat: true },
  pgdn: { label: 'PgDn', seq: '\x1b[6~', repeat: true },
  slash: { label: '/', seq: '/' },
  pipe: { label: '|', seq: '|' },
  tilde: { label: '~', seq: '~' },
  dash: { label: '-', seq: '-' },
  bang: { label: '!', seq: '!' },
  paste: { label: 'Paste', action: 'paste' },
  dpad: { label: '✥', action: 'dpad' },
  kbd: { label: '⌨', action: 'kbd' },
  cmd: { label: '/cmd', action: 'cmds' },
};
const DEFAULT_BAR = ['cmd', 'esc', 'ctrl', 'tab', 'stab', 'up', 'down', 'left', 'right', 'cc', 'slash', 'dpad', 'kbd'];

export function createTerm({ toast }) {
  const view = $('#term');
  const host = $('#xterm');
  const bar = $('#keybar');
  const status = $('#term-status');
  const dpad = $('#dpad');

  let address = null;
  // A terminal on another machine (peerlink 0.9.148): { label, url(mode, cols, rows) -> Promise<ws url> }.
  let remote = null;
  let fatal = false;   // refused for good (setting off, gone): don't keep reconnecting
  let ws = null;
  let wantOpen = false;
  let retry = 0;
  let mods = { ctrl: false, alt: false };

  const term = new Terminal({
    fontFamily: 'ui-monospace, "Cascadia Mono", "Roboto Mono", Menlo, Consolas, monospace',
    fontSize: store.get('pc.term.font', 13),
    scrollback: 5000,
    cursorBlink: true,
    allowProposedApi: false,
    macOptionIsMeta: true,
    theme: {
      background: '#0d0f12', foreground: '#e8ebef', cursor: '#d97757', cursorAccent: '#0d0f12',
      selectionBackground: 'rgba(110,168,254,.35)',
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // xterm measures its character cell when opened. Opened while the view is hidden it
  // measures 0, fit() then never works, and the terminal stays 80 columns wide (too wide
  // for a phone). So open it only once the view is on screen.
  let ta = null;
  function ensureOpen() {
    if (term.element) return;
    term.open(host);
    // Phone keyboards: no autocorrect/caps on the hidden input xterm types through.
    ta = host.querySelector('textarea');
    if (ta) { ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('autocorrect', 'off'); ta.setAttribute('spellcheck', 'false'); ta.setAttribute('autocomplete', 'off'); }
  }

  // ---------- wire ----------
  const sendRaw = (d) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'in', d })); };

  function applyMods(d) {
    if (!mods.ctrl && !mods.alt) return d;
    let out = d;
    if (mods.ctrl && d.length === 1) {
      const c = d.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64);      // ^A..^_
      else if (d === ' ') out = '\x00';
      else if (d === '?') out = '\x7f';
    }
    if (mods.alt) out = '\x1b' + out;
    setMod('ctrl', false); setMod('alt', false); // one-shot, like a sticky key
    return out;
  }
  term.onData((d) => sendRaw(applyMods(d)));

  function setStatus(text) { status.textContent = text || ''; status.hidden = !text; }

  async function connect() {
    if (!address || !wantOpen) return;
    fit.fit();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const observe = store.get('pc.term.observe', false);
    const mode = observe ? '&mode=observe' : '';
    let url = `${proto}://${location.host}/api/term/${address}?cols=${term.cols}&rows=${term.rows}${mode}`;
    if (remote) {
      const mine = remote;
      setStatus(retry ? 'Reconnecting…' : 'Attaching…');
      try { url = await mine.url(observe ? 'observe' : 'drive', term.cols, term.rows); }
      catch (e) {
        if (remote !== mine || !wantOpen) return;
        const why = e.body?.setting ? `Live terminals are off on ${mine.label}: turn on “Live terminals for apps” in its peerlink Settings`
          : e.status === 404 ? `${mine.label}’s peerlink has no live terminals yet (needs 0.9.148)`
          : e.body?.state === 'gone' ? 'This session has ended'
          : e.body?.state === 'no-terminal' ? `It has no terminal on ${mine.label}`
          : e.status === 403 ? `Typing needs the "drive" permission on ${mine.label} (or turn on Watch only)` : null;
        if (why) { setStatus(why); return; }
        retry++; setStatus(`Can’t reach ${mine.label}. Retrying…`); setTimeout(connect, Math.min(8000, 800 * retry));
        return;
      }
      if (remote !== mine || !wantOpen || ws) return;
    }
    const sock = new WebSocket(url);
    sock.binaryType = 'arraybuffer';
    ws = sock;
    setStatus(retry ? 'Reconnecting…' : 'Attaching…');
    let first = true;
    sock.onmessage = (e) => {
      if (typeof e.data === 'string') {
        const msg = JSON.parse(e.data);
        if (msg.t === 'ready') { retry = 0; setStatus(''); view.dataset.observe = msg.observe || msg.mode === 'observe' ? '1' : ''; }
        if (msg.t === 'exit') setStatus('Detached');
        if (msg.t === 'error') { if (msg.fatal) { fatal = true; setStatus(msg.message); } else toast(msg.message); }
        return;
      }
      // Each attach replays hc's own history; start clean so nothing doubles up.
      if (first) { term.reset(); first = false; }
      term.write(new Uint8Array(e.data));
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      if (!wantOpen || fatal) return;
      retry++;
      setStatus('Reconnecting…');
      setTimeout(connect, Math.min(4000, 400 * retry));
    };
  }

  function disconnect() { const s = ws; ws = null; s?.close(); }

  // ---------- sizing ----------
  let resizeTimer;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (view.hidden || !term.element) return;
      const { cols, rows } = term;
      fit.fit();
      if ((cols !== term.cols || rows !== term.rows) && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: 'resize', cols: term.cols, rows: term.rows }));
      }
    }, 120);
  });
  ro.observe(host);

  function setFont(px) {
    const size = Math.max(7, Math.min(24, Math.round(px)));
    if (size === term.options.fontSize) return;
    term.options.fontSize = size;
    store.set('pc.term.font', size);
  }

  // ---------- key bar ----------
  function setMod(name, on) {
    mods[name] = on;
    bar.querySelectorAll(`[data-key="${name}"]`).forEach((b) => b.classList.toggle('on', on));
  }

  function press(id) {
    const k = KEYS[id];
    if (!k) return;
    navigator.vibrate?.(6);
    if (k.mod) { setMod(k.mod, !mods[k.mod]); return; }
    if (k.action === 'kbd') { term.focus(); ta?.focus(); return; }
    if (k.action === 'cmds') { openCommands(); return; }
    if (k.action === 'dpad') { dpad.hidden = !dpad.hidden; store.set('pc.term.dpad', !dpad.hidden); return; }
    if (k.action === 'paste') {
      navigator.clipboard?.readText().then((t) => t && sendRaw(t)).catch(() => toast('Clipboard not available'));
      return;
    }
    const seq = k.fn ? k.fn(term) : k.seq;
    sendRaw(mods.alt || mods.ctrl ? applyMods(seq) : seq);
  }

  // A key fires when the finger lifts without moving, so swiping the bar sideways to see more keys
  // never presses one. Arrows/paging repeat while held. Buttons never take focus (keeps the keyboard up).
  function bindRepeat(el, id) {
    let t1, t2, x0, y0, live = false, repeated = false;
    const stop = () => { clearTimeout(t1); clearInterval(t2); live = false; };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      x0 = e.clientX; y0 = e.clientY; live = true; repeated = false;
      if (KEYS[id].repeat) t1 = setTimeout(() => { repeated = true; press(id); t2 = setInterval(() => press(id), 55); }, 380);
    });
    el.addEventListener('pointermove', (e) => {
      if (live && !repeated && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) stop();   // a swipe, not a tap
    });
    el.addEventListener('pointerup', () => { if (live && !repeated) press(id); stop(); });
    el.addEventListener('pointercancel', stop);   // the bar started scrolling
    el.addEventListener('pointerleave', stop);
  }

  function renderBar() {
    const ids = store.get('pc.term.bar', DEFAULT_BAR).filter((id) => KEYS[id]);
    bar.replaceChildren();
    for (const id of ids) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'key';
      b.dataset.key = KEYS[id].mod || id;
      b.textContent = KEYS[id].label;
      bindRepeat(b, id);
      bar.appendChild(b);
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'key edit';
    edit.textContent = '⋯';
    edit.setAttribute('aria-label', 'Customize keys');
    edit.addEventListener('click', openEditor);
    bar.appendChild(edit);
  }

  // ---------- key bar editor ----------
  const sheet = $('#keys-sheet');

  // Drag a key by its label: it follows the finger, the others move aside as it passes over them
  // (the chips wrap over several rows), and the new order is saved on release.
  function dragToReorder(chip, list) {
    const grab = $('.grab', chip);
    grab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grab.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY };
      let moved = false;
      const move = (ev) => {
        const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
        if (!moved && Math.hypot(dx, dy) < 6) return;
        if (!moved) { moved = true; chip.classList.add('dragging'); navigator.vibrate?.(8); }
        // Which chip is under the finger? Move this one before or after it.
        chip.style.visibility = 'hidden';
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.kchip');
        chip.style.visibility = '';
        if (over && over !== chip && over.parentNode === list) {
          const r = over.getBoundingClientRect();
          const before = ev.clientX < r.left + r.width / 2;
          const ref = before ? over : over.nextSibling;
          if (ref !== chip && chip.nextSibling !== ref) {
            const b0 = chip.getBoundingClientRect();
            list.insertBefore(chip, ref);
            // Keep the chip under the finger after the DOM move.
            const b1 = chip.getBoundingClientRect();
            start.x += b1.left - b0.left; start.y += b1.top - b0.top;
          }
        }
        chip.style.transform = `translate(${ev.clientX - start.x}px, ${ev.clientY - start.y}px)`;
      };
      const up = () => {
        grab.removeEventListener('pointermove', move);
        grab.removeEventListener('pointerup', up);
        grab.removeEventListener('pointercancel', up);
        chip.classList.remove('dragging');
        chip.style.transform = '';
        if (!moved) return;
        store.set('pc.term.bar', [...list.querySelectorAll('.kchip[data-id]')].map((c) => c.dataset.id));
        renderBar();
      };
      grab.addEventListener('pointermove', move);
      grab.addEventListener('pointerup', up);
      grab.addEventListener('pointercancel', up);
    });
  }
  function openEditor() {
    const draw = () => {
      const ids = store.get('pc.term.bar', DEFAULT_BAR).filter((id) => KEYS[id]);
      const inBar = $('.in-bar', sheet); const avail = $('.avail', sheet);
      inBar.replaceChildren(); avail.replaceChildren();
      ids.forEach((id) => {
        const chip = document.createElement('span');
        chip.className = 'kchip';
        chip.dataset.id = id;
        chip.innerHTML = `<b class="grab"></b><button type="button" class="rm" aria-label="Remove">✕</button>`;
        $('b', chip).textContent = KEYS[id].label;
        $('.rm', chip).onclick = () => { store.set('pc.term.bar', ids.filter((x) => x !== id)); draw(); renderBar(); };
        dragToReorder(chip, inBar);
        inBar.appendChild(chip);
      });
      for (const id of Object.keys(KEYS).filter((id) => !ids.includes(id))) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'kchip add'; b.textContent = `+ ${KEYS[id].label}`;
        b.onclick = () => { store.set('pc.term.bar', [...ids, id]); draw(); renderBar(); };
        avail.appendChild(b);
      }
      $('#observe-toggle', sheet).checked = store.get('pc.term.observe', false);
    };
    $('.reset', sheet).onclick = () => { store.set('pc.term.bar', DEFAULT_BAR); draw(); renderBar(); };
    $('#observe-toggle', sheet).onchange = (e) => { store.set('pc.term.observe', e.target.checked); disconnect(); retry = 0; fatal = false; connect(); };
    draw();
    sheet.showModal();
  }
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  $('.done', sheet).addEventListener('click', () => sheet.close());

  // ---------- D-pad ----------
  function placeDpad() {
    const pos = store.get('pc.term.dpadPos', { x: 0.82, y: 0.55 });
    dpad.style.left = `${pos.x * 100}%`;
    dpad.style.top = `${pos.y * 100}%`;
  }
  (() => {
    let mode = null; let start; let holdTimer; let grabOff = { x: 0, y: 0 }; let rep1; let rep2; let dir = null;
    const DIRS = { up: 'up', down: 'down', left: 'left', right: 'right' };
    const stopRepeat = () => { clearTimeout(rep1); clearInterval(rep2); };
    const zone = (e) => {
      const r = dpad.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2); const dy = e.clientY - (r.top + r.height / 2);
      if (Math.hypot(dx, dy) < r.width * 0.18) return 'enter';
      return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    };
    dpad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dpad.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY };
      mode = 'press';
      // Move by where the finger grabbed it, so the pad doesn't jump under the finger.
      const pr = dpad.getBoundingClientRect();
      grabOff = { x: pr.left + pr.width / 2 - e.clientX, y: pr.top + pr.height / 2 - e.clientY };
      const pickUp = () => { mode = 'drag'; stopRepeat(); delete dpad.dataset.dir; dpad.classList.add('dragging'); navigator.vibrate?.(20); };
      // The handle moves the pad straight away.
      if (e.target.closest('.grip')) { dir = null; pickUp(); return; }
      dir = zone(e);
      dpad.dataset.dir = dir;
      // Holding the middle picks the pad up too; holding an arrow repeats it.
      if (dir === 'enter') holdTimer = setTimeout(pickUp, 450);
      if (DIRS[dir]) { press(dir); rep1 = setTimeout(() => { rep2 = setInterval(() => press(dir), 70); }, 380); }
    });
    dpad.addEventListener('pointermove', (e) => {
      if (mode === 'drag') {
        const r = view.getBoundingClientRect();
        // Keep the whole pad (and its handle) on screen; it can go anywhere else, header included.
        const half = dpad.offsetWidth / 2 + 4;
        const mx = half / r.width, my = half / r.height;
        const x = Math.max(mx, Math.min(1 - mx, (e.clientX + grabOff.x - r.left) / r.width));
        const y = Math.max(my, Math.min(1 - my, (e.clientY + grabOff.y - r.top) / r.height));
        dpad.style.left = `${x * 100}%`; dpad.style.top = `${y * 100}%`;
        dpad._pos = { x, y };
      } else if (mode === 'press' && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 12) {
        clearTimeout(holdTimer);
      }
    });
    const end = () => {
      clearTimeout(holdTimer); stopRepeat();
      if (mode === 'drag' && dpad._pos) store.set('pc.term.dpadPos', dpad._pos);
      else if (mode === 'press' && dir === 'enter') press('enter');
      dpad.classList.remove('dragging'); delete dpad.dataset.dir; mode = null;
    };
    dpad.addEventListener('pointerup', end);
    dpad.addEventListener('pointercancel', end);
  })();

  // ---------- gestures on the terminal ----------
  (() => {
    let t0 = null; let pinch0 = null; let font0; let acc = 0; let moved = false;
    const lineH = () => host.querySelector('.xterm-rows > div')?.getBoundingClientRect().height || term.options.fontSize * 1.2;
    const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    host.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        pinch0 = dist(e.touches[0], e.touches[1]); font0 = term.options.fontSize;
        t0 = { y: (e.touches[0].clientY + e.touches[1].clientY) / 2 };
      } else if (e.touches.length === 1) {
        const t = e.touches[0];
        t0 = { x: t.clientX, y: t.clientY, time: performance.now() }; pinch0 = null; moved = false; acc = 0;
      }
    }, { passive: true, capture: true });
    host.addEventListener('touchmove', (e) => {
      if (!t0) return;
      e.preventDefault(); e.stopPropagation();
      if (e.touches.length === 2 && pinch0) {
        const d = dist(e.touches[0], e.touches[1]);
        const y = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        if (Math.abs(d - pinch0) > 24) setFont(font0 * (d / pinch0));
        else scrollBy(t0.y - y);
        t0.y = y;
        return;
      }
      const t = e.touches[0];
      const dy = t0.y - t.clientY;
      if (Math.abs(dy) > 6 || moved) { moved = true; scrollBy(dy); t0.y = t.clientY; }
    }, { passive: false, capture: true });
    host.addEventListener('touchend', (e) => {
      if (!t0 || e.touches.length) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - (t0.x ?? t.clientX);
      const dt = performance.now() - (t0.time ?? 0);
      // Quick horizontal flick = arrow key; a still tap = bring up the keyboard.
      if (!pinch0 && dt < 280 && Math.abs(dx) > 50 && !moved) press(dx > 0 ? 'right' : 'left');
      else if (!pinch0 && !moved && Math.abs(dx) < 8 && dt < 300) { term.focus(); }
      t0 = null; pinch0 = null;
    }, { capture: true });
    function scrollBy(px) {
      acc += px;
      const n = Math.trunc(acc / lineH());
      if (!n) return;
      acc -= n * lineH();
      // Claude Code's full-screen mode draws on the alternate screen (no scrollback there) and
      // scrolls its own transcript on mouse wheel events: send those (SGR encoding, 64 = up, 65 =
      // down), one notch per line of finger travel, at the middle of the screen.
      if (term.buffer.active.type === 'alternate' && term.modes.mouseTrackingMode !== 'none') {
        const at = `;${Math.ceil(term.cols / 2)};${Math.ceil(term.rows / 2)}M`;
        sendRaw(`\x1b[<${n > 0 ? 65 : 64}${at}`.repeat(Math.min(Math.abs(n), 20)));
      } else term.scrollLines(n);
    }
  })();

  // ---------- command picker ----------
  // Recent slash commands (with their arguments) and the available ones, searchable. Tapping a row
  // types it at the prompt; ⏎ on the row also presses Enter.
  const cmdSheet = $('#cmd-sheet');
  const cmdQ = $('.cmd-q', cmdSheet);
  const cmdList = $('.cmd-list', cmdSheet);
  let cmdData = null;
  function typeCommand(text, run) {
    cmdSheet.close();
    sendRaw(text);
    // Enter a moment later, once Claude Code has taken the text in as typing, not a paste.
    if (run) setTimeout(() => sendRaw('\r'), 150);
    if (!run) { term.focus(); ta?.focus(); }
  }
  function cmdRow(text, sub, fill, badge) {
    const row = document.createElement('div');
    row.className = 'cmd-row';
    const pick = document.createElement('button');
    pick.type = 'button'; pick.className = 'cmd-pick';
    const b = document.createElement('b'); b.textContent = text; pick.append(b);
    if (badge) { const s = document.createElement('span'); s.className = 'cmd-badge'; s.textContent = badge; b.append(' ', s); }
    if (sub) { const d = document.createElement('small'); d.textContent = sub; pick.append(d); }
    pick.onclick = () => typeCommand(fill, false);
    const go = document.createElement('button');
    go.type = 'button'; go.className = 'cmd-run'; go.textContent = '⏎'; go.title = 'Run it now';
    go.setAttribute('aria-label', `Run ${text}`);
    go.onclick = () => typeCommand(fill.trimEnd(), true);
    row.append(pick, go);
    return row;
  }
  function drawCommands() {
    const q = cmdQ.value.trim().replace(/^\//, '').toLowerCase();
    const match = (...xs) => !q || xs.some((x) => String(x || '').toLowerCase().includes(q));
    cmdList.replaceChildren();
    if (!cmdData) { cmdList.append(Object.assign(document.createElement('p'), { className: 'hint-l', textContent: 'Loading…' })); return; }
    const head = (t) => { const h = document.createElement('p'); h.className = 'hint-l'; h.textContent = t; cmdList.append(h); };
    const rec = cmdData.recent.filter((r) => match(r.text));
    if (rec.length) {
      head('Recent');
      for (const r of rec.slice(0, q ? 20 : 8)) cmdList.append(cmdRow(r.text, r.count > 1 ? `used ${r.count}×` : '', `${r.text}`, r.here ? 'here' : ''));
    }
    const av = cmdData.available.filter((c) => match(c.name, c.desc));
    if (av.length) {
      head('Commands');
      for (const c of av) cmdList.append(cmdRow(`/${c.name}`, c.desc, `/${c.name} `, c.source === 'built-in' ? '' : c.source));
    }
    if (!rec.length && !av.length) {
      head('No match.');
      if (q) cmdList.append(cmdRow(`/${q}`, 'Type it as written', `/${q} `));
    }
  }
  async function openCommands() {
    cmdQ.value = '';
    drawCommands();
    cmdSheet.showModal();
    try {
      if (remote && !remote.commands) throw new Error('Slash commands are for Claude agents, not shells');
      if (remote?.commands) {
        try { cmdData = await remote.commands(); }
        catch (e) { throw new Error(e.status === 404 ? `${remote.label}’s peerlink can’t list them yet (needs 0.9.151)` : e.message); }
      } else {
        const r = await fetch(`/api/commands?t=${encodeURIComponent(address || '')}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        cmdData = await r.json();
      }
    }
    catch (e) { toast(`Commands: ${e.message}`); cmdData ??= { recent: [], available: [] }; }
    drawCommands();
  }
  cmdQ.addEventListener('input', drawCommands);
  cmdQ.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    $('.cmd-pick', cmdList)?.click();
  });
  $('.done', cmdSheet).addEventListener('click', () => cmdSheet.close());
  cmdSheet.addEventListener('click', (e) => { if (e.target === cmdSheet) cmdSheet.close(); });

  // ---------- open / close ----------
  // Bars customised before the command key existed get it once, at the front.
  if (!store.get('pc.term.cmdAdded', false)) {
    const ids = store.get('pc.term.bar', null);
    if (ids && !ids.includes('cmd')) store.set('pc.term.bar', ['cmd', ...ids]);
    store.set('pc.term.cmdAdded', true);
  }
  renderBar();
  placeDpad();
  dpad.hidden = !store.get('pc.term.dpad', false);

  return {
    open(addr, label, src = null) {
      $('#term-title').textContent = label || addr;
      if (address !== addr) { disconnect(); term.reset(); address = addr; retry = 0; cmdData = null; }
      remote = src; fatal = false;
      $('#term-more').hidden = !!src?.shell;   // this PC's agent menu, or (src) the other machine's via its peerlink; none for a shell
      wantOpen = true;
      // Wait for layout (the view was just un-hidden), then measure, fit and attach.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!wantOpen) return;
        ensureOpen();
        fit.fit();
        if (!ws) connect();
      }));
    },
    // Closing detaches, so the desk terminal gets its own size back.
    close() { wantOpen = false; disconnect(); setStatus(''); },
    get address() { return address; },
    focus() { term.focus(); },
  };
}
