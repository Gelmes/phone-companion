// App shell: inbox, chat and terminal views, a workspace drawer; hash-routed with View Transitions.
import { createChat } from './chat.js';
import { createPeerlink } from './pl.js';
import { fillApproval } from './approval.js';
import { play, soundOn, setSound } from './sound.js';
import { foldHead, foldStore } from './fold.js';

const $ = (sel) => document.querySelector(sel);
const listEl = $('#list');
const tpl = $('#card');
const CACHE_KEY = 'pc.sessions';

let sessions = [];
const optimistic = new Map(); // approvalId -> 'allow' | 'deny'

// ---------- toast ----------
let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  // A popover, re-shown each time: that puts it above any sheet opened since the last toast.
  try { el.hidePopover(); } catch {}
  try { el.showPopover(); } catch {}
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

// ---------- approvals (optimistic; shared by inbox cards and the chat bar) ----------
async function answer(el, decision) {
  const id = el.dataset.approval;
  if (!id || optimistic.has(id)) return;
  optimistic.set(id, decision);
  navigator.vibrate?.(decision === 'allow' ? 18 : [12, 40, 12]);
  play(decision === 'allow' ? 'allow' : 'deny');
  el.classList.add('answered');
  try {
    const r = await fetch('/api/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, decision }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok) toast(decision === 'allow' ? 'Allowed' : 'Denied');
    else if (r.status === 409) toast('Already answered at the desk');
    else { optimistic.delete(id); el.classList.remove('answered'); toast(body.error || 'Failed'); play('error'); }
  } catch {
    optimistic.delete(id); el.classList.remove('answered'); toast('Offline — not sent'); play('error');
  }
}

const chat = createChat({ toast, onApprove: answer, openTerminal: (t) => go(`#/t/${t}`), openFile: (p, b, l) => openFile(p, b, l) });

// ---------- tabs: Sessions | Peerlink ----------
const pl = createPeerlink({
  toast,
  go: (hash) => go(hash),
  openFile: (p, b, l) => openFile(p, b, l),
  onBadge(c) { plCounts = c; drawPlTabs(); appBadge(c); },
  onMachines() { render(sessions, { animate: false }); drawPlTabs(); if (drawer.classList.contains('open')) renderDrawer(); setTimeout(loadRemote, 0); setTimeout(directPushAll, 0); },
  // A machine paired straight from this phone: its sessions and messages arrive here, not over the server's SSE.
  onSession: (d) => remoteSession(d),
  onTranscript: (d) => remoteTranscript(d),
  pushSetup: (link, o) => { if (!o?.check) pushDone.add(link); return directPush(link, o); },
  onMessage: (m) => { if (m.needs_answer && m.state !== 'answered') play('message'); },
});
// One tab per machine. Alone, its tab is just "Peerlink" or "Crewbell".
let plCounts = {};
// The app icon's badge: everything still open across machines, questions and unread FYIs alike.
function appBadge(c) {
  const n = Object.values(c).reduce((t, x) => t + (x.waiting || 0) + (x.unread || 0), 0);
  if (!('setAppBadge' in navigator)) return;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
function drawPlTabs() {
  const box = $('#pl-tabs');
  const ms = pl.machines();
  box.replaceChildren();
  for (const m of ms) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tab'; b.setAttribute('role', 'tab');
    b.classList.toggle('on', tab === 'pl' && pl.selected() === m.link);
    b.append(ms.length > 1 ? m.label || m.link : m.kind === 'crewbell' ? 'Crewbell' : 'Peerlink');
    const { waiting = 0, unread = 0 } = plCounts[m.link] || {};
    if (waiting || unread) { const n = document.createElement('span'); n.className = `tab-badge${waiting ? '' : ' info'}`; n.textContent = waiting + unread; b.append(n); }
    else if (ms.length > 1 && m.status !== 'active') { const n = document.createElement('span'); n.className = `tab-dot st-${m.status}`; b.append(n); }
    b.addEventListener('click', () => { navigator.vibrate?.(6); showMachine(m.link); });
    box.appendChild(b);
  }
}
function showMachine(id) { pl.show(id); setTab('pl'); }
let tab = (() => { try { return localStorage.getItem('pc.tab') || 'sessions'; } catch { return 'sessions'; } })();
function setTab(t) {
  tab = t;
  try { localStorage.setItem('pc.tab', t); } catch {}
  $('#tab-sessions').classList.toggle('on', t === 'sessions');
  $('#sessions-pane').hidden = t !== 'sessions';
  $('#pl').hidden = t !== 'pl';
  if (t === 'pl') pl.shown(); else pl.hidden();
  drawPlTabs();
  showOnTab();
}
// Keep the current tab fully in view in the tab row (Sessions too: it sits outside #pl-tabs). The first and
// last tabs scroll the row right to its edge, so they never show cut off.
function showOnTab() {
  const nav = $('header .tabs'), on = $('header .tabs .tab.on');
  if (!nav || !on) return;
  const all = [...nav.querySelectorAll('.tab')];
  if (on === all[0]) nav.scrollTo({ left: 0, behavior: 'smooth' });
  else if (on === all[all.length - 1]) nav.scrollTo({ left: nav.scrollWidth, behavior: 'smooth' });
  else on.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
}
$('#tab-sessions').addEventListener('click', () => { navigator.vibrate?.(6); setTab('sessions'); });
setTab(tab);

// Swipe the content sideways to go through the tabs: Sessions, then each machine. The pane follows the
// finger; let go past a third of a thumb's reach (or flick) and the next tab slides in from that side.
// Left alone: the left edge (it opens the side panel), text boxes, anything that scrolls sideways.
// It listens on the whole page, so the empty space under a short (all folded) list swipes too.
(() => {
  const panes = [$('#sessions-pane'), $('#pl')];
  const order = () => ['sessions', ...pl.machines().map((m) => m.link)];
  const at = () => (tab === 'sessions' ? 0 : 1 + Math.max(0, pl.machines().findIndex((m) => m.link === pl.selected())));
  const pane = () => (tab === 'sessions' ? panes[0] : panes[1]);
  const scrollsX = (el, stop) => {
    for (; el && el !== stop; el = el.parentElement) {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
      const o = getComputedStyle(el).overflowX;
      if ((o === 'auto' || o === 'scroll') && el.scrollWidth > el.clientWidth + 2) return true;
    }
    return false;
  };
  let s = null;   // { x, y, t, lock: null | 'x' | 'y', el }
  const inbox = $('#inbox');
  const off = (el) => !inbox.contains(el) || el.closest('.bar, dialog, #drawer, .sheet');
  {
    const p = document;
    p.addEventListener('touchstart', (e) => {
      s = null;
      if (e.touches.length !== 1 || current.view !== 'inbox' || drawer.classList.contains('open') || document.querySelector('dialog[open]')) return;
      const t = e.touches[0];
      const target = e.target === document.body || e.target === document.documentElement ? inbox : e.target;
      if (t.clientX <= 24 || off(target) || scrollsX(target, inbox) || order().length < 2) return;
      s = { x: t.clientX, y: t.clientY, t: Date.now(), lock: null, el: pane() };
    }, { passive: true });
    p.addEventListener('touchmove', (e) => {
      if (!s) return;
      const t = e.touches[0];
      const dx = t.clientX - s.x, dy = t.clientY - s.y;
      if (!s.lock) {
        if (Math.hypot(dx, dy) < 10) return;
        s.lock = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'x' : 'y';
        if (s.lock === 'x') s.el.classList.add('swiping');
      }
      if (s.lock !== 'x') return;
      // Past the first or last tab it only gives a little.
      const i = at(), n = order().length;
      const edge = (dx > 0 && i === 0) || (dx < 0 && i === n - 1);
      s.el.style.transform = `translateX(${edge ? dx / 4 : dx * 0.85}px)`;
      s.el.style.opacity = String(1 - Math.min(0.35, Math.abs(dx) / 900));
    }, { passive: true });
    const end = (e) => {
      if (!s) return;
      const { el, lock } = s;
      const dx = (e.changedTouches?.[0]?.clientX ?? s.x) - s.x;
      const fast = Math.abs(dx) > 40 && Date.now() - s.t < 250;
      s = null;
      el.classList.remove('swiping');
      el.style.transform = ''; el.style.opacity = '';
      if (lock !== 'x' || (Math.abs(dx) < window.innerWidth / 3 && !fast)) return;
      const ids = order(), i = at(), j = i + (dx < 0 ? 1 : -1);
      if (j < 0 || j >= ids.length) return;
      navigator.vibrate?.(6);
      if (ids[j] === 'sessions') setTab('sessions'); else showMachine(ids[j]);
      $('#pl-list').classList.remove('pl-switch');
      const now = pane();
      now.classList.remove('swipe-in-l', 'swipe-in-r'); void now.offsetWidth;
      now.classList.add(dx < 0 ? 'swipe-in-l' : 'swipe-in-r');
    };
    p.addEventListener('touchend', end, { passive: true });
    p.addEventListener('touchcancel', end, { passive: true });
    for (const x of panes) x.addEventListener('animationend', () => x.classList.remove('swipe-in-l', 'swipe-in-r'));
  }
})();

// ---------- inbox rendering ----------
function ago(ms) {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// The pill that names a session's state. Working gets three moving bars; it is rebuilt only when
// the state changes, so a list update doesn't restart the animation.
const STATE_LABEL = { working: 'Working', 'needs-approval': 'Needs you', 'needs-input': 'Your turn', done: 'Done' };
function statePill(el, state) {
  if (el.dataset.s === state) return;
  el.dataset.s = state || '';
  el.replaceChildren();
  if (state === 'working') el.innerHTML = '<span class="bars"><i></i><i></i><i></i></span>';
  if (STATE_LABEL[state]) el.append(STATE_LABEL[state]);
}

function cardFor(s) {
  let el = listEl.querySelector(`[data-terminal="${CSS.escape(s.terminal)}"]`);
  if (!el) {
    el = tpl.content.firstElementChild.cloneNode(true);
    el.dataset.terminal = s.terminal;
    el.style.viewTransitionName = `t-${s.terminal}`;
    el.querySelector('.allow').addEventListener('click', (e) => { e.stopPropagation(); answer(el, 'allow'); });
    el.querySelector('.deny').addEventListener('click', (e) => { e.stopPropagation(); answer(el, 'deny'); });
    el.addEventListener('click', () => go(`#/s/${s.terminal}`));
    el.dataset.pinKey = `local:${s.terminal}`;
  }
  const ans = s.approval && optimistic.get(s.approval.id);
  el.dataset.state = s.state;
  el.dataset.approval = s.approval?.id || '';
  el.classList.toggle('answered', !!ans);
  // Peerlink name first (who is who), then the folder.
  el.querySelector('.folder').textContent = s.name || s.folder || s.terminal;
  const sp = el.querySelector('.space');
  sp.textContent = s.space ? `${s.lead ? '★ ' : ''}${s.space}` : '';
  sp.hidden = !s.space;
  el.querySelector('.branch').textContent = s.branch ? `⎇ ${s.branch}` : '';
  statePill(el.querySelector('.state'), s.state);
  el.querySelector('.when').textContent = ago(s.at);
  el.querySelector('.meta').textContent = [s.name && s.folder, s.where, s.title].filter(Boolean).join(' · ');
  el.querySelector('.msg-preview').textContent = s.lastMessage || '';
  if (s.approval) fillApproval(el.querySelector('.approval'), s.approval, { openTerminal: (t) => go(`#/t/${t}`), toast });
  pinUI(el, `local:${s.terminal}`);
  return el;
}

// Sounds for what changed: a new approval or question anywhere (in a desk pane, only its own
// session's, so several panes don't all chime), and the open chat's agent finishing its turn.
let heard = null; // approval ids already announced (null until the first live list)
function soundsFor(prev, next) {
  const ids = new Set(next.map((s) => s.approval?.id).filter(Boolean));
  if (heard) {
    const fresh = next.some((s) => s.approval && !heard.has(s.approval.id) && !optimistic.has(s.approval.id));
    if (fresh) play('attention');
    else if (chat.address) {
      const was = prev.find((s) => s.terminal === chat.address);
      const now = next.find((s) => s.terminal === chat.address);
      if (was?.state === 'working' && now?.state === 'done' && !now.approval) play('done');
    }
  }
  heard = ids;
}

// This PC's server: 'checking', 'up', or 'down' (off or unreachable: the app runs on its own pairings).
let server = 'checking';
// The server's own list of This PC's sessions: only while it's up and This PC isn't paired from the phone (then that
// pairing is This PC, with the other machines).
const serverList = () => { if (server === 'down') return false; try { return pl.machines().some((m) => m.link === 'local'); } catch { return true; } };   // try: pl may not exist yet at startup
function render(next, { animate = true } = {}) {
  if (animate) soundsFor(sessions, next);
  sessions = next;
  const apply = () => {
    if (sessView === 'active') { listEl.replaceChildren(); $('#empty').hidden = true; drawActive(); return; }
    // With the server off there is no "This PC" list from it (its peerlink pairing, if any, shows below).
    listEl.replaceChildren(...(!serverList() ? [] : grouped('local', 'This PC', next, cardFor, (s) => s.state === 'working', (s) => !!s.approval)));
    $('#empty').hidden = next.length > 0 || !serverList();
  };
  const inboxVisible = !$('#inbox').hidden;
  // A list update moves cards only; never while a page slide is running (it would reuse it), and
  // never under the open drawer: a view transition draws above every layer, drawer included.
  const covered = $('#drawer')?.classList.contains('open');
  if (animate && inboxVisible && !covered && document.startViewTransition && document.visibilityState === 'visible' && !document.documentElement.dataset.nav) document.startViewTransition(apply);
  else apply();
  if (chat.address) chat.update(next.find((s) => s.terminal === chat.address));
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)); } catch {}
}

