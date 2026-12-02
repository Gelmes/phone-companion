// Desk: herdr-like tabs of split panes for a big screen. Each pane is the app itself in an
// iframe (/?pane=1#/s/<t> chat, #/t/<t> terminal, ...), so a pane has everything the phone has.
//
// Iframes reload when moved in the DOM, so they never are: the layout tree is drawn as plain
// boxes ("slots"), and each pane's iframe sits in one overlay layer, placed over its slot.
// Splitting, swapping, zooming or dragging a gutter only moves iframes; none reloads.
import { actionFor, BINDINGS, pretty } from './keys.js';
import { openStartSheet, showInHerdr, endAgent } from './agents.js';
import { soundOn, setSound } from './sound.js';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const KEY = 'pc.desk.v1';
const uid = () => Math.random().toString(36).slice(2, 9);

// ---------- state ----------
// tab: { id, name, root, active, zoom } ; node: { id, hash } (pane) | { dir: 'row'|'col', ratio, a, b }
let state = load();
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.tabs?.length) return s;
  } catch {}
  const pane = { id: uid(), hash: null };
  return { tabs: [{ id: uid(), name: 'Desk', root: pane, active: pane.id, zoom: false }], current: 0, sidebar: true };
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} }
const tab = () => state.tabs[state.current];

const leaves = (n, out = []) => { if (n.dir) { leaves(n.a, out); leaves(n.b, out); } else out.push(n); return out; };
function parentOf(root, node, p = null) {
  if (root === node) return p;
  if (!root.dir) return undefined;
  return parentOf(root.a, node, root) ?? parentOf(root.b, node, root);
}
const findPane = (id, t = tab()) => leaves(t.root).find((p) => p.id === id);
const activePane = () => findPane(tab().active) || leaves(tab().root)[0];

// ---------- live data: sessions and terminals ----------
let workspaces = [];
let sessions = [];
const terms = () => workspaces.flatMap((w) => w.tabs.flatMap((t) => t.terminals.map((x) => ({ ...x, place: [w.name, t.tab].filter(Boolean).join(' › ') }))));
const termInfo = (addr) => terms().find((t) => t.terminal === addr);
const needs = (addr) => sessions.some((s) => s.terminal === addr && s.approval);
function stateOf(t) { return needs(t.terminal) ? 'needs' : t.state || ''; }

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('sessions', (e) => { sessions = JSON.parse(e.data); refreshChrome(); });
  es.addEventListener('workspaces', (e) => { workspaces = JSON.parse(e.data); refreshChrome(); });
}
fetch('/api/workspaces').then((r) => r.json()).then((w) => { workspaces = w; refreshChrome(); }).catch(() => {});
fetch('/api/state').then((r) => r.json()).then((s) => { sessions = s.sessions || []; refreshChrome(); }).catch(() => {});

