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

export function createPeerlink({ toast, onBadge, onMachines, go, openFile }) {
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

  async function api(path, body, method = body ? 'POST' : 'GET', link = LOCAL) {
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
    if (s.status !== was) onMachines?.();
    if (s.status === 'active' && (was !== 'active' || !loaded.has(id))) load(id);
    else {
      if (s.status !== 'active') dropLink(id, false);
      render();
    }
  }

  // The machines the server knows; one removed takes its messages with it.
  function setLinks(infos) {
    const ids = new Set(infos.map((i) => i.link || LOCAL));
    for (const id of [...links.keys()]) if (!ids.has(id)) { links.delete(id); dropLink(id, true); }
    for (const i of infos) { const id = i.link || LOCAL; if (!links.has(id)) links.set(id, { ...i, link: id }); else links.set(id, { ...links.get(id), label: i.label, url: i.url }); }
    if (!links.has(sel)) pick(LOCAL, false);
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
    try { await api(`messages/${m.id}/dismiss`, {}, 'POST', m.link); messages.set(keyOf(m), { ...m, state: 'dismissed', needs_answer: false }); render(); }
    catch (e) { toast(e.message); }
  }

  // Info messages are marked read once they've been on screen for two seconds. In Needs me
  // they stay put (dimmed) while you are looking; they're stashed when you leave the tab,
  // switches filter or puts the app away.
  const kept = new Set();
  const stash = () => { if (kept.size) { kept.clear(); return true; } return false; };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && stash()) render(); });
  const seenTimers = new Map();
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const k = e.target.dataset.id;
      if (e.isIntersecting && !root.hidden) {
        if (!seenTimers.has(k)) seenTimers.set(k, setTimeout(() => markRead(k), 2000));
      } else { clearTimeout(seenTimers.get(k)); seenTimers.delete(k); }
    }
  }, { threshold: 0.6 });

  async function markRead(k) {
    seenTimers.delete(k);
    const m = messages.get(k);
    if (!m || m.state !== 'unread') return;
    messages.set(k, { ...m, state: 'read', read: true });
    if (filter === 'needs') kept.add(k);   // stays in "New info" until you leave the tab
    badge();
    try { await api(`messages/${m.id}/read`, {}, 'POST', m.link); } catch {}
  }

  // ---------- rendering ----------
  // Per machine: { id: { waiting, unread } }, for its tab.
  function counts() {
    const c = {};
    for (const id of links.keys()) c[id] = { waiting: 0, unread: 0 };
    for (const m of messages.values()) { const x = c[m.link]; if (!x) continue; if (m.needs_answer) x.waiting++; if (m.state === 'unread') x.unread++; }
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
      box.innerHTML = local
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
      if (/[?&]invite=/.test(text)) addBtn.click();
    };
    const addBtn = $('.go', d);
    addBtn.onclick = async () => {
      addBtn.disabled = true;
      try {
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
    tappable(el, () => (item.kind === 'task' ? views.openTask(item.id) : detailSheet(item)));
    return el;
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
    if (m.state === 'unread') io.observe(el);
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
    io.disconnect();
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
    for (const item of box.filter((i) => i.kind !== 'question')) list.appendChild(approvalCard(item));

    const feed = all.slice().sort((a, b) => b.ts - a.ts)
      .filter((m) => m.state !== 'dismissed')
      .filter((m) => filter === 'all' || m.needs_answer);
    // Needs me also lists unread info, in its own section, so it can't go unseen.
    const fresh = filter === 'needs' ? all.filter((m) => !m.needs_answer && m.state !== 'dismissed' && (m.state === 'unread' || kept.has(keyOf(m)))).sort((a, b) => b.ts - a.ts) : [];
    const freshUnread = fresh.filter((m) => m.state === 'unread');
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
      head.innerHTML = '<span class="ws-name"></span><button type="button" class="chip">Mark all read</button>';
      $('.ws-name', head).textContent = freshUnread.length ? `New info (${freshUnread.length})` : 'New info';
      // With everything already read, the button clears the section instead.
      const hb = $('button', head);
      if (!freshUnread.length) hb.textContent = 'Clear';
      hb.onclick = () => { stash(); markAllRead(freshUnread); };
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

  async function markAllRead(ms) {
    navigator.vibrate?.(8);
    for (const m of ms) messages.set(keyOf(m), { ...m, state: 'read', read: true });
    render(true);
    await Promise.all(ms.map((m) => api(`messages/${m.id}/read`, {}, 'POST', m.link).catch(() => {})));
  }

  // Show one machine (its tab was picked).
  function show(id) {
    if (!links.has(id)) id = LOCAL;
    const changed = id !== sel;
    pick(id);
    if (changed && isActive(id) && (filter === 'agents' || filter === 'tasks')) views.refresh(filter).then(() => render());
    render(true);
  }

  return {
    setStatus, setLinks, addMessage, update, setInbox, show, addMachine,
    machines: () => [...links.values()],
    selected: () => sel,
    load: () => load(),
    shown() { render(); },
    // Leaving the Peerlink tab stashes what was read there.
    hidden() { if (stash()) render(); },
  };
}