setInterval(() => {
  for (const s of sessions) {
    const el = listEl.querySelector(`[data-terminal="${CSS.escape(s.terminal)}"] .when`);
    if (el) el.textContent = ago(s.at);
  }
}, 30_000);

// ---------- grouping: machine, then space, each foldable ----------
const folds = foldStore('pc.sessions.folded');
const spaceName = (x) => (x.space && x.space !== 'default' ? x.space : 'No space');
// ---------- pins: sessions kept at the top (Active first; first in their space in By space) ----------
// Kept on this phone: "local:<terminal>" for This PC's server list, "<machine>:<agent id>" for the others.
const pins = new Set((() => { try { return JSON.parse(localStorage.getItem('pc.pins') || '[]'); } catch { return []; } })());
const pinKey = (link, x) => `${link}:${x.terminal || x.id}`;
function pinUI(el, key) {
  const on = pins.has(key);
  el.classList.toggle('pinned', on);
  const b = el.querySelector('.pin');
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Unpin' : 'Pin to the top';
  b.setAttribute('aria-label', b.title);
  b.onclick = (e) => {
    e.stopPropagation();
    navigator.vibrate?.(8);
    if (pins.has(key)) pins.delete(key); else pins.add(key);
    try { localStorage.setItem('pc.pins', JSON.stringify([...pins])); } catch {}
    toast(pins.has(key) ? 'Pinned to the top' : 'Unpinned');
    redrawSessions();
  };
  return el;
}

function grouped(link, label, items, card, isWorking, needsMe) {
  const out = [];
  const count = (list) => ({ total: list.length, working: list.filter(isWorking).length, needs: list.filter(needsMe).length });
  const mk = `m:${link}`;
  const mFolded = folds.has(mk);
  out.push(foldHead({ label, folded: mFolded, level: 'machine', key: mk, ...count(items),
    onToggle: () => { folds.toggle(mk); redrawSessions(); } }));
  if (mFolded) return out;
  const spaces = new Map();
  for (const x of items) { const k = spaceName(x); if (!spaces.has(k)) spaces.set(k, []); spaces.get(k).push(x); }
  // Bigger spaces first; "No space" last.
  const order = [...spaces].sort((a, b) => (a[0] === 'No space') - (b[0] === 'No space') || b[1].length - a[1].length || a[0].localeCompare(b[0]));
  for (const [space, list] of order) {
    const sk = `s:${link}:${space}`;
    const sFolded = folds.has(sk);
    out.push(foldHead({ label: space, folded: sFolded, key: sk, ...count(list),
      onToggle: () => { folds.toggle(sk); redrawSessions(); } }));
    const pinned = list.filter((x) => pins.has(pinKey(link, x)));
    if (!sFolded) for (const x of [...pinned, ...list.filter((x) => !pinned.includes(x))]) out.push(card(x));
  }
  return out;
}
function redrawSessions() { render(sessions, { animate: false }); drawRemote(); }

// ---------- other machines' agents (Sessions tab) ----------
// With peerlink 0.9.144+ there: its running Claude sessions, each with its state and any prompt
// waiting, answered from here (allow/deny, questions). Live through the `pl-session` stream event.
// Older peerlink: only its agent list. A tap opens the agent in its machine's Peerlink tab (no
// transcript or terminal through peerlink yet).
let remote = new Map();   // link -> { label, sessions: Map(id -> row) } | { label, agents: [] }
let remoteBusy = false;
let remoteAgain = false;
async function loadRemote() {
  if (remoteBusy) { remoteAgain = true; return; }
  remoteBusy = true;
  remoteAgain = false;
  try {
    const ms = (pl?.machines?.() || []).filter((m) => m.link !== 'local' && m.status === 'active');
    const next = new Map();
    await Promise.all(ms.map(async (m) => {
      try {
        const r = await pl.call(m.link, 'sessions');
        next.set(m.link, { label: m.label || m.link, sessions: new Map((r.sessions || []).map((x) => [x.id, x])) });
        return;
      } catch {}
      try {
        const p = await pl.call(m.link, 'peers');
        next.set(m.link, { label: m.label || m.link, agents: p.peers || [] });
      } catch {}
    }));
    remote = next;
    drawRemote();
  } finally { remoteBusy = false; if (remoteAgain) setTimeout(loadRemote, 0); }
}
// One session changed on a machine (or ended: {id, gone}).
function remoteSession(d) {
  const m = remote.get(d.link);
  if (!m?.sessions) return;
  if (d.gone) m.sessions.delete(d.id); else m.sessions.set(d.id, d);
  if (!d.gone && chat.remoteKey === `${d.link}/${d.id}`) chat.updateRemote(d, REMOTE_STATE(d));
  const fresh = d.prompt && !heardRemote.has(d.prompt.id);
  if (d.prompt) heardRemote.add(d.prompt.id);
  if (fresh) play('attention');
  drawRemote();
}
const heardRemote = new Set();
// A transcript event from a machine: to the chat, when that session is open.
function remoteTranscript(d) {
  if (!chat.remoteKey) return;
  if ([d.id, d.session, d.sid].some((x) => x && chat.remoteKey === `${d.link}/${x}`)) chat.remoteEvent(d);
}
// A session on another machine, as a chat (peerlink step 3).
function remoteChat(link, id) {
  const m = remote.get(link);
  const label = m?.label || link;
  const path = `sessions/${encodeURIComponent(id)}`;
  return {
    key: `${link}/${id}`, label,
    openFile: (p, line) => openFile(p, null, line, { m: link, s: id }),
    load: (after) => pl.call(link, `${path}/transcript${after != null ? `?after=${encodeURIComponent(after)}` : ''}`),
    // No terminal peerlink can type into there (not herdr or tmux): the text goes as a peerlink message instead,
    // as the Peerlink tab sends it; the agent reads it at its next turn (an idle one starts one).
    type: async (text) => {
      try { return await pl.call(link, `${path}/type`, { text }, 'POST'); } catch (e) {
        if (e.body?.state !== 'no-terminal') throw e;
        const row = remote.get(link)?.sessions?.get(id);
        await pl.call(link, 'send', { to: row?.name || id, text, kind: 'message' }, 'POST');
        return { asMessage: true };
      }
    },
    keys: (keys) => pl.call(link, `${path}/keys`, { keys }, 'POST'),
    // Images (peerlink 0.9.150): saved on that machine, "[Image: <path>]" in the message; shown again by name.
    upload: async (blob) => (await pl.raw(link, 'POST', `${path}/upload`, { body: blob, type: blob.type })).json(),
    image: async (name) => URL.createObjectURL(await (await pl.raw(link, 'GET', `uploads/${encodeURIComponent(name)}`)).blob()),
    prompt: (body) => {
      const row = remote.get(link)?.sessions?.get(id);
      if (!row?.prompt) return Promise.reject(new Error('Nothing to answer now'));
      return pl.call(link, `${path}/prompt`, { prompt_id: row.prompt.id, ...body }, 'POST');
    },
  };
}
// A session's live terminal on another machine. Paired from the phone: a one-use ticket from that machine, then the
// socket straight to it. Through this PC: this server opens it with its own pairing and relays the frames.
// shell: a plain terminal (GET terminals), by its terminal id, not an agent's session.
function remoteTerm(link, id, { shell = false } = {}) {
  const label = remote.get(link)?.label || pl.machines({ all: true }).find((m) => m.link === link)?.label || link;
  const kind = shell ? 'terminals' : 'sessions';
  return {
    label, shell,
    ...(shell ? {} : { commands: () => pl.call(link, `sessions/${encodeURIComponent(id)}/commands`) }),
    async url(mode, cols, rows) {
      if (pl.isDirect(link)) {
        const t = await pl.call(link, `${kind}/${encodeURIComponent(id)}/term/ticket`, { mode }, 'POST');
        const base = pl.machines({ all: true }).find((m) => m.link === link).url.replace(/^http/, 'ws');
        return `${base}${t.path}?ticket=${encodeURIComponent(t.ticket)}&cols=${cols}&rows=${rows}`;
      }
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      return `${proto}://${location.host}/api/plterm/${encodeURIComponent(link)}/${kind}/${encodeURIComponent(id)}?mode=${mode}&cols=${cols}&rows=${rows}`;
    },
  };
}
function openRemoteChat() {
  const { link, id } = current.remote;
  const row = remote.get(link)?.sessions?.get(id) || { id, name: id };
  chat.openRemote(remoteChat(link, id), row, REMOTE_STATE(row));
}
// your_turn (peerlink 0.9.155): its turn ended with an answer and it waits on you, as This PC's "Your turn".
const REMOTE_STATE = (x) => (x.prompt ? 'needs-approval' : x.state === 'waiting' || x.state === 'your_turn' ? 'needs-input' : x.state === 'working' ? 'working' : 'done');

