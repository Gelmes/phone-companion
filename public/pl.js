// Peerlink tab: every message agents send you, each marked "needs answer" or "info",
// plus what waits on him (approvals, tasks). Answers go through the server, which talks to the
// peerlink daemon as a paired app.
//
// Several machines: the server keeps one paired connection per peerlink daemon ("link": 'local'
// is this PC). Needs me and All merge every machine (cards name theirs); Agents and Tasks show
// the machine picked in the row above them, where machines are also added.
import { md, linkPaths } from './md.js';
import { linkRefs } from './refs.js';
import { addCodeTools } from './cmds.js';
import { createPlAgents } from './pl-agents.js';
import { scanQR } from './qr.js';
import { createDirect, isDirectUrl } from './direct.js';

const $ = (sel, root = document) => root.querySelector(sel);

function ago(sec) {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const STATE_LABEL = {
  open: 'Needs answer', answered: 'Answered', dismissed: 'Dismissed', settled: 'Settled',
  unread: 'New', read: 'Read',
};

const LOCAL = 'local';
const keyOf = (m) => `${m.link || LOCAL}:${m.id}`;
const pre = (link) => (link && link !== LOCAL ? `@${encodeURIComponent(link)}/` : '');

export function createPeerlink({ toast, onBadge, onMachines, onSession, onTranscript, onMessage, go, openFile, pushSetup }) {
  // Relative paths in an agent's message are relative to that agent's folder.
  const openFrom = (m) => (p, line) => openFile?.(/^([A-Za-z]:[\\/]|~|\/)/.test(p) || !m.from_cwd ? p : `${m.from_cwd}\\${p}`, null, line);
  const root = $('#pl');
  const list = $('#pl-list');
  const links = new Map([[LOCAL, { link: LOCAL, label: 'This PC', status: 'checking' }]]);
  const isActive = (id) => links.get(id)?.status === 'active';
  let sel = (() => { try { return localStorage.getItem('pc.pl.link') || LOCAL; } catch { return LOCAL; } })();
  let messages = new Map();   // "link:id" -> message (with .link)
  let inbox = [];             // items, each with .link
  let filter = (() => { try { return localStorage.getItem('pc.pl.filter') || 'all'; } catch { return 'all'; } })();
  const loaded = new Set();   // links whose messages are loaded
  const busy = new Set();     // message keys with an answer in flight
  const labelOf = (id) => links.get(id || LOCAL)?.label || id;
  const mine = (x) => (x.link || LOCAL) === sel;   // each machine has its own tab

  // Machines this phone paired with itself (direct.js): called straight, no server in between.
  const direct = createDirect({
    onStatus: (i) => setStatus(i),
    onEvent: (id, event, d) => {
      if (event === 'message') { addMessage({ ...d, link: id }); onMessage?.({ ...d, link: id }); }
      else if (event === 'update') update({ ...d, link: id });
      else if (event === 'inbox') setInbox({ link: id, items: d.items || d });
      else if (event === 'session') onSession?.({ ...d, link: id });
      else if (event === 'transcript') onTranscript?.({ ...d, link: id });
    },
    onList: () => syncDirect(),
  });
  function syncDirect() {
    const now = new Set(direct.list().map((i) => i.link));
    for (const id of [...links.keys()]) if (links.get(id).direct && !now.has(id)) { links.delete(id); dropLink(id, true); }
    for (const i of direct.list()) links.set(i.link, { ...links.get(i.link), ...i });
    fixSel();
    onMachines?.();
    render();
  }

  // A direct machine's calls: the same paths peerlink's /api/client has, plus what the server did here.
  async function directApi(path, body, method, link) {
    if (path === 'pair') {
      const m = links.get(link);
      const inv = String(body?.invite || '').trim();
      const link = /^pli_/.test(inv) ? `${m.url}/pair?invite=${inv}` : /^[0-9a-f]{8}$/i.test(inv) ? `${m.url}/pair?code=${inv}` : inv;
      return direct.pair(link, m.label).then((info) => { alertsAfterPair(info); return info; });
    }
    if (path === 'answer') {
      // An option like "Approve c10" decides that approval too (as the server does for its machines).
      const t = String(body?.text || '').trim();
      const a = t.match(/^(approve|deny)\s+([a-z]\d+)$/i);
      if (a) {
        const box = await direct.call(link, 'GET', 'inbox');
        const item = (box.items || []).find((x) => x.kind === 'approval' && x.id === a[2]);
        if (item) await direct.call(link, 'POST', 'inbox', { kind: 'approval', id: item.id, action: a[1].toLowerCase() });
      }
      return direct.call(link, 'POST', 'inbox', { kind: 'question', id: body.id, action: 'reply', text: t });
    }
    // agents/start and a new push key wait for an Allow on that machine's screen.
    const slow = path === 'agents/start' || (path === 'push/key' && method === 'POST');
    return direct.call(link, method, path, body, { timeout: slow ? 135_000 : path.endsWith('/prompt') ? 30_000 : 15_000 });
  }

  async function api(path, body, method = body ? 'POST' : 'GET', link = LOCAL) {
    const rm = path.match(/^links\/(.+)\/remove$/);
    if (rm && direct.has(decodeURIComponent(rm[1]))) { direct.remove(decodeURIComponent(rm[1])); return { ok: true }; }
    if (direct.has(link)) return directApi(path, body, method, link);
    const r = await fetch(`/api/pl/${pre(link)}${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(b.error || `HTTP ${r.status}`), { body: b, status: r.status });
    return b;
  }

  // Agents and Tasks talk to the machine picked above them.
  const views = createPlAgents({ api: (p, b, m) => api(p, b, m, sel), machine: () => sel, machineLabel: () => labelOf(sel), local: () => sel === LOCAL, toast, go, rerender: (force) => render(force), openFile });

  // Agents and tasks change without inbox events: refresh them every 10 s while on screen.
  setInterval(async () => {
    if (root.hidden || document.visibilityState !== 'visible' || !isActive(sel)) return;
    if (filter !== 'agents' && filter !== 'tasks') return;
    await views.refresh(filter);
    render();
  }, 10_000);

  // ---------- data ----------
  async function loadLink(link) {
    try {
      const [feed, box] = await Promise.all([api('messages?limit=200', null, 'GET', link), api('inbox', null, 'GET', link)]);
      for (const k of [...messages.keys()]) if (messages.get(k).link === link) messages.delete(k);
      for (const m of feed.messages) { const x = { ...m, link }; messages.set(keyOf(x), x); }
      inbox = inbox.filter((i) => i.link !== link).concat((box.items || []).map((i) => ({ ...i, link })));
      loaded.add(link);
    } catch (e) { toast(`peerlink${link === LOCAL ? '' : ` (${labelOf(link)})`}: ${e.message}`); }
  }
  async function load(link) {
    const ids = link ? [link] : [...links.keys()].filter(isActive);
    await Promise.all(ids.filter(isActive).map(loadLink));
    render();
  }

  function setStatus(s) {
    const id = s.link || LOCAL;
    // A machine just removed can still send one last status (its connection closing): don't bring it back.
    if (id !== LOCAL && !links.has(id)) return;
    const was = links.get(id)?.status;
    links.set(id, { ...links.get(id), ...s, link: id });
    // Its twin's tab may take over (the phone's pairing dropped, or came back).
    if (s.status !== was && canon(sel) !== sel) pick(canon(sel), false);
    if (s.status !== was) onMachines?.();
    if (s.status === 'active' && links.get(id)?.direct) moveDone(id);
    if (s.status === 'active' && (was !== 'active' || !loaded.has(id))) load(id);
    else {
      if (s.status !== 'active') dropLink(id, false);
      render();
    }
  }

  // One machine paired both ways (through the server and from this phone) gets one tab. Twins: the same host name
  // (renfri.tailnet.ts.net and renfri.other:7900 are one machine) or the same label. The tab is the phone's own
  // pairing while it is connected, else the server's; the side panel still lists both, to manage each.
  function hostOf(m) { try { const h = new URL(m.url).hostname.toLowerCase(); return /^[\d.]+$/.test(h) ? h : h.split('.')[0]; } catch { return ''; } }
  // This PC: the phone's own pairing whose host is the one serving this app. It is This PC, like any machine paired
  // both ways: the server's connection only stands in while the phone's own is down.
  const pageHost = (() => { const h = location.hostname.toLowerCase(); return /^[\d.]+$/.test(h) ? h : h.split('.')[0]; })();
  function twins() {
    const hide = new Map();   // hidden id -> the id shown for it
    const lo = links.get(LOCAL);
    const pcTwin = [...links.values()].find((d) => d.direct && pageHost && hostOf(d) === pageHost);
    if (pcTwin) { if (pcTwin.status === 'active' || lo?.status !== 'active') hide.set(LOCAL, pcTwin.link); else hide.set(pcTwin.link, LOCAL); }
    for (const d of links.values()) {
      if (!d.direct || d === pcTwin) continue;
      const s = [...links.values()].find((x) => !x.direct && x.link !== LOCAL
        && ((hostOf(x) && hostOf(x) === hostOf(d)) || String(x.label || '').toLowerCase() === String(d.label || '').toLowerCase()));
      if (!s) continue;
      if (d.status === 'active' || s.status !== 'active') hide.set(s.link, d.link); else hide.set(d.link, s.link);
    }
    return hide;
  }
  function canon(id) { return twins().get(id) || id; }
  function twinOf(id) { const h = twins(); if (h.has(id)) return h.get(id); for (const [k, v] of h) if (v === id) return k; return null; }
  // Still reaching this phone only through this PC's server (being retired, docs/retire-server.md step 5).
  const toMove = (m) => !!m && !m.direct && !twinOf(m.link);
  function fixSel() {
    let want = sel;
    try { want = localStorage.getItem('pc.pl.link') || sel; } catch {}
    if (!links.has(want)) want = links.has(sel) ? sel : LOCAL;
    if (canon(want) !== sel) pick(canon(want), false);
  }
  function shown() { const h = twins(); return [...links.values()].filter((m) => !h.has(m.link)); }

  // The machines the server knows; one removed takes its messages with it.
  // A machine paired from this phone is connected: its old pairing through this PC's server goes (step 5 of retiring
  // the server). Not This PC's own connection, which the server keeps while it runs. Once per pairing per app start.
  const moved = new Set();
  function moveDone(id) {
    const s = twinOf(id);
    if (!s || s === LOCAL || links.get(s)?.direct || moved.has(s)) return;
    moved.add(s);
    // Only once it sends this phone its alerts itself: until then this PC's server sends them for it.
    direct.call(id, 'GET', 'me').then((me) => {
      if (!(me.push?.sends && me.push?.key_ok && me.push?.subscribed)) { console.log('[move]', id, 'not sending alerts itself yet: keeping', s); return; }
      return api(`links/${encodeURIComponent(s)}/remove`, {}).then(
        () => toast(`${labelOf(id)} now comes straight from its peerlink; its pairing through this PC is removed`),
        (e) => { moved.delete(s); console.warn('[move]', s, e.message); });
    }, (e) => { moved.delete(s); console.warn('[move]', id, e.message); });
  }
  function setLinks(infos) {
    const ids = new Set(infos.map((i) => i.link || LOCAL));
    for (const id of [...links.keys()]) if (!ids.has(id) && !links.get(id)?.direct) { links.delete(id); dropLink(id, true); }
    for (const i of infos) { const id = i.link || LOCAL; if (!links.has(id)) links.set(id, { ...i, link: id }); else links.set(id, { ...links.get(id), label: i.label, url: i.url }); }
    for (const m of links.values()) if (m.direct && m.status === 'active') moveDone(m.link);
    fixSel();
    onMachines?.();
    render();
  }
  function dropLink(id, all) {
    loaded.delete(id);
    if (!all) return;
    for (const k of [...messages.keys()]) if (messages.get(k).link === id) messages.delete(k);
    inbox = inbox.filter((i) => i.link !== id);
  }

  function addMessage(m) { const x = { ...m, link: m.link || LOCAL }; messages.set(keyOf(x), x); render(); }
  function update(u) {
    const link = u.link || LOCAL;
    const k = `${link}:${u.id}`;
    const m = messages.get(k);
    if (m) { messages.set(k, { ...m, ...u, link }); render(); }
    else if (isActive(link)) load(link);
  }
  // From the server: {link, items}; an older server sent the bare array (this PC's).
  function setInbox(d) {
    const link = Array.isArray(d) ? LOCAL : d.link || LOCAL;
    const items = Array.isArray(d) ? d : d.items || [];
    inbox = inbox.filter((i) => i.link !== link).concat(items.map((i) => ({ ...i, link })));
    render();
  }

  function pick(id, save = true) {
    sel = id;
    if (save) try { localStorage.setItem('pc.pl.link', id); } catch {}
  }

  // ---------- actions ----------
  async function answer(m, text) {
    const k = keyOf(m);
    if (busy.has(k)) return;
    busy.add(k); render();
    navigator.vibrate?.(14);
    try {
      await api('answer', { id: m.id, text }, 'POST', m.link);
      messages.set(k, { ...m, state: 'answered', needs_answer: false });
      document.activeElement?.blur?.();
      toast('Sent');
    } catch (e) { toast(e.message); }
    busy.delete(k); render(true);
  }

  async function act(body, done, link) {
    navigator.vibrate?.(14);
    try { await api('inbox', body, 'POST', link); toast(done); }
    catch (e) { toast(e.message); }
  }

  async function dismiss(m) {
    navigator.vibrate?.(8);
    try { await api(`messages/${m.id}/dismiss`, {}, 'POST', m.link); messages.set(keyOf(m), { ...m, state: 'dismissed', needs_answer: false }); render(); badge(); }
    catch (e) { toast(e.message); }
  }

  // Info (FYIs) is never marked read by being on screen: it stays in Needs me until you Dismiss it (peerlink 0.9.157
  // keeps Inbox FYIs until dismissed too). Nothing to stash any more; kept for the callers.
  const stash = () => false;

  // ---------- rendering ----------
  // Per machine: { id: { waiting, unread } }, for its tab.
  function counts() {
    const c = {};
    for (const id of links.keys()) c[id] = { waiting: 0, unread: 0 };
    for (const m of messages.values()) { const x = c[m.link]; if (!x) continue; if (m.needs_answer) x.waiting++; else if (m.state === 'unread') x.unread++; }
    for (const i of inbox) if (i.kind === 'approval' && c[i.link]) c[i.link].waiting++;
    return c;
  }
  function badge() { onBadge?.(counts()); }

  function statusView(id) {
    const s = links.get(id) || { status: 'checking' };
    const local = id === LOCAL;
    const name = local ? 'the desk' : s.label;
    const box = document.createElement('div');
    box.className = 'pl-status';
    const st = s.status;
    if (st === 'pending') {
      box.innerHTML = '<h2>Waiting for approval</h2><p>On <b class="nm"></b>, open the peerlink web UI Inbox and approve <b>Pair the app "phone-companion"</b>, if it shows this code:</p><div class="pair-code"></div>';
      $('.pair-code', box).textContent = s.code || '';
    } else if (st === 'down') {
      box.innerHTML = local && s.serverOff
        ? '<h2>This PC’s server is off</h2><p>This connection goes through phone-companion’s server on this PC, which isn’t running. Machines paired from this phone keep working, This PC too if you paired it. This comes back by itself when the server does.</p>'
        : local
        ? '<h2>peerlink is not running</h2><p>The peerlink daemon on the desk is not answering. This tab comes back by itself when it does.</p>'
        : '<h2>Can’t reach <span class="nm"></span></h2><p>Nothing answers at <code class="url"></code>. Check that the machine is on, its peerlink is running, and the tunnel or Tailscale address is right. Over Tailscale, its peerlink (0.9.121 or later) needs this network under <b>client_remote_nets</b> in its web UI settings. This comes back by itself when it answers.</p>';
    } else if (st === 'off') {
      box.innerHTML = '<h2>Switched off</h2><p>This app is switched off in <b class="nm"></b>’s peerlink (Setup › Controls › Paired apps). Switch it on there to see its messages here.</p>';
    } else if (st === 'unpaired') {
      box.innerHTML = local
        ? '<h2>Connect peerlink</h2><p>See every message your agents send you, and answer them from here. You approve this once in the peerlink web UI on the desk.</p><button type="button" class="pair-btn">Pair with peerlink</button>'
        : '<h2>Pair with <span class="nm"></span></h2><p>Paste an invite link from that machine’s peerlink (Setup › <b>Invite an app</b>) and it pairs at once. Without one, <b>Pair</b> asks you to approve a code in its Inbox.</p><div class="pl-url-row"><input class="ag-q pl-invite" placeholder="Invite link (optional)" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false"><button type="button" class="chip qr-btn">Scan QR</button></div><p class="pl-add-err" role="alert" hidden></p><button type="button" class="pair-btn">Pair</button>';
      const qb = $('.qr-btn', box);
      if (qb) qb.onclick = async () => {
        const text = await scanQR({ title: 'Scan the invite QR code' });
        if (text) { $('.pl-invite', box).value = text.trim(); $('.pair-btn', box).click(); }
      };
      $('.pair-btn', box).onclick = async () => {
        const invite = $('.pl-invite', box)?.value.trim() || undefined;
        try {
          const r = await api('pair', invite ? { invite } : {}, 'POST', id);
          if (r.error) { const e = $('.pl-add-err', box); if (e) { e.textContent = r.error; e.hidden = false; } else toast(r.error); return; }
          setStatus(r);
        } catch (e) { toast(e.message); }
      };
    } else {
      box.innerHTML = `<p class="muted">Connecting to ${local ? 'peerlink' : '<span class="nm"></span>'}…</p>`;
    }
    for (const n of box.querySelectorAll('.nm')) n.textContent = name;
    const u = $('.url', box); if (u) u.textContent = s.url || '';
    if (!local) {
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'chip pl-rm'; rm.textContent = 'Remove this machine';
      rm.onclick = async () => {
        if (!confirm(`Remove ${s.label} from this app? Its pairing is forgotten; you can add it again later.`)) return;
        try { await api(`links/${encodeURIComponent(id)}/remove`, {}); toast('Removed'); } catch (e) { toast(e.message); }
      };
      box.appendChild(rm);
    }
    return box;
  }

  function addMachine() {
    const d = document.createElement('dialog');
    d.className = 'sheet ag-sheet';
    d.innerHTML = `<h2>Add a machine</h2>
      <p class="hint-l">Another PC running peerlink. Easiest: in its peerlink, Setup › <b>Invite an app</b>, and paste the link here. It pairs at once. Or type its address (Tailscale name or IP, or a tunnel like <code>127.0.0.1:7900</code>) and approve a code in its Inbox.</p>
      <div class="pl-url-row"><input class="ag-q url" placeholder="Invite link or address" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false"><button type="button" class="chip qr-btn">Scan QR</button></div>
      <input class="ag-q nm" placeholder="Name (optional with an invite)" maxlength="40" autocomplete="off" style="margin-top:8px">
      <p class="pl-add-err" role="alert" hidden></p>
      <div class="sheet-actions"><button type="button" class="chip cancel">Cancel</button><button type="button" class="chip go">Add</button></div>`;
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => d.remove());
    $('.cancel', d).onclick = () => d.close();
    // Scanned invite: fill it in and add the machine straight away.
    $('.qr-btn', d).onclick = async () => {
      const text = await scanQR({ title: 'Scan the invite QR code' });
      if (!text) return;
      $('.url', d).value = text.trim();
      if (/[?&](invite|code)=/.test(text)) addBtn.click();
    };
    const addBtn = $('.go', d);
    addBtn.onclick = async () => {
      addBtn.disabled = true;
      try {
        // An https invite (peerlink with HTTPS set up, or a Crewbell hub published on Tailscale): this phone
        // pairs with it directly.
        if (isDirectUrl($('.url', d).value)) {
          const info = await direct.pair($('.url', d).value, $('.nm', d).value);
          d.close();
          toast(`Paired with ${info.label}, directly from this phone`);
          alertsAfterPair(info);
          go(`#/pl/${encodeURIComponent(info.link)}`);
          return;
        }
        const info = await api('links', { label: $('.nm', d).value, url: $('.url', d).value });
        links.set(info.link, info);
        onMachines?.();
        d.close();
        if (info.error) toast(`Added, but pairing failed: ${info.error}`);
        go(`#/pl/${encodeURIComponent(info.link)}`);   // its tab, showing Pair
      } catch (e) {
        // In the dialog itself: a toast would sit under the modal's top layer, unseen.
        const err = $('.pl-add-err', d);
        err.textContent = e.message; err.hidden = false;
        addBtn.disabled = false;
      }
    };
    document.body.append(d);
    d.showModal();
    $('.url', d).focus();
  }

  function approvalCard(item) {
    const el = document.createElement('article');
    el.className = 'card pl-card needs';
    el.innerHTML = `<div class="row"><strong class="from"></strong><span class="badge needs">${item.kind === 'approval' ? 'Approval' : item.kind === 'task' ? 'Task for you' : 'Feedback'}</span><span class="when"></span></div>
      <div class="title"></div><div class="body md"></div><div class="buttons"></div>`;
    $('.from', el).textContent = item.who || 'an agent';
    $('.when', el).textContent = ago(item.since);
    $('.title', el).textContent = item.title;
    $('.body', el).innerHTML = md(item.text || '');
    views.linkFiles($('.body', el), item.who);
    const btns = $('.buttons', el);
    const b = (cls, text, fn) => { const x = document.createElement('button'); x.className = cls; x.textContent = text; x.onclick = fn; btns.appendChild(x); };
    if (item.kind === 'approval') {
      b('deny', 'Deny', () => act({ kind: 'approval', id: item.id, action: 'deny' }, 'Denied', item.link));
      b('allow', 'Approve', () => act({ kind: 'approval', id: item.id, action: 'approve' }, 'Approved', item.link));
    } else if (item.kind === 'task') {
      b('deny', 'Failed', () => act({ kind: 'task', id: item.id, action: 'failed' }, 'Marked failed', item.link));
      b('allow', 'Done', () => act({ kind: 'task', id: item.id, action: 'done' }, 'Marked done', item.link));
    } else btns.remove();
    if (item.ask) askBox(el, item);
    tappable(el, () => (item.kind === 'task' ? views.openTask(item.id) : detailSheet(item)));
    return el;
  }
  // Reply / ask (a Crewbell hub): a question about the card to the agent behind it, which doesn't decide it. The
  // agent's answer comes back on the card, under what you asked.
  function askBox(el, item) {
    el.dataset.id = `ask:${item.link}:${item.id}`;
    if (item.thread?.length) {
      const th = document.createElement('div'); th.className = 'pl-thread';
      for (const t of item.thread) {
        const p = document.createElement('div'); p.className = `pl-th${t.mine ? ' mine' : ''}`;
        const who = document.createElement('strong'); who.textContent = t.mine ? 'You' : t.who || item.who;
        const body = document.createElement('div'); body.className = 'md';
        // The hub sends your question to the agent wrapped in a note; show only what you typed.
        body.innerHTML = md(t.mine ? String(t.text).replace(/^.*? asks about Inbox item \S+ \(.*?\): ([\s\S]*?)\n\(Reply with reply_to:[\s\S]*$/, '$1') : t.text);
        p.append(who, body); th.appendChild(p);
      }
      el.appendChild(th);
    }
    const form = document.createElement('form');
    form.className = 'pl-reply';
    form.innerHTML = '<textarea rows="1" placeholder="Ask about this…"></textarea><button type="submit" class="chip">Ask</button>';
    const ta = $('textarea', form);
    ta.addEventListener('input', () => {
      ta.style.height = 'auto';
      const h = ta.scrollHeight + (ta.offsetHeight - ta.clientHeight);
      ta.style.height = `${Math.min(h, 160)}px`;
      ta.style.overflowY = h > 160 ? 'auto' : 'hidden';
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text) return;
      const go = $('button', form); go.disabled = true;
      try { await api(`inbox/${encodeURIComponent(item.id)}/ask`, { text }, 'POST', item.link); ta.value = ''; toast(`Asked ${item.who || 'the agent'}`); }
      catch (err) { toast(err.message); }
      finally { go.disabled = false; }
    };
    el.appendChild(form);
  }

  function messageCard(m) {
    const el = document.createElement('article');
    const needs = m.needs_answer;
    const k = keyOf(m);
    el.className = `card pl-card ${needs ? 'needs' : ''} ${m.state === 'unread' ? 'unread' : m.kind === 'info' ? 'seen' : ''}`;
    el.dataset.id = k;
    const label = m.kind === 'task' ? `Task · ${m.state}` : STATE_LABEL[m.state] || m.state;
    el.innerHTML = `<div class="row"><strong class="from"></strong><span class="space"></span><span class="badge"></span><span class="when"></span></div>
      <div class="body md"></div>`;
    $('.from', el).textContent = m.from_name || m.from || 'agent';
    const sp = $('.space:not(.machine)', el); sp.textContent = m.from_space || ''; sp.hidden = !m.from_space;
    const bd = $('.badge', el); bd.textContent = label; bd.classList.add(needs ? 'needs' : m.kind === 'info' ? 'info' : 'done');
    $('.when', el).textContent = ago(m.ts);
    const body = $('.body', el);
    body.innerHTML = md(m.text || '');
    linkPaths(body, openFrom(m));
    linkRefs(body, m.from_cwd);
    addCodeTools(body, { toast });
    if (m.files?.length) {
      const fl = document.createElement('div'); fl.className = 'pl-files';
      for (const p of m.files) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'chip';
        b.textContent = `📎 ${String(p).split(/[\\/]/).pop()}`; b.title = p;
        b.onclick = (e) => { e.stopPropagation(); openFrom(m)(p, null); };
        fl.appendChild(b);
      }
      el.appendChild(fl);
    }
    if (m.text && m.text.length > 600) body.classList.add('clamp');   // the whole text is one tap away

    if (needs && m.kind === 'question') {
      if (m.options?.length) {
        const opts = document.createElement('div');
        opts.className = 'pl-opts';
        for (const o of m.options) {
          const x = document.createElement('button');
          x.type = 'button'; x.className = 'chip'; x.textContent = o; x.disabled = busy.has(k);
          x.onclick = () => answer(m, o);
          opts.appendChild(x);
        }
        el.appendChild(opts);
      }
      if (m.default) {
        const d = document.createElement('p'); d.className = 'pl-default';
        d.textContent = `If you don't answer: ${m.default}`;
        el.appendChild(d);
      }
      const form = document.createElement('form');
      form.className = 'pl-reply';
      form.innerHTML = '<textarea rows="1" placeholder="Reply…"></textarea><button type="submit" class="chip">Send</button><button type="button" class="chip dismiss">Dismiss</button>';
      const ta = $('textarea', form);
      ta.addEventListener('input', () => {
        ta.style.height = 'auto';
        const h = ta.scrollHeight + (ta.offsetHeight - ta.clientHeight);   // include the border
        ta.style.height = `${Math.min(h, 160)}px`;
        ta.style.overflowY = h > 160 ? 'auto' : 'hidden';
      });
      form.onsubmit = (e) => { e.preventDefault(); if (ta.value.trim()) answer(m, ta.value.trim()); };
      $('.dismiss', form).onclick = () => dismiss(m);
      el.appendChild(form);
    } else if (needs && m.kind === 'task' && m.task) {
      const btns = document.createElement('div'); btns.className = 'buttons';
      btns.innerHTML = '<button class="deny">Failed</button><button class="allow">Done</button>';
      $('.deny', btns).onclick = () => act({ kind: 'task', id: m.task, action: 'failed' }, 'Marked failed', m.link);
      $('.allow', btns).onclick = () => act({ kind: 'task', id: m.task, action: 'done' }, 'Marked done', m.link);
      el.appendChild(btns);
    }
    // Info: Dismiss says you read it (it leaves Needs me and the Inbox).
    if (!needs && m.state !== 'dismissed' && m.state !== 'answered' && m.kind !== 'task') {
      const btns = document.createElement('div'); btns.className = 'buttons pl-info-btns';
      btns.innerHTML = '<button type="button" class="chip dismiss">Dismiss</button>';
      $('.dismiss', btns).onclick = (e) => { e.stopPropagation(); dismiss(m); };
      el.appendChild(btns);
    }
    tappable(el, () => (m.kind === 'task' && m.task ? views.openTask(m.task) : detailSheet(m)));
    return el;
  }

  // ---------- one inbox item, whole, in a sheet ----------
  // A tap on a card (not on its buttons, links, options or reply box) opens it: a task opens its
  // record; a question, approval or info shows the whole text, who sent it from where, its options
  // and default, and the task it's about.
  const INTERACTIVE = 'button, a, textarea, input, select, form, .pl-opts, .pl-files, pre';
  function tappable(el, open) {
    el.classList.add('pl-tap');
    el.addEventListener('click', (e) => {
      if (e.target.closest(INTERACTIVE) || String(getSelection?.() || '')) return;
      open();
    });
  }

  let dsheet = null;
  function detailSheet(x) {
    if (!dsheet) {
      dsheet = document.createElement('dialog');
      dsheet.className = 'sheet pl-task-sheet pl-detail';
      dsheet.innerHTML = '<div class="pl-ts-body"></div><div class="sheet-actions pl-ts-actions"><button type="button" class="chip done">Close</button></div>';
      $('.done', dsheet).onclick = () => dsheet.close();
      document.body.append(dsheet);
    }
    const body = $('.pl-ts-body', dsheet);
    body.replaceChildren();
    const add = (tag, cls, text, into = body) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      into.append(n);
      return n;
    };
    const isMsg = 'ts' in x;   // a feed message; else an Inbox approval
    const ts = isMsg ? x.ts : x.since;
    const head = add('div', 'row');
    add('strong', 'tid', x.id, head);
    add('span', `badge ${x.needs_answer || !isMsg ? 'needs' : ''}`,
      isMsg ? (x.kind === 'question' ? `Question · ${STATE_LABEL[x.state] || x.state}` : STATE_LABEL[x.state] || x.state)
        : x.kind === 'approval' ? 'Approval' : 'Feedback', head);
    add('span', 'when', ts ? new Date(ts * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '', head);
    if (x.title) add('h2', 'pl-ts-title', x.title);
    const who = isMsg ? x.from_name || x.from || 'an agent' : x.who || 'an agent';
    add('p', 'pl-path', `From ${who}${x.from_space ? ` · space ${x.from_space}` : ''}${links.size > 1 ? ` · on ${labelOf(x.link)}` : ''}`);
    if (x.from_cwd) add('p', 'pl-path', x.from_cwd);

    // The task it's about: tapping opens that task's record.
    const task = x.task || x.about_task;
    if (task) {
      const r = add('div', 'pl-taskchips');
      add('span', 'pl-path', x.task ? 'Task' : 'About task', r);
      const b = add('button', 'chip', `${task} · open its record`, r);
      b.type = 'button';
      b.onclick = () => { dsheet.close(); views.openTask(task); };
    }

    const text = add('div', 'body md pl-ts-text');
    text.innerHTML = md(x.text || '');
    if (isMsg) { linkPaths(text, openFrom(x)); linkRefs(text, x.from_cwd); addCodeTools(text, { toast }); }
    else views.linkFiles(text, x.who);

    if (x.files?.length) {
      const fl = add('div', 'pl-files');
      for (const p of x.files) {
        const b = add('button', 'chip', `📎 ${String(p).split(/[\\/]/).pop()}`, fl);
        b.type = 'button'; b.title = p;
        b.onclick = () => openFrom(x)(p, null);
      }
    }

    const open = isMsg && x.kind === 'question' && x.needs_answer;
    if (x.options?.length) {
      add('div', 'ws-name pl-space', open ? 'Answer with' : 'Options it offered');
      const opts = add('div', 'pl-opts');
      for (const o of x.options) {
        const b = add('button', 'chip', o, opts);
        b.type = 'button'; b.disabled = !open;
        b.onclick = () => { dsheet.close(); answer(x, o); };
      }
    }
    if (x.default) {
      const at = x.default_at ? ` by ${new Date(x.default_at * 1000).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}` : '';
      add('p', 'pl-default', `If you don't answer${at}: ${x.default}`);
    }
    if (isMsg && x.state === 'answered' && x.answer) add('p', 'pl-path', `Answered (${x.answer})`);

    if (open) {
      const form = add('form', 'pl-reply');
      form.innerHTML = '<textarea rows="2" placeholder="Reply…"></textarea><button type="submit" class="chip">Send</button>';
      const ta = $('textarea', form);
      form.onsubmit = (e) => { e.preventDefault(); const v = ta.value.trim(); if (v) { dsheet.close(); answer(x, v); } };
    } else if (!isMsg && x.kind === 'approval') {
      const btns = add('div', 'buttons');
      const b = (cls, label, action, done) => { const n = add('button', cls, label, btns); n.onclick = () => { dsheet.close(); act({ kind: 'approval', id: x.id, action }, done, x.link); }; };
      b('deny', 'Deny', 'deny', 'Denied');
      b('allow', 'Approve', 'approve', 'Approved');
    }
    if (!dsheet.open) dsheet.showModal();
    dsheet.scrollTop = 0;
  }

  // While you type a reply, hold re-renders (they would close the keyboard); catch up on blur.
  let deferred = false;
  list.addEventListener('focusout', () => setTimeout(() => {
    if (deferred && !list.contains(document.activeElement)) { deferred = false; render(); }
  }, 0));

  function render(force = false) {
    badge();
    if (!force && document.activeElement?.tagName === 'TEXTAREA' && list.contains(document.activeElement)) { deferred = true; return; }
    // Keep a half-typed reply across re-renders.
    const drafts = new Map([...list.querySelectorAll('.pl-card[data-id]')].map((c) => [c.dataset.id, $('textarea', c)?.value]).filter(([, v]) => v));
    list.replaceChildren();
    // This machine isn't connected: its pairing or status screen.
    if (!isActive(sel)) { list.appendChild(statusView(links.has(sel) ? sel : LOCAL)); return; }

    const seg = document.createElement('div');
    seg.className = 'seg pl-seg';
    const all = [...messages.values()].filter(mine);
    const box = inbox.filter(mine);
    const nNeeds = all.filter((m) => m.needs_answer).length + box.filter((i) => i.kind === 'approval' || i.kind === 'task').length;
    const nNew = all.filter((m) => m.state === 'unread').length;
    const counts = { needs: nNeeds ? String(nNeeds) : '', all: nNew ? `${nNew} new` : '' };
    for (const [id, text] of [['needs', 'Needs me'], ['all', 'All'], ['agents', 'Agents'], ['tasks', 'Tasks']]) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = text; b.classList.toggle('on', filter === id);
      if (counts[id]) { const c = document.createElement('span'); c.className = `seg-count${id === 'needs' ? ' hot' : ''}`; c.textContent = counts[id]; b.append(' ', c); }
      b.onclick = () => {
        if (filter !== id) stash();
        filter = id; try { localStorage.setItem('pc.pl.filter', id); } catch {}
        if ((id === 'agents' || id === 'tasks') && isActive(sel)) views.refresh(id).then(() => render());
        render(true);
      };
      seg.appendChild(b);
    }
    list.appendChild(seg);
    if (filter === 'agents' || filter === 'tasks') {
      list.appendChild(filter === 'agents' ? views.agentsView() : views.tasksView());
      return;
    }

    // Approvals and tasks waiting on you (questions show in the feed below).
    for (const item of box.filter((i) => i.kind !== 'question')) {
      const card = approvalCard(item);
      if (drafts.has(card.dataset.id)) $('textarea', card).value = drafts.get(card.dataset.id);
      list.appendChild(card);
    }

    const feed = all.slice().sort((a, b) => b.ts - a.ts)
      .filter((m) => m.state !== 'dismissed')
      .filter((m) => filter === 'all' || m.needs_answer);
    // Needs me also lists unread info, in its own section, so it can't go unseen.
    const fresh = filter === 'needs' ? all.filter((m) => !m.needs_answer && m.state === 'unread').sort((a, b) => b.ts - a.ts) : [];
    if (!feed.length && !fresh.length && !box.some((i) => i.kind !== 'question')) {
      const p = document.createElement('p'); p.className = 'empty';
      p.textContent = filter === 'needs' ? 'Nothing waiting on you.' : 'No messages yet.';
      list.appendChild(p);
    }
    for (const m of feed) {
      const card = messageCard(m);
      const k = keyOf(m);
      if (drafts.has(k)) { const ta = $('textarea', card); if (ta) ta.value = drafts.get(k); }
      list.appendChild(card);
    }
    if (fresh.length) {
      const head = document.createElement('div'); head.className = 'pl-newhead';
      head.innerHTML = '<span class="ws-name"></span><button type="button" class="chip">Dismiss all</button>';
      $('.ws-name', head).textContent = `Info (${fresh.length})`;
      $('button', head).onclick = () => dismissAll(fresh);
      list.appendChild(head);
      for (const m of fresh) list.appendChild(messageCard(m));
    }
    if (filter === 'all' && nNew) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'chip pl-allread';
      b.textContent = `Mark all ${nNew} read`;
      b.onclick = () => markAllRead(all.filter((m) => m.state === 'unread'));
      list.insertBefore(b, seg.nextSibling);
    }
  }

  async function dismissAll(ms) {
    navigator.vibrate?.(8);
    for (const m of ms) messages.set(keyOf(m), { ...m, state: 'dismissed' });
    render(true); badge();
    await Promise.all(ms.map((m) => api(`messages/${m.id}/dismiss`, {}, 'POST', m.link).catch(() => {})));
  }
  async function markAllRead(ms) {
    navigator.vibrate?.(8);
    for (const m of ms) messages.set(keyOf(m), { ...m, state: 'read', read: true });
    render(true);
    await Promise.all(ms.map((m) => api(`messages/${m.id}/read`, {}, 'POST', m.link).catch(() => {})));
  }

  // Show one machine (its tab was picked).
  function show(id) {
    if (!links.has(id)) id = LOCAL;
    id = canon(id);
    const changed = id !== sel;
    pick(id);
    if (changed && isActive(id) && (filter === 'agents' || filter === 'tasks')) views.refresh(filter).then(() => { if (sel === id) render(); });
    render(true);
    if (changed) { list.classList.remove('pl-switch'); void list.offsetWidth; list.classList.add('pl-switch'); }
  }

  // A machine's menu (side panel ⋯): pair again with an invite (e.g. for more permissions), or remove it.
  // An invite that said "May send alerts to this phone": hand the alert key over now, no OK on that screen.
  function alertsAfterPair(info) {
    if (!pushSetup || !(info?.grants?.includes('push') || info?.kind === 'crewbell')) return;
    pushSetup(info.link).then((r) => console.log('[push]', info.link, r.text), (e) => console.warn('[push] after pair', e.message));
  }

  function machineMenu(id) {
    const m = links.get(id);
    if (!m) return;
    const local = id === LOCAL;
    const d = document.createElement('dialog');
    d.className = 'sheet ag-sheet pl-machine-menu';
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => d.remove());
    d.innerHTML = `<h2></h2><p class="hint-l st"></p>
      <div class="pl-move" hidden><h3 class="pl-mm-h">Pair from this phone</h3>
      <p class="hint-l pl-move-txt"></p>
      <div class="pl-url-row"><input class="ag-q pl-move-inv" placeholder="Invite link (https)" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false"><button type="button" class="chip qr-btn2">Scan QR</button></div>
      <div class="sheet-actions"><span class="grow"></span><button type="button" class="chip go pl-move-go" disabled>Pair from this phone</button></div></div>
      <div class="pl-moved" hidden><h3 class="pl-mm-h">Paired from this phone too</h3>
      <p class="hint-l">Its tab uses the phone’s own pairing. This pairing through this PC is only needed while that machine can’t send this phone alerts itself (see Alerts below).</p>
      <div class="sheet-actions"><span class="grow"></span><button type="button" class="chip pl-moved-rm">Remove this PC’s pairing</button></div></div>
      <h3 class="pl-mm-h">Name</h3>
      <div class="pl-url-row"><input class="ag-q pl-name" maxlength="40" autocomplete="off"><button type="button" class="chip pl-name-save" disabled>Save</button></div>
      <div class="pl-alerts" hidden><h3 class="pl-mm-h">Alerts</h3>
      <div class="pl-url-row"><p class="hint-l pl-alerts-st">Checking…</p><button type="button" class="chip pl-alerts-go" hidden>Set up alerts</button></div></div>
      <h3 class="pl-mm-h">Address</h3>
      <div class="pl-url-row"><input class="ag-q pl-addr" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false"><button type="button" class="chip pl-addr-save" disabled>Save</button></div>
      <p class="hint-l">If its peerlink moved (a new port after Set up HTTPS, say): the pairing stays.</p>
      <h3 class="pl-mm-h">Pair again</h3>
      <p class="hint-l">With a new invite from its peerlink (Setup › Invite an app). Use this to give the app more, such as <b>drive</b> to answer prompts.</p>
      <div class="pl-url-row"><input class="ag-q pl-invite" placeholder="Invite link" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false"><button type="button" class="chip qr-btn">Scan QR</button></div>
      <p class="pl-add-err" role="alert" hidden></p>
      <div class="sheet-actions"><button type="button" class="chip pl-rm"${local ? ' hidden' : ''}>Remove</button><span class="grow"></span><button type="button" class="chip cancel">Close</button><button type="button" class="chip go" disabled>Pair again</button></div>`;
    const q = (s) => d.querySelector(s);
    q('h2').textContent = m.label || id;
    q('.st').textContent = [m.url, m.status === 'active' ? 'connected' : m.status].filter(Boolean).join(' · ');
    const inp = q('.pl-invite'), go = q('.sheet-actions:last-child .go'), err = q('.pl-add-err');
    // Through this PC only: pair it from the phone. Once that pairing connects, this one is removed (moveDone).
    if (toMove(m)) {
      const box = q('.pl-move'), inv = q('.pl-move-inv'), mgo = q('.pl-move-go');
      box.hidden = false;
      q('.pl-move-txt').textContent = `${local ? 'This PC' : m.label || id} reaches this phone through this PC’s server, which is being retired. `
        + `In ${local ? 'this PC’s' : 'its'} peerlink: Setup › Set up HTTPS (once), then Invite an app, and paste or scan the invite here. `
        + (local ? 'This PC then comes straight from its peerlink, server up or not.' : 'Its pairing through this PC is removed once the new one connects.');
      const okMove = () => { mgo.disabled = !isDirectUrl(inv.value); };
      inv.addEventListener('input', okMove);
      q('.qr-btn2').onclick = async () => {
        const text = await scanQR({ title: 'Scan the invite QR code' });
        if (text) { inv.value = text.trim(); okMove(); if (!mgo.disabled) mgo.click(); }
      };
      mgo.onclick = async () => {
        mgo.disabled = true; mgo.textContent = 'Pairing…'; err.hidden = true;
        try {
          const info = await direct.pair(inv.value.trim(), local ? '' : m.label);
          toast(`Paired with ${info.label} from this phone`);
          alertsAfterPair(info);
          d.close();
        } catch (e) { err.textContent = e.message; err.hidden = false; mgo.textContent = 'Pair from this phone'; okMove(); }
      };
    } else if (!m.direct && !local && twinOf(id)) {
      q('.pl-moved').hidden = false;
      q('.pl-moved-rm').onclick = async () => {
        try { await api(`links/${encodeURIComponent(id)}/remove`, {}); toast('Removed this PC’s pairing'); d.close(); }
        catch (e) { err.textContent = e.message; err.hidden = false; }
      };
    }
    const addr = q('.pl-addr'), addrSave = q('.pl-addr-save');
    // Name: yours to choose; the pairing stays.
    const nm = q('.pl-name'), nmSave = q('.pl-name-save');
    nm.value = m.label || '';
    if (local) { nm.disabled = true; nm.title = 'This PC keeps its name'; }
    nm.addEventListener('input', () => { nmSave.disabled = local || !nm.value.trim() || nm.value.trim() === m.label; });
    nmSave.onclick = async () => {
      nmSave.disabled = true; err.hidden = true;
      try {
        if (direct.has(id)) direct.setLabel(id, nm.value);
        else { const r = await api(`links/${encodeURIComponent(id)}/label`, { label: nm.value }); links.set(id, { ...links.get(id), ...r }); }
        q('h2').textContent = nm.value.trim();
        onMachines?.(); render();
        toast(`Renamed to ${nm.value.trim()}`);
      } catch (e) { err.textContent = e.message; err.hidden = false; nmSave.disabled = false; }
    };
    // Alerts (paired from this phone): whether this machine pushes to the phone itself, and setting that up.
    if (direct.has(id) && pushSetup) {
      const box = q('.pl-alerts'), st = q('.pl-alerts-st'), btn = q('.pl-alerts-go');
      box.hidden = false;
      const show = (r) => { st.textContent = r.text; btn.hidden = !r.canSetUp; };
      pushSetup(id, { check: true }).then(show, (e) => show({ text: e.message, canSetUp: true }));
      btn.onclick = async () => {
        btn.disabled = true; st.textContent = `Setting up… if it asks, press OK on ${m.label || id}’s screen.`;
        try { show(await pushSetup(id)); } catch (e) { show({ text: e.message, canSetUp: true }); }
        btn.disabled = false;
      };
    }
    addr.value = m.url || '';
    if (local) { addr.disabled = true; addr.title = 'This PC’s peerlink'; }
    addr.addEventListener('input', () => { addrSave.disabled = local || !addr.value.trim() || addr.value.trim() === m.url; });
    addrSave.onclick = async () => {
      addrSave.disabled = true; err.hidden = true;
      try {
        if (direct.has(id)) direct.setUrl(id, addr.value);
        else { const r = await api(`links/${encodeURIComponent(id)}/url`, { url: addr.value }); links.set(id, { ...links.get(id), ...r }); }
        toast(`${m.label || id} now at ${addr.value.trim()}`);
        d.close();
      } catch (e) { err.textContent = e.message; err.hidden = false; addrSave.disabled = false; }
    };
    const ok = () => { go.disabled = !/(^|[?&]invite=)pli_/.test(inp.value.trim()); };
    inp.addEventListener('input', ok);
    q('.cancel').onclick = () => d.close();
    q('.qr-btn').onclick = async () => {
      const text = await scanQR({ title: 'Scan the invite QR code' });
      if (text) { inp.value = text.trim(); ok(); if (!go.disabled) go.click(); }
    };
    go.onclick = async () => {
      go.disabled = true; go.textContent = 'Pairing…'; err.hidden = true;
      try {
        const r = await api('pair', { invite: inp.value.trim() }, 'POST', id);
        if (r.error) throw new Error(r.error);
        toast(`Paired again with ${m.label || id}`);
        d.close();
      } catch (e) { err.textContent = e.message; err.hidden = false; go.textContent = 'Pair again'; ok(); }
    };
    q('.pl-rm').onclick = async () => {
      if (!confirm(`Remove ${m.label || id} from this app? Its pairing is forgotten; you can add it again later.`)) return;
      try { await api(`links/${encodeURIComponent(id)}/remove`, {}); toast('Removed'); d.close(); } catch (e) { err.textContent = e.message; err.hidden = false; }
    };
    document.body.append(d);
    d.showModal();
  }

  // An agent on a machine, from the Sessions tab: that machine's Agents view, the agent opened.
  async function openAgent(link, id) {
    if (!links.has(link)) return;
    if (filter !== 'agents') { stash(); filter = 'agents'; try { localStorage.setItem('pc.pl.filter', filter); } catch {} }
    pick(link);
    render(true);
    await views.refresh('agents');
    views.focus(id);
  }

  // The machines this phone paired with itself: list them and connect (after the app has its `pl`).
  setTimeout(() => { syncDirect(); direct.start(); }, 0);

  return {
    setStatus, setLinks, addMessage, update, setInbox, show, addMachine, openAgent, machineMenu,
    // A call on one machine (server-linked or direct), for the Sessions tab.
    call: (link, path, body, method) => api(path, body, method, link),
    // Bytes: POST an image, or GET one back. Direct, or through this PC's server. Returns the Response.
    async raw(link, method, path, { body, type } = {}) {
      if (direct.has(link)) return direct.raw(link, method, path, { body, type });
      let r;
      try { r = await fetch(`/api/pl/${pre(link)}${path}`, { method, headers: type ? { 'Content-Type': type } : {}, body }); }
      catch { throw Object.assign(new Error('this PC’s server isn’t reachable'), { status: 502 }); }
      if (!r.ok) { const b = await r.json().catch(() => ({})); throw Object.assign(new Error(b.error || `HTTP ${r.status}`), { body: b, status: r.status }); }
      return r;
    },
    isDirect: (link) => direct.has(link),
    // One per machine (tabs, Sessions); all: every pairing, for the side panel.
    machines: ({ all = false } = {}) => (all ? [...links.values()] : shown()),
    // The other pairing of the same machine, if it is paired both ways.
    twinOf,
    // Machines still paired only through this PC's server: each should be paired from this phone.
    toMove: () => [...links.values()].filter(toMove),
    selected: () => sel,
    load: () => load(),
    shown() { render(); },
    // Leaving the Peerlink tab stashes what was read there.
    hidden() { if (stash()) render(); },
  };
}