// ---------- toast ----------
let toastTimer;
function toast(text) {
  const t = $('#toast'); t.textContent = text;
  try { t.hidePopover(); } catch {}
  try { t.showPopover(); } catch {}
  t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- pane titles ----------
const VIEW = { s: 'Chat', t: 'Terminal', g: 'Changes', f: 'File' };
function paneTitle(p) {
  const m = (p.hash || '').match(/^#\/(s|t|g|f)\/([A-Za-z0-9_-]+)/);
  if (!p.hash) return { name: 'Empty', what: '' };
  if (!m) return { name: 'Sessions', what: '' };
  if (m[1] === 'f') return { name: 'File', what: '' };
  const info = termInfo(m[2]);
  return { name: info?.name || info?.folder || m[2], what: VIEW[m[1]], addr: m[2], view: m[1] };
}

// ---------- iframes ----------
const frames = new Map(); // pane id -> iframe
function frameFor(p) {
  let f = frames.get(p.id);
  if (!f && p.hash) {
    f = document.createElement('iframe');
    f.src = `/?pane=1${p.hash}`;
    f.title = 'pane';
    f.dataset.pane = p.id;
    frames.get('layer').append(f);
    frames.set(p.id, f);
  }
  return f;
}
function openIn(p, hash) {
  p.hash = hash;
  const f = frames.get(p.id);
  if (f) f.contentWindow?.postMessage({ pc: true, type: 'open', hash }, location.origin);
  save(); render();
  focusPane(p.id);
}

// ---------- render ----------
const main = $('#desk-main');
const layer = el('div', 'frames');
frames.set('layer', layer);
// The layer is placed once and never moved: moving an iframe in the DOM reloads it.
main.append(layer);

function render() {
  const t = tab();
  const box = el('div', 'desk-layout');
  const root = t.zoom ? activePane() : t.root;
  box.append(drawNode(root, t));
  main.querySelector('.desk-layout')?.remove();
  main.prepend(box);
  // Iframes of every tab stay alive; only this tab's visible panes show.
  const visible = new Set(leaves(root).map((p) => p.id));
  const all = new Set(state.tabs.flatMap((x) => leaves(x.root).map((p) => p.id)));
  for (const [id, f] of frames) {
    if (id === 'layer') continue;
    if (!all.has(id)) { f.remove(); frames.delete(id); continue; }
    f.hidden = !visible.has(id);
  }
  requestAnimationFrame(place);
  drawTabs(); drawSide();
}

function drawNode(n, t) {
  if (!n.dir) return drawSlot(n, t);
  const s = el('div', `split ${n.dir}`);
  const a = drawNode(n.a, t), b = drawNode(n.b, t);
  a.style.flex = `${n.ratio} 1 0`; b.style.flex = `${1 - n.ratio} 1 0`;
  const g = el('div', 'gutter');
  g.addEventListener('pointerdown', (e) => dragGutter(e, n, s, g));
  s.append(a, g, b);
  return s;
}

function drawSlot(p, t) {
  const slot = el('div', 'slot');
  slot.dataset.pane = p.id;
  slot.classList.toggle('active', p.id === t.active);
  const head = el('div', 'pane-head');
  const ti = paneTitle(p);
  const tt = el('span', 't');
  tt.append(el('b', '', ti.name));
  if (ti.what) tt.append(` · ${ti.what}`);
  if (ti.addr && needs(ti.addr)) tt.append(' ', el('span', 'needs', '● needs you'));
  head.append(tt);
  const btn = (label, title, fn) => { const b = el('button', '', label); b.type = 'button'; b.title = title; b.onclick = (e) => { e.stopPropagation(); setActive(p.id); fn(); }; head.append(b); };
  if (ti.addr && (ti.view === 's' || ti.view === 't')) {
    const other = ti.view === 's' ? 't' : 's';
    btn(other === 't' ? '⌨ Terminal' : '💬 Chat', `Show the ${other === 't' ? 'terminal' : 'chat'} here`, () => openIn(p, `#/${other}/${ti.addr}`));
  }
  if (ti.addr) {
    btn('⇱', 'Show in herdr on the PC', () => showInHerdr(ti.addr, { toast }));
    btn('⏻', 'End this agent', () => endAgent(ti.addr, ti.name, { toast }));
  }
  btn('◫', 'Split right (Ctrl+Shift+O)', () => run('pane.split:right'));
  btn('⊟', 'Split down (Ctrl+Shift+E)', () => run('pane.split:down'));
  btn(t.zoom ? '⤡' : '⤢', 'Zoom (Ctrl+Shift+Z)', () => run('pane.zoom'));
  btn('✕', 'Close pane (Ctrl+Shift+X)', () => run('pane.close'));
  head.addEventListener('pointerdown', () => setActive(p.id));
  const body = el('div', 'pane-body');
  if (!p.hash) body.append(picker(p));
  else frameFor(p);
  slot.append(head, body);
  return slot;
}

// Put each visible iframe over its slot's body.
function place() {
  const base = main.getBoundingClientRect();
  for (const slot of main.querySelectorAll('.slot')) {
    const f = frames.get(slot.dataset.pane);
    if (!f) continue;
    const r = $('.pane-body', slot).getBoundingClientRect();
    Object.assign(f.style, { left: `${r.left - base.left}px`, top: `${r.top - base.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }
}
new ResizeObserver(() => place()).observe(main);

function dragGutter(e, node, splitEl, g) {
  e.preventDefault();
  g.setPointerCapture(e.pointerId);
  main.classList.add('dragging'); g.classList.add('drag');
  const r = splitEl.getBoundingClientRect();
  const move = (ev) => {
    const x = node.dir === 'row' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
    node.ratio = Math.max(0.12, Math.min(0.88, x));
    const [a, , b] = splitEl.children;
    a.style.flex = `${node.ratio} 1 0`; b.style.flex = `${1 - node.ratio} 1 0`;
    place();
  };
  const up = () => {
    g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
    main.classList.remove('dragging'); g.classList.remove('drag');
    save();
  };
  g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
}

// ---------- active pane and focus ----------
function setActive(id) {
  const t = tab();
  if (t.active === id) return;
  t.active = id; save();
  for (const s of main.querySelectorAll('.slot')) s.classList.toggle('active', s.dataset.pane === id);
}
function focusPane(id) {
  setActive(id);
  const f = frames.get(id);
  if (f) { f.focus(); f.contentWindow?.postMessage({ pc: true, type: 'focus-in' }, location.origin); }
  else main.querySelector(`.slot[data-pane="${id}"] .picker button, .slot[data-pane="${id}"] .picker .side-row`)?.focus?.();
}

// Messages from panes: their route, focus, and desk keys pressed inside them.
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data?.pc) return;
  const id = [...frames].find(([k, f]) => k !== 'layer' && f.contentWindow === e.source)?.[0];
  if (!id) return;
  const p = state.tabs.flatMap((x) => leaves(x.root)).find((x) => x.id === id);
  if (e.data.type === 'route' && p) {
    if (p.hash !== e.data.hash) { p.hash = e.data.hash; save(); refreshChrome(); }
  }
  if (e.data.type === 'focus') setActive(id);
  if (e.data.type === 'key') { setActive(id); run(e.data.action); }
});

// ---------- panes ----------
function split(dir) {
  const t = tab();
  const p = activePane();
  const fresh = { id: uid(), hash: null };
  const node = { dir: dir === 'right' ? 'row' : 'col', ratio: 0.5, a: { ...p }, b: fresh };
  // Turn the leaf into a split in place (keeps the id of the old pane on node.a).
  replaceNode(t, p, node);
  t.active = fresh.id; t.zoom = false;
  save(); render(); focusPane(fresh.id);
}
function replaceNode(t, oldN, newN) {
  const par = parentOf(t.root, oldN);
  if (!par) t.root = newN;
  else if (par.a === oldN) par.a = newN; else par.b = newN;
}
function closePane() {
  const t = tab();
  const p = activePane();
  const par = parentOf(t.root, p);
  if (!par) {
    if (!p.hash) return closeTab();
    p.hash = null; frames.get(p.id)?.remove(); frames.delete(p.id);
    save(); render(); return;
  }
  const sib = par.a === p ? par.b : par.a;
  replaceNode(t, par, sib);
  t.zoom = false;
  t.active = leaves(sib)[0].id;
  save(); render(); focusPane(t.active);
}
// The nearest visible pane in a direction from the active one.
function neighbour(dir) {
  const slots = [...main.querySelectorAll('.slot')].map((s) => ({ id: s.dataset.pane, r: s.getBoundingClientRect() }));
  const me = slots.find((s) => s.id === tab().active);
  if (!me) return null;
  const cx = (r) => r.left + r.width / 2, cy = (r) => r.top + r.height / 2;
  let best = null, bestD = Infinity;
  for (const s of slots) {
    if (s.id === me.id) continue;
    const dx = cx(s.r) - cx(me.r), dy = cy(s.r) - cy(me.r);
    const ok = { left: s.r.right <= me.r.left + 2, right: s.r.left >= me.r.right - 2, up: s.r.bottom <= me.r.top + 2, down: s.r.top >= me.r.bottom - 2 }[dir];
    if (!ok) continue;
    const d = (dir === 'left' || dir === 'right') ? Math.abs(dx) + 2 * Math.abs(dy) : Math.abs(dy) + 2 * Math.abs(dx);
    if (d < bestD) { bestD = d; best = s.id; }
  }
  return best;
}
function swap(dir) {
  const other = neighbour(dir);
  if (!other) return;
  const t = tab();
  const a = findPane(t.active), b = findPane(other);
  [a.id, b.id] = [b.id, a.id]; [a.hash, b.hash] = [b.hash, a.hash];
  save(); render(); focusPane(t.active);
}
function cycle(step) {
  const ids = leaves(tab().zoom ? activePane() : tab().root).map((p) => p.id);
  const i = ids.indexOf(tab().active);
  focusPane(ids[(i + step + ids.length) % ids.length]);
}

// Equal-sized chains and a two-row grid of panes.
const chain = (list, dir) => list.length === 1 ? list[0] : { dir, ratio: 1 / list.length, a: list[0], b: chain(list.slice(1), dir) };
function gridOf(ps) {
  if (ps.length <= 2) return chain(ps, 'row');
  const per = Math.ceil(ps.length / 2);
  return { dir: 'col', ratio: 0.5, a: chain(ps.slice(0, per), 'row'), b: chain(ps.slice(per), 'row') };
}
// Columns -> rows -> grid, with the same panes in the same order.
function relayout() {
  const t = tab();
  const ps = leaves(t.root);
  if (ps.length < 2) return toast('One pane: split first (Ctrl+Shift+O)');
  const modes = ['cols', 'rows', 'grid'];
  t.layout = modes[(modes.indexOf(t.layout) + 1) % modes.length];
  if (t.layout === 'cols') t.root = chain(ps, 'row');
  else if (t.layout === 'rows') t.root = chain(ps, 'col');
  else t.root = gridOf(ps);
  t.zoom = false;
  save(); render(); toast({ cols: 'Columns', rows: 'Rows', grid: 'Grid' }[t.layout]);
}

// ---------- tabs ----------
function newTab() {
  const pane = { id: uid(), hash: null };
  state.tabs.push({ id: uid(), name: `Tab ${state.tabs.length + 1}`, root: pane, active: pane.id, zoom: false });
  state.current = state.tabs.length - 1;
  save(); render(); focusPane(pane.id);
}
function closeTab() {
  if (state.tabs.length === 1) {
    const pane = { id: uid(), hash: null };
    state.tabs[0] = { ...state.tabs[0], root: pane, active: pane.id, zoom: false };
  } else {
    state.tabs.splice(state.current, 1);
    state.current = Math.min(state.current, state.tabs.length - 1);
  }
  save(); render(); focusPane(tab().active);
}
function selectTab(i) {
  if (i < 0 || i >= state.tabs.length) return;
  state.current = i; save(); render(); focusPane(tab().active);
}
function renameTab() {
  const b = $(`#desk-tabs .desk-tab.on`);
  if (!b) return;
  const t = tab();
  const input = el('input'); input.value = t.name;
  $('.name', b).replaceWith(input);
  input.focus(); input.select();
  const done = (ok) => { if (ok && input.value.trim()) t.name = input.value.trim(); save(); drawTabs(); };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
  input.addEventListener('blur', () => done(true));
}
function drawTabs() {
  const nav = $('#desk-tabs');
  if (nav.querySelector('input')) return; // renaming: live updates wait
  nav.replaceChildren();
  state.tabs.forEach((t, i) => {
    const b = el('div', `desk-tab${i === state.current ? ' on' : ''}`);
    b.setAttribute('role', 'tab');
    b.append(el('span', 'num', String(i + 1)), el('span', 'name', t.name));
    if (leaves(t.root).some((p) => { const ti = paneTitle(p); return ti.addr && needs(ti.addr); })) b.append(el('span', 'needs'));
    const x = el('button', 'x', '✕'); x.type = 'button'; x.title = 'Close tab';
    x.onclick = (e) => { e.stopPropagation(); state.current = i; closeTab(); };
    b.append(x);
    b.onclick = () => selectTab(i);
    b.ondblclick = () => { selectTab(i); renameTab(); };
    nav.append(b);
  });
}

// ---------- sidebar and the empty-pane picker ----------
function sessionRow(t, onPick) {
  const r = el('div', 'side-row');
  r.tabIndex = 0;
  r.dataset.state = stateOf(t);
  r.append(el('span', 'dot'), el('span', 'n', t.name || t.title || t.folder || t.terminal), el('span', 'k', t.kind === 'claude' ? '' : t.kind));
  const shown = leaves(tab().root).some((p) => paneTitle(p).addr === t.terminal);
  r.classList.toggle('shown', shown);
  r.title = `${t.place || ''}${t.folder ? ` · ${t.folder}` : ''} (${t.terminal}). Click: open in the active pane. Shift+click: split right.`;
  const mini = (label, title, hash) => { const b = el('button', 'mini', label); b.type = 'button'; b.title = title; b.onclick = (e) => { e.stopPropagation(); onPick(hash, e); }; r.append(b); };
  if (t.kind === 'claude') { mini('💬', 'Chat', `#/s/${t.terminal}`); mini('⌨', 'Terminal', `#/t/${t.terminal}`); }
  const def = t.kind === 'claude' ? `#/s/${t.terminal}` : `#/t/${t.terminal}`;
  r.onclick = (e) => onPick(def, e);
  r.onkeydown = (e) => { if (e.key === 'Enter') onPick(def, e); };
  return r;
}
function groups() {
  const g = new Map();
  for (const t of terms()) {
    const k = t.space || (t.kind === 'claude' ? 'Agents' : 'Shells');
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(t);
  }
  return [...g].sort((a, b) => (a[0] === 'Shells') - (b[0] === 'Shells'));
}
function pickInto(p) {
  return (hash, e) => {
    if (e?.shiftKey) { split('right'); openIn(activePane(), hash); return; }
    openIn(p, hash);
  };
}
function drawSide() {
  const side = $('#desk-side');
  side.hidden = !state.sidebar;
  $('#desk-side-btn').classList.toggle('on', state.sidebar);
  if (!state.sidebar) return;
  side.replaceChildren();
  const top = el('div', 'side-top');
  const nb = el('button', 'chip', '＋ New agent'); nb.type = 'button'; nb.onclick = newAgent;
  const hb = el('button', 'chip', 'From herdr'); hb.type = 'button'; hb.title = 'One desk tab per herdr tab, same agents'; hb.onclick = importHerdr;
  top.append(nb, hb); side.append(top);
  for (const [name, list] of groups()) {
    side.append(el('div', 'ws-name', name));
    for (const t of list) side.append(sessionRow(t, (hash, e) => pickInto(activePane())(hash, e)));
  }
  side.append(el('p', 'side-hint', 'Click opens in the active pane, Shift+click splits it. Ctrl+? lists the shortcuts.'));
}
function picker(p) {
  const box = el('div', 'picker');
  box.append(el('h3', '', 'Open a session here'), el('p', '', 'Or use the sidebar, or Ctrl+Shift+P.'));
  const nb = el('button', 'chip', '＋ Start a new agent here'); nb.type = 'button';
  nb.style.marginBottom = '8px'; nb.onclick = () => { setActive(p.id); newAgent(); };
  box.append(nb);
  for (const [name, list] of groups()) {
    box.append(el('div', 'ws-name', name));
    for (const t of list) box.append(sessionRow(t, (hash) => { setActive(p.id); openIn(p, hash); }));
  }
  if (!terms().length) box.append(el('p', '', 'Loading sessions…'));
  box.addEventListener('pointerdown', () => setActive(p.id));
  return box;
}
// Titles, dots and the sidebar follow live data without touching the iframes.
let chromeTimer = null;
function refreshChrome() {
  if (chromeTimer) return;
  chromeTimer = requestAnimationFrame(() => { chromeTimer = null; render(); });
}

// ---------- herdr: copy its tabs; start agents ----------
// One desk tab per herdr tab, with the same terminals (Claude as chat, others as terminal) in a
// grid. herdr doesn't say how its panes are split, so the arrangement is ours. Running it again
// refreshes the tabs it made before.
async function importHerdr() {
  let h;
  try { h = (await (await fetch('/api/herdr')).json()).herdr; } catch {}
  if (!h?.spaces) return toast('The herdr window isn’t open on the PC');
  let made = 0;
  for (const sp of h.spaces) {
    sp.tabs.forEach((ht, i) => {
      if (ht.settled || !ht.terminals?.length) return;
      const panes = ht.terminals.map((x) => ({ id: uid(), hash: `#/${x.app === 'claude-code' ? 's' : 't'}/${x.terminal}` }));
      const name = ht.name || `${h.spaces.length > 1 ? `${sp.name} ` : ''}${i + 1}`;
      const old = state.tabs.find((x) => x.herdr === ht.id);
      const root = gridOf(panes);
      if (old) Object.assign(old, { name, root, active: panes[0].id, zoom: false });
      else state.tabs.push({ id: uid(), herdr: ht.id, name, root, active: panes[0].id, zoom: false });
      made++;
    });
  }
  // Drop the untouched starting tab (one empty pane) once herdr's tabs are in.
  state.tabs = state.tabs.filter((x) => x.herdr || leaves(x.root).some((p) => p.hash) || state.tabs.length === 1);
  state.current = Math.max(0, state.tabs.findIndex((x) => x.herdr));
  save(); render(); focusPane(tab().active);
  toast(made ? `${made} tab${made === 1 ? '' : 's'} from herdr` : 'herdr has no tabs with terminals');
}
function newAgent() {
  openStartSheet({
    toast,
    onStarted: (t, kind) => {
      const hash = `#/${kind === 'claude' ? 's' : 't'}/${t}`;
      const p = activePane();
      if (!p.hash) return openIn(p, hash);
      split('right'); openIn(activePane(), hash);
    },
  });
}

// ---------- palette and help ----------
const pal = $('#desk-palette');
const palQ = $('.pal-q', pal);
const palList = $('.pal-list', pal);
let palItems = [];
let palSel = 0;
const ACTIONS = BINDINGS.filter(([, , label]) => label).map(([k, action, label]) => ({ label, action, k }))
  .filter((a) => !a.action.startsWith('tab.select') && a.action !== 'app.palette');
function openPalette() {
  palQ.value = ''; palSel = 0; drawPalette();
  pal.showModal(); palQ.focus();
}
function drawPalette() {
  const q = palQ.value.trim().toLowerCase();
  const hit = (...xs) => !q || xs.some((x) => String(x || '').toLowerCase().includes(q));
  palItems = [];
  for (const t of terms()) {
    const name = t.name || t.title || t.folder || t.terminal;
    if (!hit(name, t.folder, t.terminal, t.space, t.kind)) continue;
    if (t.kind === 'claude') {
      palItems.push({ label: `💬 ${name}`, sub: `chat · ${t.folder || ''}`, run: () => openIn(activePane(), `#/s/${t.terminal}`) });
      palItems.push({ label: `⌨ ${name}`, sub: `terminal · ${t.terminal}`, run: () => openIn(activePane(), `#/t/${t.terminal}`) });
    } else palItems.push({ label: `⌨ ${name}`, sub: `${t.kind} · ${t.terminal}`, run: () => openIn(activePane(), `#/t/${t.terminal}`) });
  }
  for (const a of ACTIONS) if (hit(a.label, a.action)) palItems.push({ label: a.label, k: pretty(a.k), run: () => run(a.action) });
  if (hit('new agent start claude shell')) palItems.push({ label: '＋ New agent…', run: newAgent });
  if (hit('from herdr import tabs')) palItems.push({ label: 'Copy tabs from herdr', run: importHerdr });
  if (hit('sound effects mute audio')) palItems.push({ label: soundOn() ? '🔇 Turn sound effects off' : '🔊 Turn sound effects on', run: () => { setSound(!soundOn()); toast(soundOn() ? 'Sound effects on' : 'Sound effects off'); } });
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  palList.replaceChildren(...palItems.slice(0, 60).map((it, i) => {
    const r = el('div', `pal-item${i === palSel ? ' sel' : ''}`);
    r.append(el('span', '', it.label));
    if (it.sub) r.append(el('span', 's', it.sub));
    if (it.k) r.append(el('span', 'k', it.k));
    r.onclick = () => { pal.close(); it.run(); };
    return r;
  }));
  palList.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
palQ.addEventListener('input', () => { palSel = 0; drawPalette(); });
palQ.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { palSel = Math.min(palSel + 1, palItems.length - 1); drawPalette(); e.preventDefault(); }
  if (e.key === 'ArrowUp') { palSel = Math.max(palSel - 1, 0); drawPalette(); e.preventDefault(); }
  if (e.key === 'Enter') { const it = palItems[palSel]; pal.close(); it?.run(); }
});
pal.addEventListener('click', (e) => { if (e.target === pal) pal.close(); });
pal.addEventListener('close', () => { if (!$('#desk-help').open) setTimeout(() => focusPane(tab().active), 0); });

const help = $('#desk-help');
function openHelp() {
  const list = $('.help-list', help);
  list.replaceChildren();
  const byAction = new Map();
  for (const [k, action, label] of BINDINGS) {
    if (!byAction.has(action)) byAction.set(action, { keys: [], label });
    const it = byAction.get(action); it.keys.push(k); it.label ||= label;
  }
  const seen = new Set();
  for (const [action, it] of byAction) {
    if (!it.label || seen.has(it.label)) continue;
    seen.add(it.label);
    const keys = el('span');
    if (action.startsWith('tab.select')) keys.append(el('kbd', '', 'Ctrl+1…9'), ' ', el('kbd', '', 'Alt+1…9'));
    else it.keys.slice(0, 2).forEach((k, i) => { if (i) keys.append(' '); keys.append(el('kbd', '', pretty(k))); });
    list.append(keys, el('span', '', it.label.replace(' (also alt+1…9)', '')));
  }
  help.showModal();
}
$('.done', help).onclick = () => help.close();
help.addEventListener('click', (e) => { if (e.target === help) help.close(); });

// ---------- actions ----------
function run(action) {
  const [name, arg] = action.split(':');
  switch (name) {
    case 'pane.split': return split(arg);
    case 'pane.close': return closePane();
    case 'pane.zoom': { const t = tab(); t.zoom = !t.zoom; save(); render(); return focusPane(t.active); }
    case 'pane.go': { const n = neighbour(arg); if (n) focusPane(n); return; }
    case 'pane.swap': return swap(arg);
    case 'pane.next': return cycle(1);
    case 'pane.prev': return cycle(-1);
    case 'tab.new': return newTab();
    case 'tab.close': return closeTab();
    case 'tab.next': return selectTab((state.current + 1) % state.tabs.length);
    case 'tab.prev': return selectTab((state.current - 1 + state.tabs.length) % state.tabs.length);
    case 'tab.select': return selectTab(Number(arg) - 1);
    case 'tab.rename': return renameTab();
    case 'layout.switch': return relayout();
    case 'layout.toggle': state.sidebar = !state.sidebar; save(); render(); return;
    case 'app.palette': return openPalette();
    case 'app.help': return openHelp();
  }
}
window.addEventListener('keydown', (e) => {
  if (e.target.closest?.('.desk-tab input')) return;
  const action = actionFor(e);
  if (!action) return;
  e.preventDefault(); e.stopPropagation();
  if (pal.open && action === 'app.palette') return pal.close();
  run(action);
}, true);

$('#desk-side-btn').onclick = () => run('layout.toggle:sidebar');
$('#desk-new-tab').onclick = () => run('tab.new');
$('#desk-layout').onclick = () => run('layout.switch');
$('#desk-palette-btn').onclick = () => run('app.palette');
$('#desk-help-btn').onclick = () => run('app.help');

render();
connect();
setTimeout(() => focusPane(tab().active), 300);