// Answers a prompt on another machine; returns a Response (the question form reads it) or null.
async function answerRemote(link, row, el, body, label) {
  const pid = row.prompt?.id;
  if (!pid || optimistic.has(pid)) return null;
  optimistic.set(pid, label);
  el.classList.add('answered');
  const where = remote.get(link)?.label || 'that machine';
  try {
    const out = await pl.call(link, `sessions/${encodeURIComponent(row.id)}/prompt`, { prompt_id: pid, ...body }, 'POST');
    return new Response(JSON.stringify(out), { status: 200 });
  } catch (e) {
    optimistic.delete(pid); el.classList.remove('answered');
    if (e.status === 409 && e.body?.state === 'answered-elsewhere') toast(`Already answered on ${where}`);
    else if (e.status === 403) toast(`Answering needs the "drive" permission on ${where}: pair again with a drive invite (⋯ in the side panel)`);
    else toast(e.message || 'Failed');
    play('error');
    return new Response(JSON.stringify(e.body || {}), { status: e.status || 502 });
  }
}

function remoteSessionCard(link, x) {
  const el = tpl.content.firstElementChild.cloneNode(true);
  const where = remote.get(link)?.label || link;
  el.dataset.remote = link;
  el.dataset.state = REMOTE_STATE(x);
  el.dataset.approval = x.prompt?.id || '';
  el.classList.toggle('answered', !!(x.prompt && optimistic.has(x.prompt.id)));
  el.querySelector('.folder').textContent = x.name || (x.cwd || '').split(/[\\/]/).pop() || x.id;
  const sp = el.querySelector('.space');
  // peerlink's "default" is no space (its header says so too).
  const named = spaceName(x) !== 'No space';
  sp.textContent = named ? x.space : '';
  sp.hidden = !named;
  el.querySelector('.branch').textContent = x.branch ? `⎇ ${x.branch}` : '';
  statePill(el.querySelector('.state'), REMOTE_STATE(x));
  el.querySelector('.when').textContent = x.last_activity ? ago(x.last_activity * 1000) : '';
  el.querySelector('.meta').textContent = [(x.cwd || '').split(/[\\/]/).pop(), x.place].filter(Boolean).join(' · ');
  // The end of its last answer, as a This PC card shows (peerlink 0.9.155); older ones: its headline.
  el.querySelector('.msg-preview').textContent = x.last_message || x.title || '';
  if (x.prompt) {
    const a = { ...x.prompt, terminal: null, questions: x.prompt.questions || undefined };
    fillApproval(el.querySelector('.approval'), a, {
      toast,
      openTerminal: () => toast(`Answer it at ${where}`),
      submit: async (answers) => (await answerRemote(link, x, el, { answers }, 'answers')) || new Response('{}', { status: 502 }),
    });
    el.querySelector('.allow').addEventListener('click', async (e) => {
      e.stopPropagation(); navigator.vibrate?.(18); play('allow');
      if ((await answerRemote(link, x, el, { decision: 'allow' }, 'allow'))?.ok) toast('Allowed');
    });
    el.querySelector('.deny').addEventListener('click', async (e) => {
      e.stopPropagation(); navigator.vibrate?.([12, 40, 12]); play('deny');
      if ((await answerRemote(link, x, el, { decision: 'deny' }, 'deny'))?.ok) toast('Denied');
    });
  }
  el.addEventListener('click', () => go(`#/r/${encodeURIComponent(link)}/${encodeURIComponent(x.id)}`));
  pinUI(el, pinKey(link, x));
  return el;
}

function remoteCard(link, a) {
  const card = document.createElement('article');
  card.className = 'card pl-agent remote-agent';
  // Sleeping (Crewbell): no process now; a message from here wakes it.
  card.dataset.state = a.busy ? 'working' : a.sleeping ? 'sleeping' : 'idle';
  card.innerHTML = '<div class="row"><span class="dot"></span><strong class="from"></strong><span class="grow"></span><span class="state"><span class="lbl"></span></span></div><p class="pl-sum"></p>';
  card.querySelector('.from').textContent = a.name;
  if (a.busy) card.querySelector('.state').insertAdjacentHTML('afterbegin', '<span class="bars"><i></i><i></i><i></i></span>');
  card.querySelector('.lbl').textContent = a.busy ? 'Working' : a.sleeping ? 'Sleeping' : 'Idle';
  const head = a.headline || a.summary;
  if (head) card.querySelector('.pl-sum').textContent = head; else card.querySelector('.pl-sum').remove();
  card.addEventListener('click', () => { setTab('pl'); pl.openAgent(link, a.id); drawPlTabs(); });
  return card;
}
function drawRemote() {
  // A remote chat opened before its machine's sessions loaded (e.g. after a reload): fill its header now.
  if (current.remote && chat.remoteKey === current.addr) {
    const row = remote.get(current.remote.link)?.sessions?.get(current.remote.id);
    if (row) chat.updateRemote(row, REMOTE_STATE(row));
  }
  const box = $('#remote-list');
  // Keep focus in a half-typed question answer: skip a redraw while one has it.
  if (box.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
  box.replaceChildren();
  if (sessView === 'active') { drawActive(); return; }
  for (const [link, m] of remote) {
    let n;
    if (m.sessions) {
      const list = [...m.sessions.values()].sort((x, y) => (!!y.prompt - !!x.prompt) || ((y.state === 'working') - (x.state === 'working')) || String(x.name).localeCompare(String(y.name)));
      n = list.length;
      box.append(...grouped(link, m.label, list, (x) => remoteSessionCard(link, x), (x) => x.state === 'working', (x) => !!x.prompt));
    } else {
      const list = [...m.agents].sort((x, y) => (y.busy - x.busy) || x.name.localeCompare(y.name));
      n = list.length;
      box.append(...grouped(link, m.label, list, (a) => remoteCard(link, a), (a) => !!a.busy, () => false));
    }
    if (!n && !folds.has(`m:${link}`)) { const p = document.createElement('p'); p.className = 'pl-path'; p.textContent = 'No agents running.'; box.append(p); }
  }
}
// ---------- Active: every machine's agents in one list, most urgent first ----------
// Needs you (a prompt), Your turn, Working, then finished in the last hour; older idle ones fold into a row at the
// end. Each card names its machine. "By space" is the grouped view above. The choice is kept on this phone.
let sessView = (() => { try { return localStorage.getItem('pc.sessions.view') || 'active'; } catch { return 'active'; } })();
let showIdle = false;
const RECENT_MS = 60 * 60_000;
const RANK = { 'needs-approval': 0, 'needs-input': 1, working: 2, done: 3 };
function machineTag(card, label) {
  const t = document.createElement('span');
  t.className = 'space machine';
  t.textContent = label;
  (card.querySelector(".space") || card.querySelector(".from")).after(t);
  return card;
}
function drawActive() {
  const box = $('#active-list');
  if (box.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
  const items = [];
  if (serverList()) {
    for (const s of sessions) items.push({ pin: pins.has(pinKey('local', s)), rank: RANK[s.approval ? 'needs-approval' : s.state] ?? 3, at: s.at || 0, card: () => machineTag(cardFor(s), 'This PC') });
  }
  for (const [link, m] of remote) {
    // A machine with only its agent list (Crewbell): working ranks with working sessions; idle and sleeping ones
    // fold into the idle row unless they did something in the last hour.
    if (!m.sessions) {
      for (const a of m.agents || []) items.push({ pin: pins.has(pinKey(link, a)), rank: a.busy ? 2 : a.sleeping ? 4 : 3, at: (a.last_activity || 0) * 1000, card: () => machineTag(remoteCard(link, a), m.label || link) });
      continue;
    }
    for (const x of m.sessions.values()) {
      items.push({ pin: pins.has(pinKey(link, x)), rank: RANK[REMOTE_STATE(x)] ?? 3, at: (x.last_activity || 0) * 1000, card: () => machineTag(remoteSessionCard(link, x), m.label || link) });
    }
  }
  items.sort((a, b) => b.pin - a.pin || a.rank - b.rank || b.at - a.at);
  const now = Date.now();
  const live = items.filter((i) => i.pin || i.rank < 3 || (i.rank === 3 && now - i.at < RECENT_MS));
  const idle = items.filter((i) => !live.includes(i));
  const out = live.map((i) => i.card());
  if (!items.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'No agents running.'; out.push(p); }
  else if (!live.length && !showIdle) { const p = document.createElement('p'); p.className = 'pl-path active-quiet'; p.textContent = 'Nothing active in the last hour.'; out.push(p); }
  if (idle.length) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip active-idle';
    const word = idle.some((i) => i.rank === 4) ? "idle or sleeping" : "idle";
    b.textContent = showIdle ? `Hide ${idle.length} ${word}` : `${idle.length} more ${word}`;
    b.onclick = () => { showIdle = !showIdle; drawActive(); };
    out.push(b);
    if (showIdle) out.push(...idle.map((i) => i.card()));
  }
  box.replaceChildren(...out);
}
function setSessView(v) {
  sessView = v;
  try { localStorage.setItem('pc.sessions.view', v); } catch {}
  for (const b of $('#sess-view').children) { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-selected', String(b.dataset.v === v)); }
  $('#active-list').hidden = v !== 'active';
  $('#list').hidden = v === 'active';
  $('#remote-list').hidden = v === 'active';
  if (v !== 'active') $('#active-list').replaceChildren();
  render(sessions, { animate: false });
  drawRemote();
}
for (const b of $('#sess-view').children) b.addEventListener('click', () => { if (sessView !== b.dataset.v) { navigator.vibrate?.(8); setSessView(b.dataset.v); } });

setInterval(() => { if (tab === 'sessions' && document.visibilityState === 'visible') loadRemote(); }, 30_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && tab === 'sessions') loadRemote(); });

// ---------- routing ----------
function go(hash) {
  if (location.hash === hash) return;
  if (hash === '' || hash === '#/') { history.back(); return; }
  history.pushState(null, '', hash);
  route();
}

const DEPTH = { inbox: 0, chat: 1, term: 2, diff: 2, file: 3 };
let current = { view: 'inbox', addr: null };

function parseHash() {
  // #/r/<machine>/<agent id>: a session on another machine, as a chat.
  const r = location.hash.match(/^#\/r\/([\w.-]{1,60})\/([\w-]{1,40})$/);
  if (r) return { view: 'chat', addr: `${r[1]}/${r[2]}`, remote: { link: r[1], id: r[2] } };
  // #/rt/<machine>/<agent id>: its live terminal (peerlink 0.9.148).
  const rt = location.hash.match(/^#\/rt\/([\w.-]{1,60})\/([\w-]{1,40})$/);
  if (rt) return { view: 'term', addr: `rt:${rt[1]}/${rt[2]}`, remote: { link: rt[1], id: rt[2] } };
  // #/rts/<machine>/<terminal id>: a plain shell on another machine (peerlink 0.9.148).
  const rts = location.hash.match(/^#\/rts\/([\w.-]{1,60})\/([\w%.@-]{1,120})$/);
  if (rts) { const id = decodeURIComponent(rts[2]); return { view: 'term', addr: `rts:${rts[1]}/${id}`, remote: { link: rts[1], id, shell: true } }; }
  // #/rg/<machine>/<agent id>: its git changes (peerlink 0.9.151).
  const rg = location.hash.match(/^#\/rg\/([\w.-]{1,60})\/([\w-]{1,40})$/);
  if (rg) return { view: 'diff', addr: `rg:${rg[1]}/${rg[2]}`, remote: { link: rg[1], id: rg[2] } };
  const m = location.hash.match(/^#\/(s|t|g|f)\/([A-Za-z0-9_-]+)/);
  if (!m) return { view: 'inbox', addr: null };
  return { view: { s: 'chat', t: 'term', g: 'diff', f: 'file' }[m[1]], addr: m[2] };
}

function termLabel(addr) {
  for (const ws of workspaces) for (const tab of ws.tabs) for (const t of tab.terminals) {
    if (t.terminal === addr) return { label: t.name || t.folder || addr, claude: t.kind === 'claude' };
  }
  const s = sessions.find((x) => x.terminal === addr);
  return { label: s?.folder || addr, claude: !!s };
}

function openCurrent() {
  if (current.view === 'chat' && current.remote) openRemoteChat();
  else if (current.view === 'chat') chat.open(current.addr, sessions.find((s) => s.terminal === current.addr));
  if (current.view === 'term' && current.remote?.shell) {
    const { link, id } = current.remote;
    $('#to-chat').hidden = true;
    const src = remoteTerm(link, id, { shell: true });
    getTerm().then((t) => t.open(current.addr, `Shell · ${src.label}`, src));
  } else if (current.view === 'term' && current.remote) {
    const { link, id } = current.remote;
    const row = remote.get(link)?.sessions?.get(id);
    $('#to-chat').hidden = false;
    getTerm().then((t) => t.open(current.addr, row?.name || id, remoteTerm(link, id)));
  } else if (current.view === 'term') {
    const { label, claude } = termLabel(current.addr);
    $('#to-chat').hidden = !claude;
    getTerm().then((t) => t.open(current.addr, label));
  }
  if (current.view === 'diff' && current.remote) {
    const { link, id } = current.remote;
    const m = remote.get(link);
    const row = m?.sessions?.get(id);
    const label = m?.label || link;
    // This PC's diff takes ?commit=, peerlink's ?sha=.
    const source = {
      label, get: (q) => pl.call(link, `sessions/${encodeURIComponent(id)}/diff${q.replace(/^\?commit=/, '?sha=')}`),
      openFile: (p) => openFile(p, null, null, { m: link, s: id }),
    };
    getDiff().then((d) => d.open(current.addr, { label: `${row?.name || id} · ${label}`, source }));
  } else if (current.view === 'diff') getDiff().then((d) => d.open(current.addr, { label: termLabel(current.addr).label }));
  if (current.view === 'file') getFiles().then((f) => f.open(current.addr));
}

// The file viewer loads on first use; its links come from chat, peerlink and the Changes view.
let filesMod = null;
let filesPromise = null;
function getFiles() {
  filesPromise ||= import('./files.js').then(({ createFiles }) => (filesMod = createFiles({
    toast, go,
    // Another machine's files, through its peerlink (0.9.154): read-only, only folders it lets apps read.
    remote: {
      label: (m) => remote.get(m)?.label || pl.machines({ all: true }).find((x) => x.link === m)?.label || m,
      view: (m, p, s) => pl.call(m, `files?path=${encodeURIComponent(p)}${s ? `&session=${encodeURIComponent(s)}` : ''}`),
      raw: async (m, p, s) => (await pl.raw(m, 'GET', `files/raw?path=${encodeURIComponent(p)}${s ? `&session=${encodeURIComponent(s)}` : ''}`)).blob(),
    },
  })));
  return filesPromise;
}
// Open a file (absolute, or relative to a session's folder) in the viewer.
// on: { m, s } for a file on another machine (its link, and the agent whose folder relative paths start from).
async function openFile(p, base, line, on) {
  const { fileRef } = await import('./files.js');
  go(`#/f/${fileRef(p, base, line, on)}`);
}

// The Changes view loads on first use too.
let diffMod = null;
let diffPromise = null;
function getDiff() {
  diffPromise ||= import('./diff.js').then(({ createDiff }) => (diffMod = createDiff({ toast, openFile: (p, b, l) => openFile(p, b, l) })));
  return diffPromise;
}

// The web UI link needs a tap (a window opened from a notification's message would be blocked).
function allowSheet(m, host) {
  const d = document.createElement('dialog');
  d.className = 'sheet ag-sheet';
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => d.remove());
  const name = m?.label || host;
  d.innerHTML = `<h2></h2><p class="hint-l"></p><div class="sheet-actions"><button type="button" class="chip cancel">Close</button><a class="chip go" target="_blank" rel="noopener">Open its peerlink</a></div>`;
  d.querySelector('h2').textContent = `${name} needs your Allow`;
  d.querySelector('p').textContent = m
    ? `Open ${name}'s peerlink web UI and press Allow in its Inbox, or press OK on that machine's screen.`
    : `Open ${host}'s peerlink web UI and press Allow in its Inbox, or press OK on that machine's screen.`;
  const a = d.querySelector('a');
  if (m) a.href = m.url; else a.remove();
  a.addEventListener('click', () => d.close());
  d.querySelector('button').onclick = () => d.close();
  document.body.append(d);
  d.showModal();
}

function route() {
  if (location.hash === '#/devices') { history.replaceState(null, '', '#/'); openDevices(); }
  // #/pl (this PC) or #/pl/<machine>: that machine's tab (notifications link here).
  // #/at/<host>/<agent or ->: tapped alert from a machine's own peerlink. Its chat, else that machine's tab.
  const at = /^#\/at\/([^/]+)\/([^/]+)$/.exec(location.hash);
  if (at) {
    const host = decodeURIComponent(at[1]).toLowerCase(), agent = decodeURIComponent(at[2]);
    const hostOf = (m) => { try { return new URL(m.url).hostname.toLowerCase().split('.')[0]; } catch { return ''; } };
    // A shown machine first; else a pairing folded into its twin (This PC paired from the phone too).
    const match = (x) => x.link !== 'local' && (hostOf(x) === host || String(x.label || '').toLowerCase() === host);
    const m = pl.machines().find(match) || pl.machines({ all: true }).find((x) => x.status === 'active' && match(x));
    history.replaceState(null, '', '#/');
    if (m && agent !== '-') { go(`#/r/${encodeURIComponent(m.link)}/${encodeURIComponent(agent)}`); return; }
    if (m) showMachine(m.link);
  }
  // #/su/<host>: a "peerlink needs your Allow" alert (0.9.149). Only that machine's web UI can answer it.
  const su = /^#\/su\/([^/]+)$/.exec(location.hash);
  if (su) {
    const host = decodeURIComponent(su[1]).toLowerCase();
    const hostOf = (m) => { try { return new URL(m.url).hostname.toLowerCase().split('.')[0]; } catch { return ''; } };
    const m = pl.machines({ all: true }).find((x) => x.url && /^https:/.test(x.url) && (hostOf(x) === host || String(x.label || '').toLowerCase() === host));
    history.replaceState(null, '', '#/');
    allowSheet(m, host);
  }
  const plm = /^#\/pl(?:\/([^/]+))?$/.exec(location.hash);
  if (plm) { history.replaceState(null, '', '#/'); showMachine(plm[1] ? decodeURIComponent(plm[1]) : 'local'); }
  const next = parseHash();
  if (next.view === current.view && next.addr === current.addr) return;
  const prev = current;
  current = next;
  const swap = () => {
    for (const v of ['inbox', 'chat', 'term', 'diff', 'file']) $(`#${v}`).hidden = v !== next.view;
    if (prev.view === 'file' && next.view !== 'file') filesMod?.close();
    if (prev.view === 'diff' && next.view !== 'diff') diffMod?.close();
    if (prev.view === 'chat' && (next.view !== 'chat' || next.addr !== prev.addr)) chat.close();
    if (prev.view === 'term' && (next.view !== 'term' || next.addr !== prev.addr)) termMod?.close();
    openCurrent();
    renderDrawer();
  };
  if (document.startViewTransition && prev.view !== next.view) {
    // Only this page change slides. Left set, data-nav made every later list update (SSE)
    // slide the whole page, header included.
    const root = document.documentElement;
    root.dataset.nav = DEPTH[next.view] >= DEPTH[prev.view] ? 'forward' : 'back';
    document.startViewTransition(swap).finished.finally(() => { delete root.dataset.nav; });
  } else swap();
}

window.addEventListener('popstate', route);
function goBack() {
  if (history.state === null && history.length <= 1) { history.replaceState(null, '', '#/'); route(); }
  else history.back();
}
$('#back').addEventListener('click', goBack);
$('#term .back').addEventListener('click', goBack);
$('#diff .back').addEventListener('click', goBack);
$('#file .back').addEventListener('click', goBack);
const toDiff = () => {
  if (chat.remoteKey) { const [link, id] = chat.remoteKey.split('/'); go(`#/rg/${encodeURIComponent(link)}/${encodeURIComponent(id)}`); }
  else if (chat.address) go(`#/g/${chat.address}`);
};
$('#to-diff').addEventListener('click', toDiff);
$('#approval-diff').addEventListener('click', toDiff);
$('#to-term').addEventListener('click', () => (chat.remoteKey && !chat.address ? go(`#/rt/${chat.remoteKey}`) : chat.address && go(`#/t/${chat.address}`)));
$('#to-chat').addEventListener('click', () => (current.remote ? go(`#/r/${current.remote.link}/${current.remote.id}`) : current.addr && go(`#/s/${current.addr}`)));
// Agents: start one (drawer), show in herdr / end (⋯ in chat and terminal headers).
const agents = () => import('./agents.js');
const agentOpts = () => ({ toast, onEnded: () => goBack() });
const agentMenuFor = () => {
  if (current.remote) {
    const { link, id } = current.remote;
    const m = remote.get(link);
    const machine = m?.label || link;
    const p = `sessions/${encodeURIComponent(id)}`;
    agents().then((a) => a.agentMenu(id, m?.sessions?.get(id)?.name || id, {
      ...agentOpts(), machine,
      focus: () => pl.call(link, `${p}/focus`, {}, 'POST'),
      stop: () => pl.call(link, `${p}/stop`, {}, 'POST'),
    }));
    return;
  }
  if (!current.addr) return;
  agents().then((m) => m.agentMenu(current.addr, termLabel(current.addr).label, agentOpts()));
};
$('#chat-more').addEventListener('click', agentMenuFor);
$('#term-more').addEventListener('click', agentMenuFor);
// Sound effects on/off (shared with the desk and its panes).
const soundBtn = $('#sound-toggle');
const drawSound = () => { const on = soundOn(); soundBtn.querySelector('.lbl').textContent = on ? 'Sound' : 'Muted'; soundBtn.classList.toggle('on', on); soundBtn.setAttribute('aria-pressed', String(on)); soundBtn.title = on ? 'Sound effects are on: tap to mute' : 'Sound effects are off: tap to turn on'; };
soundBtn.addEventListener('click', () => { setSound(!soundOn()); drawSound(); toast(soundOn() ? 'Sound effects on' : 'Sound effects off'); });
window.addEventListener('storage', (e) => { if (e.key === 'pc.sound') drawSound(); });
drawSound();

$('#open-new-agent').addEventListener('click', () => {
  closeDrawer();
  agents().then((m) => m.openStartSheet({
    toast,
    places: false,
    // Claude: open its chat; it fills in once Claude has written its first lines.
    onStarted: (t, kind) => go(kind === 'claude' ? `#/s/${t}` : `#/t/${t}`),
  }));
});

// xterm.js loads on first use only, so the inbox stays instant.
let termMod = null;
let termPromise = null;
function getTerm() {
  termPromise ||= import('./term.js').then(({ createTerm }) => (termMod = createTerm({ toast })));
  return termPromise;
}

// ---------- workspace drawer ----------
let workspaces = [];
const drawer = $('#drawer');

let groupBy = (() => { try { return localStorage.getItem('pc.drawer.group') || 'herdr'; } catch { return 'herdr'; } })();

// Regroup the herdr tree by peerlink space (spaces -> one flat list each).
function bySpace(list) {
  const spaces = new Map();
  for (const ws of list) for (const tab of ws.tabs) for (const t of tab.terminals) {
    const key = t.space || (t.kind === 'claude' ? 'No space' : 'Shells & other');
    if (!spaces.has(key)) spaces.set(key, []);
    spaces.get(key).push({ ...t, place: [ws.name === 'Headless' ? null : ws.name, tab.tab].filter(Boolean).join(' › ') });
  }
  return [...spaces].map(([name, terminals]) => ({ name, tabs: [{ tab: '', terminals }] }));
}
// Compact: one flat list of agents, then one of shells, no workspaces or tabs.
function compact(list) {
  const all = list.flatMap((ws) => ws.tabs.flatMap((tab) => tab.terminals.map((t) => ({ ...t, place: [ws.name === 'Headless' ? null : ws.name, tab.tab].filter(Boolean).join(' › ') }))));
  return [{ name: 'Agents', tabs: [{ tab: '', terminals: all.filter((t) => t.kind === 'claude') }] },
          { name: 'Shells', tabs: [{ tab: '', terminals: all.filter((t) => t.kind !== 'claude') }] }].filter((g) => g.tabs[0].terminals.length);
}

const GROUP_HINT = {
  herdr: 'As the herdr window shows them: workspace, then tab. “Headless” runs in hc with no herdr pane.',
  space: 'By peerlink space.',
  compact: 'Agents, then shells: one short list per machine.',
};

function renderDrawer() {
  const nav = $('#ws-list');
  nav.replaceChildren();
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const [id, label] of [['herdr', 'Tabs'], ['space', 'Spaces'], ['compact', 'Compact']]) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.classList.toggle('on', groupBy === id);
    b.addEventListener('click', () => { groupBy = id; try { localStorage.setItem('pc.drawer.group', id); } catch {} renderDrawer(); });
    seg.appendChild(b);
  }
  // Peerlink machines: each opens its own tab; new ones are added here.
  const ms = document.createElement('div');
  ms.className = 'ws pl-drawer';
  ms.innerHTML = '<div class="ws-name">Machines</div>';
  const STATUS = { active: 'connected', pending: 'waiting for approval', unpaired: 'not paired', down: 'can’t reach', off: 'switched off', checking: 'checking…' };
  const tabs = new Set(pl.machines().map((m) => m.link));
  // Paired only through this PC's server, which is being retired: ⋯ › Pair from this phone.
  const moving = new Set(pl.toMove().map((m) => m.link));
  if (moving.size) {
    const p = document.createElement('p');
    p.className = 'ws-hint pl-move-hint';
    p.textContent = `${moving.size === 1 ? 'One machine still reaches' : `${moving.size} machines still reach`} this phone through this PC’s server. Tap its ⋯ to pair it from this phone.`;
    ms.appendChild(p);
  }
  for (const m of pl.machines({ all: true })) {
    const b = document.createElement('button');
    b.className = 'ws-term';
    b.classList.toggle('current', tab === 'pl' && pl.selected() === m.link);
    b.innerHTML = '<span class="pl-dot"></span><span class="n"></span><span class="k"></span>';
    b.querySelector('.pl-dot').classList.add(`st-${m.status}`);
    b.querySelector('.n').textContent = m.label || m.link;
    // Paired both ways: say which pairing each row is, and which one the tab uses.
    const twin = !!pl.twinOf(m.link);
    const move = moving.has(m.link);
    b.querySelector('.k').textContent = [m.status === 'down' && m.serverOff ? 'server off' : STATUS[m.status] || m.status || '', twin && (m.direct ? 'from this phone' : 'through this PC'), twin && tabs.has(m.link) && 'tab', move && 'pair from this phone'].filter(Boolean).join(' · ');
    b.classList.toggle('pl-to-move', move);
    b.addEventListener('click', () => { closeDrawer(); if (current.view !== 'inbox') go('#/'); showMachine(m.link); });
    // ⋯: pair again (e.g. for more permissions) or remove it.
    const more = document.createElement('button');
    more.type = 'button'; more.className = 'pl-more-btn'; more.textContent = '⋯';
    more.title = `${m.label || m.link}: pair again or remove`; more.setAttribute('aria-label', more.title);
    more.addEventListener('click', (e) => { e.stopPropagation(); closeDrawer(); pl.machineMenu(m.link); });
    const row = document.createElement('div');
    row.className = 'pl-mrow';
    row.append(b, more);
    ms.appendChild(row);
  }
  const add = document.createElement('button');
  add.type = 'button'; add.className = 'chip pl-add';
  add.textContent = '＋ Add a machine';
  add.addEventListener('click', () => { closeDrawer(); if (current.view !== 'inbox') go('#/'); pl.addMachine(); });
  ms.appendChild(add);
  nav.appendChild(ms);

  // One view switch for every machine below: Tabs (herdr's layout), Spaces, or Compact.
  const others = pl.machines().filter((m) => m.link !== 'local' && m.status === 'active' && !(pl.twinOf(m.link) === 'local' && workspaces.length));
  if (workspaces.length || others.length) {
    nav.appendChild(seg);
    const hint = document.createElement('p');
    hint.className = 'ws-hint'; hint.textContent = GROUP_HINT[groupBy];
    nav.appendChild(hint);
  }
  // This PC's layout (from its server, while it runs).
  if (workspaces.length) {
    const h = document.createElement('div'); h.className = 'ws-machine'; h.textContent = 'This PC';
    nav.appendChild(h);
  }

  for (const ws of groupBy === 'space' ? bySpace(workspaces) : groupBy === 'compact' ? compact(workspaces) : workspaces) {
    const sec = document.createElement('div');
    sec.className = 'ws';
    sec.innerHTML = '<div class="ws-name"></div>';
    sec.firstChild.textContent = ws.name;
    for (const tab of ws.tabs) {
      if (tab.tab) { const h = document.createElement('div'); h.className = 'ws-tab'; h.textContent = `tab ${tab.tab}`; sec.appendChild(h); }
      for (const t of tab.terminals) {
        const b = document.createElement('button');
        b.className = 'ws-term';
        b.dataset.state = t.state || '';
        b.classList.toggle('current', t.terminal === current.addr);
        b.innerHTML = '<span class="dot"></span><span class="n"></span><span class="k"></span>';
        b.querySelector('.n').textContent = t.name || t.title || t.folder || t.terminal;
        const k = b.querySelector('.k');
        k.textContent = groupBy === 'space' ? (t.place || 'headless') : groupBy === 'compact' ? (t.kind === 'claude' ? (t.space || 'claude') : t.kind) : (t.space ? `${t.kind} · ${t.space}` : t.kind);
        k.classList.toggle('claude', t.kind === 'claude');
        if (t.state === 'working') k.insertAdjacentHTML('beforebegin', '<span class="bars" title="Working"><i></i><i></i><i></i></span>');
        // The same conversation open twice (peerlink's roster): a badge that closes the extra one.
        if (t.dups?.length) {
          const d = document.createElement('span');
          d.className = 'dup';
          d.textContent = `${t.dups.length + 1}×`;
          d.title = t.dups.map((x) => x.why || `pid ${x.pid}`).join('; ');
          d.addEventListener('click', async (e) => {
            e.stopPropagation();
            const x = t.dups[0];
            if (!confirm(`${t.name || t.terminal} is open ${t.dups.length + 1} times${x.why ? ` (${x.why})` : ''}. Close the extra Claude process (pid ${x.pid})? The agent itself keeps running.`)) return;
            try {
              const r = await fetch(`/api/sessions/${t.terminal}/close-dup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: x.pid }) });
              const j = await r.json().catch(() => ({}));
              toast(r.ok ? 'Closed the duplicate' : j.error || 'Couldn’t close it');
            } catch (err) { toast(err.message); }
          });
          b.insertBefore(d, k);
        }
        b.addEventListener('click', () => {
          closeDrawer();
          const hash = t.kind === 'claude' ? `#/s/${t.terminal}` : `#/t/${t.terminal}`;
          if (current.view === 'inbox') go(hash); else { history.replaceState(null, '', hash); route(); }
        });
        sec.appendChild(b);
      }
    }
    nav.appendChild(sec);
  }
  // Every other machine: its agents (Sessions' list of it) and its plain shells, each opening as on This PC.
  for (const m of others) {
    const sec = document.createElement('div');
    sec.className = 'ws';
    const h = document.createElement('div'); h.className = 'ws-machine'; h.textContent = m.label || m.link;
    nav.appendChild(h);
    const head = (text, cls = 'ws-name') => { const n = document.createElement('div'); n.className = cls; n.textContent = text; sec.appendChild(n); };
    const agentRow = (x) => {
      const b = document.createElement('button');
      b.className = 'ws-term';
      b.dataset.state = REMOTE_STATE(x);
      b.classList.toggle('current', current.remote?.link === m.link && current.remote?.id === x.id);
      b.innerHTML = '<span class="dot"></span><span class="n"></span><span class="k claude"></span>';
      b.querySelector('.n').textContent = `${pins.has(pinKey(m.link, x)) ? '📌 ' : ''}${x.name || (x.cwd || '').split(/[\\/]/).pop() || x.id}`;
      b.querySelector('.k').textContent = groupBy !== 'space' && x.space && x.space !== 'default' ? x.space : 'claude';
      if (x.state === 'working') b.querySelector('.k').insertAdjacentHTML('beforebegin', '<span class="bars" title="Working"><i></i><i></i><i></i></span>');
      b.addEventListener('click', () => { closeDrawer(); go(`#/r/${encodeURIComponent(m.link)}/${encodeURIComponent(x.id)}`); });
      sec.appendChild(b);
    };
    const shellRow = (t) => {
      const b = document.createElement('button');
      b.className = 'ws-term';
      b.innerHTML = '<span class="dot"></span><span class="n"></span><span class="k"></span>';
      b.querySelector('.n').textContent = t.name || t.id;
      b.querySelector('.k').textContent = [t.kind, (t.cwd || '').split(/[\\/]/).pop()].filter(Boolean).join(' · ');
      b.addEventListener('click', () => { closeDrawer(); go(`#/rts/${encodeURIComponent(m.link)}/${encodeURIComponent(t.id)}`); });
      sec.appendChild(b);
    };
    const rows = [...(remote.get(m.link)?.sessions?.values() || [])]
      .sort((a, b) => pins.has(pinKey(m.link, b)) - pins.has(pinKey(m.link, a)) || (RANK[REMOTE_STATE(a)] ?? 3) - (RANK[REMOTE_STATE(b)] ?? 3) || String(a.name).localeCompare(String(b.name)));
    const sh = drawerShells.get(m.link) || [];
    let agents = rows, shells = sh;
    // Tabs: herdr's workspaces and tabs, as its peerlink (0.9.158+) sends them. A tab lists hc addresses: an agent's
    // session carries its terminal, a shell is a terminal. Whatever no tab holds is listed after, as in Compact.
    const lay = groupBy === 'herdr' ? drawerLayout.get(m.link) : null;
    if (lay?.length) {
      const byTerm = new Map(rows.filter((x) => x.terminal).map((x) => [x.terminal, x]));
      const termById = new Map((drawerTerms.get(m.link) || []).map((t) => [t.id, t]));
      const byAgent = new Map(rows.map((x) => [x.id, x]));
      const shellById = new Map(sh.map((t) => [t.id, t]));
      const shown = new Set();
      for (const ws of lay) {
        const tabsWith = (ws.tabs || []).filter((tb) => (tb.terminals || []).length);
        if (!tabsWith.length) continue;
        head(ws.name || ws.id);
        for (const tb of tabsWith) {
          head(`tab ${tb.name || tb.id}`, 'ws-tab');
          for (const addr of tb.terminals) {
            const x = byTerm.get(addr) || byAgent.get(termById.get(addr)?.agent);
            if (x) { if (!shown.has(x)) { agentRow(x); shown.add(x); } continue; }
            const t = shellById.get(addr);
            if (t && !shown.has(t)) { shellRow(t); shown.add(t); }
          }
        }
      }
      agents = rows.filter((x) => !shown.has(x));
      shells = sh.filter((t) => !shown.has(t));
      if (agents.length || shells.length) head('Not in a herdr tab', 'ws-tab');
    }
    // Spaces: a heading per peerlink space. Compact (and Tabs without herdr's layout): one Agents list, then Shells.
    const spaceOf = (x) => (x.space && x.space !== 'default' ? x.space : 'No space');
    if (groupBy === 'space') agents = [...agents].sort((a, b) => spaceOf(a).localeCompare(spaceOf(b)));
    let lastHead = null;
    for (const x of agents) {
      const hd = groupBy === 'space' ? spaceOf(x) : 'Agents';
      if (hd !== lastHead) { head(hd); lastHead = hd; }
      agentRow(x);
    }
    if (shells.length) head('Shells');
    for (const t of shells) shellRow(t);
    if (!rows.length && !sh.length) { const p = document.createElement('p'); p.className = 'ws-hint'; p.textContent = 'No agents or shells running.'; sec.appendChild(p); }
    nav.appendChild(sec);
  }
}

// Other machines' plain shells for the side panel: fetched as it opens (their agents come from Sessions' list).
const drawerShells = new Map(), drawerTerms = new Map(), drawerLayout = new Map();
function loadDrawerShells() {
  for (const m of pl.machines()) {
    if (m.link === 'local' || m.status !== 'active') continue;
    pl.call(m.link, 'terminals').then((r) => {
      drawerTerms.set(m.link, r.terminals || []);
      drawerLayout.set(m.link, Array.isArray(r.layout) ? r.layout : null);   // herdr's spaces and tabs (peerlink 0.9.158+)
      drawerShells.set(m.link, (r.terminals || []).filter((t) => t.kind !== 'claude' && !t.agent));
      if (drawer.classList.contains('open')) renderDrawer();
    }, () => {});
  }
}
function openDrawer() { fetch('/api/workspaces').catch(() => {}); loadDrawerShells(); loadRemote(); renderDrawer(); drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); navigator.vibrate?.(6); }
function closeDrawer() { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); }
$('#menu').addEventListener('click', openDrawer);
$('#drawer-close').addEventListener('click', closeDrawer);
drawer.addEventListener('click', (e) => { if (e.target === drawer) closeDrawer(); });

// Edge swipe from the left opens it (inbox and chat; the terminal keeps its own gestures).
(() => {
  const panel = $('.drawer-panel');
  let sx = null; let w = 0; let opening = false;
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    if (current.view === 'term') return;
    opening = !drawer.classList.contains('open');
    if (opening && t.clientX > 24) return;
    if (!opening && !panel.contains(e.target) && e.target !== drawer) return;
    sx = t.clientX; w = panel.offsetWidth;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (sx === null) return;
    const dx = e.touches[0].clientX - sx;
    const x = opening ? Math.min(0, dx - w) : Math.min(0, dx);
    if (Math.abs(dx) < 8) return;
    drawer.classList.add('open', 'dragging');
    panel.style.transform = `translateX(${x}px)`;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx;
    drawer.classList.remove('dragging');
    panel.style.transform = '';
    if (opening) { if (dx > w * 0.3) openDrawer(); else closeDrawer(); }
    else if (dx < -w * 0.3) closeDrawer(); else openDrawer();
    sx = null;
  });
})();

// ---------- devices ----------
const devSheet = $('#devices-sheet');

function devRow(d) {
  const el = document.createElement('div');
  el.className = 'dev' + (d.approved ? '' : ' pending');
  el.innerHTML = '<div class="info"><div class="name"><span class="l"></span><span class="code"></span><span class="me"></span></div><div class="sub"></div></div>';
  el.querySelector('.l').textContent = d.label;
  el.querySelector('.code').textContent = d.code;
  el.querySelector('.me').textContent = d.current ? 'this device' : '';
  const since = (iso) => { const a = ago(Date.parse(iso)); return a === 'now' ? 'just now' : `${a} ago`; };
  el.querySelector('.sub').textContent = d.approved
    ? `Last used ${d.lastSeen ? since(d.lastSeen) : 'not since this update'} · paired ${new Date(d.created).toLocaleDateString()}`
    : `Wants to pair · ${since(d.created)}`;
  const act = (cls, text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = `chip ${cls}`; b.textContent = text; b.onclick = fn; el.appendChild(b); };
  if (!d.approved) act('approve', 'Approve', () => devAction(`/api/devices/${d.id}/approve`, 'POST', 'Approved'));
  act('revoke', d.approved ? 'Revoke' : 'Ignore', () => {
    if (d.current && !confirm('Revoke this device? You will need another approved device to get back in.')) return;
    devAction(`/api/devices/${d.id}`, 'DELETE', d.approved ? 'Revoked' : 'Removed');
  });
  return el;
}

async function devAction(url, method, done) {
  navigator.vibrate?.(10);
  const r = await fetch(url, { method }).catch(() => null);
  if (!r?.ok) return toast('Failed');
  const body = await r.json().catch(() => ({}));
  toast(done);
  if (body.self) return location.reload();
  loadDevices();
}

async function loadDevices() {
  const list = $('#dev-list');
  const r = await fetch('/api/devices').catch(() => null);
  if (!r?.ok) { list.textContent = 'Could not load devices.'; return; }
  list.replaceChildren(...(await r.json()).map(devRow));
}

function openDevices() { closeDrawer(); loadDevices(); if (!devSheet.open) devSheet.showModal(); }
$('#open-devices').addEventListener('click', openDevices);
let usageMod = null;
$('#open-usage').addEventListener('click', async () => {
  closeDrawer();
  usageMod ||= (await import('./usage.js')).createUsage({
    toast,
    // Other machines: the ones with a tab (one per machine even when paired both ways), connected.
    machines: () => pl.machines().filter((m) => m.link !== 'local' && m.status === 'active'),
    fetch: (link) => pl.call(link, 'usage'),
  });
  usageMod.open();
});
devSheet.querySelector('.done').addEventListener('click', () => devSheet.close());
devSheet.querySelector('.prune').addEventListener('click', async () => {
  const r = await fetch('/api/devices/prune', { method: 'POST' }).then((x) => x.json()).catch(() => null);
  toast(r ? `Removed ${r.removed} unused` : 'Failed');
  loadDevices();
});

// ---------- version: what the server runs vs. what this phone loaded ----------
function showVersion(st) {
  if (!st.version) return;
  const server = `${st.version}${st.commit ? ` · ${st.commit}` : ''}`;
  const app = document.querySelector('meta[name="pc-build"]')?.content || '';
  const el = $('#app-version');
  el.onclick = null; el.classList.remove('stale');
  if (!app || app.startsWith('%%') || app === server) { el.textContent = `v${server}`; return; }
  // The phone is still on cached files from an older build: say so, and offer a reload.
  el.textContent = `server v${server} · app v${app} — tap to update`;
  el.classList.add('stale');
  el.onclick = async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => {});
    location.reload();
  };
}

// ---------- pairing (this browser is not approved yet) ----------
function showPairing(code) {
  const p = $('#pairing');
  p.querySelector('.pair-code').textContent = code;
  p.querySelector('.pc').textContent = code;
  p.hidden = false;
  const poll = setInterval(async () => {
    const r = await fetch('/api/state').catch(() => null);
    if (r?.ok) { clearInterval(poll); location.reload(); }
    else if (r?.status === 403) {
      const b = await r.json().catch(() => ({}));
      // Ignored/expired: the next page load asks again with a new code.
      if (b.error !== 'pending') { clearInterval(poll); location.reload(); }
      else if (b.code !== code) { p.querySelector('.pair-code').textContent = b.code; p.querySelector('.pc').textContent = b.code; code = b.code; }
    }
  }, 3000);
}

// ---------- live connection ----------
let stopLive = null;   // closes the current stream and drops its listeners (a new connect replaces it)
function connect() {
  stopLive?.();
  const es = new EventSource('/api/events');
  es.addEventListener('sessions', (e) => render(JSON.parse(e.data)));
  es.addEventListener('workspaces', (e) => { workspaces = JSON.parse(e.data); renderDrawer(); });
  es.addEventListener('pl-links', (e) => pl.setLinks(JSON.parse(e.data)));
  es.addEventListener('pl-status', (e) => pl.setStatus(JSON.parse(e.data)));
  es.addEventListener('pl-message', (e) => {
    const m = JSON.parse(e.data);
    if (m.needs_answer && m.state !== 'answered') play('message');
    pl.addMessage(m);
  });
  es.addEventListener('pl-update', (e) => pl.update(JSON.parse(e.data)));
  es.addEventListener('pl-session', (e) => remoteSession(JSON.parse(e.data)));
  es.addEventListener('pl-transcript', (e) => remoteTranscript(JSON.parse(e.data)));
  es.addEventListener('pl-inbox', (e) => pl.setInbox(JSON.parse(e.data)));
  // (Re)connected: catch up on peerlink messages that arrived while we were away.
  es.onopen = () => { $('#conn').classList.add('live'); if (server === 'down') loadState(); pl.load(); };
  es.onerror = () => {
    $('#conn').classList.remove('live');
    // The stream dropped: is the server gone (stopped, or the proxy answering for it)? Then run without it.
    if (server === 'up') fetch('/api/state').then((r) => { if (r.status >= 500) serverDown(); }, () => serverDown());
  };
  // Battery: no sockets while hidden; push wakes us instead. Leaving also detaches the
  // terminal, so the desk gets its size back.
  let back = null;
  const onVis = () => {
    if (document.visibilityState !== 'hidden') return;
    es.close(); chat.close(); termMod?.close();
    $('#conn').classList.remove('live');
    document.removeEventListener('visibilitychange', onVis);
    back = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', back);
      connect();
      openCurrent();
      if (server === 'down') loadState();   // maybe it's back
    };
    document.addEventListener('visibilitychange', back);
  };
  document.addEventListener('visibilitychange', onVis);
  stopLive = () => {
    es.close();
    document.removeEventListener('visibilitychange', onVis);
    if (back) document.removeEventListener('visibilitychange', back);
  };
}
// While the server is off: look for it every 15 s (an error answer ends a browser's own stream retries).
let downTimer = null;

// ---------- push ----------
function b64ToBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

// Machines paired from this phone push to it themselves (peerlink 0.9.147): they sign with the same key pair as
// this server, so the phone's one subscription works for all. The pair is kept on the phone, so it can be handed
// to a machine even with the server off. A machine that pushes itself has its server pairing's pushes turned off.
const pushDone = new Set();
async function vapidPair() {
  try { const v = JSON.parse(localStorage.getItem('pc.vapid') || 'null'); if (v?.privateKey) return v; } catch {}
  let r;
  try { r = await fetch('/api/push/vapid'); } catch { return null; }   // offline: try again later, don't make a new key
  const v = r.ok ? await r.json().catch(() => null) : null;
  if (v?.privateKey) { try { localStorage.setItem('pc.vapid', JSON.stringify(v)); } catch {} return v; }
  // No phone-companion server on this origin (a Crewbell hub or a static host serves the app): the phone makes
  // its own key pair and hands it to every machine that sends it alerts. A 5xx is a server that's down: wait for it.
  if (r.status >= 500) return null;
  return makeVapidPair();
}
const bytesToB64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function makeVapidPair() {
  try {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const pub = await crypto.subtle.exportKey('raw', kp.publicKey);
    const { d } = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const v = { publicKey: bytesToB64u(pub), privateKey: d, source: 'phone' };
    localStorage.setItem('pc.vapid', JSON.stringify(v));
    return v;
  } catch { return null; }
}
// A Crewbell hub sends alerts with this phone's key once the owner allows the key on the hub (its web page's Inbox).
async function crewPush(link, label, sub, { check, fail }) {
  const v = await vapidPair();
  if (!v) return fail('This phone has no alert key yet: open the app again in a moment.');
  const subKey = sub.options?.applicationServerKey ? bytesToB64u(sub.options.applicationServerKey) : '';
  if (subKey && subKey !== v.publicKey) return fail('This phone’s alert subscription uses another key: turn alerts off and on with the bell, then try again.', false);
  let k = await pl.call(link, 'push/key');
  if (k.publicKey !== v.publicKey) {
    if (check) return fail(k.pending ? `Waiting for your OK on ${label}: Allow it in the hub’s Inbox.` : `Not set up: ${label} doesn’t send alerts to this phone yet.`);
    await pl.call(link, 'push/key', v, 'POST');
    toast(`Allow this phone’s alert key on ${label}: Inbox, in the hub’s web page on that PC`);
    const until = Date.now() + 180_000;
    while (Date.now() < until && k.publicKey !== v.publicKey) {
      await new Promise((r) => setTimeout(r, 5000));
      k = await pl.call(link, 'push/key').catch(() => k);
    }
    if (k.publicKey !== v.publicKey) return fail(`${label} hasn’t allowed this phone’s alert key yet: Allow it in the hub’s Inbox, then set up alerts again.`);
  }
  await pl.call(link, 'push/subscribe', { subscription: sub.toJSON() }, 'POST');
  toast(`${label} now sends alerts to this phone`);
  return { text: `${label} sends alerts to this phone itself.`, canSetUp: false, sends: true };
}
// Returns { text, canSetUp, sends } for the machine's ⋯ menu; check: only report, change nothing.
async function directPush(link, { check = false } = {}) {
  const label = pl.machines({ all: true }).find((m) => m.link === link)?.label || link;
  const fail = (text, canSetUp = true) => ({ text, canSetUp, sends: false });
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return fail('This browser can’t receive alerts.', false);
  if (Notification.permission !== 'granted') return fail('Alerts are off on this phone: turn them on with the bell at the top first.', false);
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 5000))]);
  if (!reg) return fail('The app’s background worker isn’t running: close and reopen the app.', true);
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return fail('This phone has no alert subscription yet: tap the bell at the top.', false);
  if (pl.machines({ all: true }).find((m) => m.link === link)?.kind === 'crewbell') return crewPush(link, label, sub, { check, fail });
  const twin = pl.twinOf(link);
  const selfPush = (on) => { if (twin) fetch(`/api/pl/links/${encodeURIComponent(twin)}/selfpush`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) }).catch(() => {}); };
  const me = await pl.call(link, 'me');
  const granted = (me.grants || []).includes('push');   // paired with "May send alerts to this phone" (0.9.149)
  if (!me.push) return fail(`${label}’s peerlink is too old to send alerts itself (needs 0.9.147).`, false);
  if (me.push.sends && me.push.key_ok && me.push.subscribed) { selfPush(true); return { text: `${label} sends alerts to this phone itself.`, canSetUp: false, sends: true }; }
  const k = await pl.call(link, 'push/key');
  if (!k.can_send) { selfPush(false); return fail(`${label} can’t send alerts itself (its Python lacks “cryptography”)${twin ? '; this PC sends them for it' : ''}.`, false); }
  const v = await vapidPair();
  if (!v) return fail('Couldn’t get the alert key from this PC’s server: open the app while the server is up.');
  if (check) return fail(k.publicKey === v.publicKey ? `${label} has the key; this phone isn’t subscribed yet.` : `Not set up: ${label} doesn’t send alerts to this phone yet.`);
  if (k.publicKey !== v.publicKey) {
    if (!granted || k.publicKey) toast(`Allow it on ${label}: press OK on its screen, or Allow in its peerlink web UI (Inbox)`);
    try { await pl.call(link, 'push/key', v, 'POST'); }
    // peerlink says why: Cancel, nobody answered, another question already showing, no screen to ask on.
    catch (e) { return fail(e.body?.step_up ? `${label} didn’t allow it — ${e.message.replace(/^not allowed on this machine's screen \((.*)\)$/, '$1')}. It asks on ${label}’s own desktop and in its peerlink web UI Inbox (Allow on this machine), for 2 minutes.` : `${label}: ${e.message}`); }
  }
  const r = await pl.call(link, 'push/subscribe', { subscription: sub.toJSON() }, 'POST');
  selfPush(!!r.sends);
  if (r.sends) toast(`${label} now sends alerts to this phone itself`);
  return r.sends ? { text: `${label} sends alerts to this phone itself.`, canSetUp: false, sends: true } : fail(`${label} took the subscription but isn’t sending (${r.why || 'no reason given'}).`);
}
// "Waiting idle" and "Every finished turn": each machine paired from this phone sends them only if asked (peerlink
// 0.9.156, push/prefs). Off asks for none; Quiet and Buzz ask, and the service worker applies the level.
function turnPrefs(link, p = localPrefs()) {
  return pl.call(link, 'push/prefs', { your_turn: p.idle !== 'off', done: p.done !== 'off' }, 'POST')
    .catch((e) => console.warn('[push] prefs', link, e.status === 404 ? 'peerlink older than 0.9.156' : e.message));
}
function turnPrefsAll(p) {
  for (const m of pl.machines({ all: true })) if (pl.isDirect(m.link) && m.status === 'active') turnPrefs(m.link, p);
}
async function directPushAll() {
  for (const m of pl.machines({ all: true })) {
    if (!pl.isDirect(m.link) || m.status !== 'active' || pushDone.has(m.link)) continue;
    pushDone.add(m.link);   // once per app start; a failure tries again next time
    turnPrefs(m.link);
    directPush(m.link).then((r) => console.log('[push]', m.link, r.text), (e) => console.warn('[push] direct', m.link, e.message));
  }
}

// Notifications: per kind of alert, Buzz / Quiet / Off (kept by this PC's server, which sends them).
const NOTIFY_ROWS = [
  ['needs', 'Agent needs you', 'A permission, a question or a plan to approve'],
  ['inbox', 'Inbox', 'Questions, tasks and approvals waiting for you in peerlink'],
  ['idle', 'Waiting idle', 'An agent finished and has sat a minute waiting'],
  ['done', 'Every finished turn', 'Each time any agent ends a turn'],
];
// Kept on this phone too (localStorage, and IndexedDB for the service worker, which applies them to alerts from each
// machine's own peerlink). This PC's server, while it runs, gets them for the alerts it sends.
const NOTIFY_DEFAULTS = { needs: 'buzz', inbox: 'buzz', idle: 'off', done: 'off' };
const localPrefs = () => { try { return { ...NOTIFY_DEFAULTS, ...JSON.parse(localStorage.getItem('pc.notify') || '{}') }; } catch { return { ...NOTIFY_DEFAULTS }; } };
function keepPrefs(p) {
  try { localStorage.setItem('pc.notify', JSON.stringify(p)); } catch {}
  try {
    const req = indexedDB.open('pc', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => { const db = req.result; const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(p, 'notify'); tx.oncomplete = () => db.close(); };
  } catch {}
}
async function notifySheet() {
  const d = $('#notify-sheet');
  const rows = $('#notify-rows');
  let prefs = localPrefs();
  // The server's copy wins while it runs (set from another phone, say); none: this phone's.
  try { const r = await fetch('/api/notify-prefs'); if (r.ok) { prefs = { ...prefs, ...(await r.json()) }; keepPrefs(prefs); } } catch {}
  const draw = () => rows.replaceChildren(...NOTIFY_ROWS.map(([k, label, hint]) => {
    const row = document.createElement('div'); row.className = 'notify-row';
    const txt = document.createElement('div'); txt.className = 'notify-txt';
    const b = document.createElement('b'); b.textContent = label;
    const h = document.createElement('span'); h.textContent = hint;
    txt.append(b, h);
    const seg = document.createElement('div'); seg.className = 'seg';
    for (const [v, name] of [['buzz', 'Buzz'], ['quiet', 'Quiet'], ['off', 'Off']]) {
      const o = document.createElement('button'); o.type = 'button'; o.textContent = name;
      o.classList.toggle('on', prefs[k] === v); o.setAttribute('aria-pressed', String(prefs[k] === v));
      o.onclick = async () => {
        navigator.vibrate?.(8);
        prefs = { ...prefs, [k]: v }; draw();
        keepPrefs(prefs);
        if (k === 'idle' || k === 'done') turnPrefsAll(prefs);
        if (server !== 'down') fetch('/api/notify-prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [k]: v }) }).catch(() => {});
      };
      seg.append(o);
    }
    row.append(txt, seg);
    return row;
  }));
  draw();
  d.querySelector('.test').onclick = async () => {
    // From this PC's server while it runs; else each paired machine's peerlink sends one (push/test).
    try { const r = await fetch('/api/test-push', { method: 'POST' }); if (r.ok) { toast(`Sent to ${(await r.json()).sent} device(s)`); return; } } catch {}
    const ms = pl.machines({ all: true }).filter((m) => pl.isDirect(m.link) && m.status === 'active');
    const ok = (await Promise.all(ms.map((m) => pl.call(m.link, 'push/test', {}, 'POST').then(() => m.label, () => null)))).filter(Boolean);
    toast(ok.length ? `Test sent from ${ok.join(', ')}` : 'No machine could send a test');
  };
  d.querySelector('.done').onclick = () => d.close();
  d.showModal();
}

async function setupPush(vapidKey) {
  const btn = $('#push');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const subscribe = async () => {
    const sub = existing || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(vapidKey) });
    await fetch('/api/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub) });
    return sub;
  };
  if (Notification.permission === 'granted') {
    btn.hidden = false;
    btn.classList.add('on');
    btn.setAttribute('aria-label', 'Notification settings'); btn.title = 'Notification settings';
    btn.onclick = () => { navigator.vibrate?.(10); notifySheet(); };
    await subscribe();
  } else if (Notification.permission !== 'denied') {
    btn.hidden = false;
    btn.onclick = async () => {
      if (await Notification.requestPermission() === 'granted') { await subscribe(); toast('Alerts on'); setupPush(vapidKey); pushDone.clear(); directPushAll(); }
    };
  }
}

// ---------- boot ----------
try {
  const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
  if (cached) render(cached, { animate: false });
} catch {}

if ('serviceWorker' in navigator) {
  // A new version took over: reload once so the shell and its modules match.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('/sw.js');
}
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'approval-result') toast(e.data.text);
  if (e.data?.type === 'navigate' && e.data.hash) go(e.data.hash);
});

// The server is off (or the tailnet proxy answers for it): run on the phone's own pairings. Alerts keep coming
// from each machine's peerlink; the bell uses the alert key this phone keeps.
function serverDown() {
  if (server === 'down') return;
  server = 'down';
  clearInterval(downTimer);
  downTimer = setInterval(() => { if (document.visibilityState === 'visible') loadState(); }, 15_000);
  render([], { animate: false });
  pl.setStatus({ link: 'local', status: 'down', serverOff: true });
  vapidPair().then((v) => v?.publicKey && setupPush(v.publicKey)).catch(() => {});
  const own = pl.machines().filter((m) => m.link !== 'local');
  toast(own.length ? 'This PC’s server is off: showing the machines this phone pairs with itself' : 'Offline: this PC’s server isn’t reachable');
}
// (Re)load from the server: on start, and when its stream comes back after being off.
function loadState() {
  return fetch('/api/state').then(async (r) => {
    if (r.status >= 500 || r.status === 404) return serverDown();   // the proxy in front of a stopped server, or no server here
    const st = await r.json().catch(() => null);
    if (!st) return serverDown();   // not our server's JSON: a static host, or a Crewbell hub serving the app
    if (r.status === 403 && st.error === 'pending') return showPairing(st.code);
    if (r.status === 403) return serverDown();   // a Crewbell hub serving the app refuses /api/*: no server here
    // No device cookie at all (page came from the cache): ask for one, then start over, once.
    if (r.status === 401) {
      let tried = false; try { tried = sessionStorage.getItem('pc.pair') === '1'; sessionStorage.setItem('pc.pair', '1'); } catch {}
      if (!tried) { await fetch('/', { headers: { 'X-PC-Pair': '1' }, cache: 'no-store' }); return location.reload(); }
      return toast('Not paired: reload the page');
    }
    try { sessionStorage.removeItem('pc.pair'); } catch {}
    const was = server;
    server = 'up';
    showVersion(st);
    render(st.sessions || [], { animate: false });
    setupPush(st.vapidKey);
    if (was === 'down') {
      clearInterval(downTimer); downTimer = null;
      pl.setStatus({ link: 'local', status: 'checking', serverOff: false });   // its stream sends the real status next
      toast('This PC’s server is back');
      connect();   // its stream ended on the error; a new one brings This PC's peerlink status (and the tab) back
    }
  }).catch(() => serverDown());
}
keepPrefs(localPrefs());
// The server's copy wins while it runs (the sheet keeps both in step).
fetch('/api/notify-prefs').then((r) => (r.ok ? r.json() : null)).then((p) => { if (p) { keepPrefs({ ...localPrefs(), ...p }); } }).catch(() => {});
setSessView(sessView);   // here: it draws, which needs everything above
route();
loadState();
connect();
