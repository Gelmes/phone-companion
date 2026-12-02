// phone-companion as a peerlink *paired app* (peerlink docs/reference.md, "Paired apps").
// Its own bearer token, approved once by you in the peerlink web UI; every write is audited
// by the daemon. The app stays a client: it shows and answers the user's messages, nothing else.
//
// One daemon stream (/api/client/stream) feeds every phone: new messages, state updates and the
// Inbox. A new message that needs the user's answer is pushed to the phone.
//
// One client per peerlink daemon ("link"): this PC's ('local') and any other machines added from
// the phone (peerlinks.js). Each pairs on its own; every event it sends carries its link id.
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './store.js';

export const LOCAL_URL = process.env.PEERLINK_URL || 'http://127.0.0.1:7899';
const APP_NAME = 'phone-companion';
const PUSH_MAX_AGE_S = 60 * 60;                          // catch-up after downtime: push only the last hour

const num = (id) => Number(String(id || '').replace(/^m/, '')) || 0;
// This PC's link keeps the original file, so an existing pairing carries over.
export const stateFile = (id) => path.join(STATE_DIR, id === 'local' ? 'peerlink.json' : `peerlink-${id}.json`);

export function makePeerClient({ push, broadcast: send, link = { id: 'local', label: 'This PC', url: LOCAL_URL } }) {
  const BASE = String(link.url).replace(/\/+$/, '');
  const FILE = stateFile(link.id);    // { token, id, code, lastId }
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const save = (s) => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(s, null, 2)); fs.renameSync(FILE + '.tmp', FILE); };
  let stopped = false;
  // Events name the link they came from, so the phone can merge several machines.
  const broadcast = (event, data) => {
    if (stopped) return;
    if (event === 'pl-inbox') send(event, { link: link.id, items: data });
    else send(event, event === 'pl-status' ? data : { ...data, link: link.id });
  };
  let st = load();
  let status = st.token ? 'checking' : 'unpaired';     // unpaired | pending | active | off | down | checking
  let inbox = [];
  let streamAbort = null;
  let timer = null;

  const auth = () => ({ Authorization: `Bearer ${st.token}` });

  async function call(method, p, body, { timeout = 10_000 } = {}) {
    if (!st.token) return { status: 409, body: { error: 'not paired' } };
    let r;
    try {
      r = await fetch(`${BASE}/api/client/${p}`, {
        method, headers: { ...auth(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
      });
    } catch { setStatus('down'); return { status: 502, body: { error: 'peerlink daemon not reachable' } }; }
    const out = await r.json().catch(() => ({}));
    if (r.status === 401) { forget(); }
    else if (r.status === 403 && out.status) setStatus(out.status);
    // Paired from another address (this PC's IP changed): needs a fresh invite.
    else if (r.status === 403 && /another address/i.test(out.error || '')) forget();
    return { status: r.status, body: out };
  }

  function setStatus(s) {
    if (s === status) return;
    status = s;
    broadcast('pl-status', info());
    if (s === 'active') openStream(); else closeStream();
  }

  // Token rejected (app removed in peerlink): start over.
  function forget() { st = {}; save(st); setStatus('unpaired'); }

  const info = () => ({ link: link.id, label: link.label, url: link.id === 'local' ? undefined : BASE, status, code: status === 'pending' ? st.code : undefined });

  // invite: a one-use code from that machine's "Invite an app" link (peerlink 0.9.134+). It pairs at
  // once, with nothing to approve there; without one, you approve a code in its Inbox.
  async function register({ invite } = {}) {
    if (st.token && status !== 'unpaired' && !invite) return info();
    // With an invite, ask for "drive" (answering prompts, peerlink 0.9.144+): the daemon caps it at what
    // the invite gives. An older daemon doesn't know that scope (400), so ask again with its default.
    const post = (scopes) => fetch(`${BASE}/api/client/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: APP_NAME, ...(invite ? { invite } : {}), ...(scopes ? { scopes } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    let r;
    try {
      r = await post(invite ? ['drive'] : null);
      if (invite && r.status === 400) r = await post(null);
    } catch { setStatus('down'); return info(); }
    const b = await r.json().catch(() => ({}));
    if (!r.ok || !b.token) return { ...info(), error: b.error || `register failed (${r.status})` };
    st = { token: b.token, id: b.id, code: b.code, lastId: st.lastId };
    save(st);
    setStatus(b.status || 'pending');
    clearTimeout(timer);
    timer = setTimeout(check, 5000);   // poll fast until you approve
    return info();
  }

  // Pending: poll until you approve. Active/off: a slow heartbeat notices a switch-off or a restart.
  async function check() {
    clearTimeout(timer);
    if (st.token) {
      const r = await call('GET', 'me');
      if (r.status === 200) setStatus(r.body.status || 'active');
    }
    if (!stopped) timer = setTimeout(check, status === 'pending' || status === 'down' ? 5000 : 60_000);
  }

  // ---------- the stream ----------
  function closeStream() { streamAbort?.abort(); streamAbort = null; }

  async function openStream() {
    if (streamAbort || stopped) return;
    const ctl = new AbortController();
    streamAbort = ctl;
    try {
      const after = st.lastId ? `?after=${encodeURIComponent(st.lastId)}` : '';
      const r = await fetch(`${BASE}/api/client/stream${after}`, { headers: { ...auth(), Accept: 'text/event-stream' }, signal: ctl.signal });
      if (!r.ok) throw new Error(`stream ${r.status}`);
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          let event = 'message', data = '', id = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trimStart();
            else if (line.startsWith('id:')) id = line.slice(3).trim();
          }
          if (data) onEvent(event, id, data);
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
      console.warn('[peerlink] stream dropped:', e.message);
    }
    if (streamAbort === ctl) streamAbort = null;
    // Dropped (daemon restart): re-check status, which reopens the stream when active.
    if (!stopped) setTimeout(() => { if (stopped) return; if (status === 'active') openStream(); else check(); }, 3000);
  }

  function onEvent(event, id, data) {
    let d; try { d = JSON.parse(data); } catch { return; }
    if (event === 'inbox') { inbox = d.items || d; broadcast('pl-inbox', inbox); approvalPush(inbox); return; }
    if (event === 'update') { broadcast('pl-update', d); return; }
    if (event === 'session') { broadcast('pl-session', d); promptPush(d); return; }
    if (event === 'transcript') { broadcast('pl-transcript', d); return; }
    if (event !== 'message') return;
    broadcast('pl-message', d);
    const fresh = num(d.id) > num(st.lastId);
    if (fresh) { st.lastId = d.id; save(st); }
    if (fresh && d.needs_answer && Date.now() / 1000 - (d.ts || 0) < PUSH_MAX_AGE_S) notify(d);
  }

  // Another machine's Claude waits on a prompt: tell the phone once per prompt. This PC's own
  // prompts already come through the local hooks.
  const prompted = new Map();   // agent id -> prompt id last pushed
  function promptPush(row) {
    if (link.id === 'local' || !row?.id || link.selfPush) return;   // selfPush: that machine pushes to the phone itself
    const pid = row.prompt?.id || '';
    if (!pid || row.gone) { prompted.delete(row.id); return; }
    if (prompted.get(row.id) === pid) return;
    prompted.set(row.id, pid);
    if (Date.now() / 1000 - (row.prompt.at || 0) > PUSH_MAX_AGE_S) return;
    const what = row.prompt.kind === 'question' ? 'asks you' : row.prompt.kind === 'plan' ? 'has a plan for you' : `wants to use ${row.prompt.tool || 'a tool'}`;
    push.send({
      type: 'alert',
      title: `[${link.label}] ${row.name || 'An agent'} ${what}`,
      body: String(row.prompt.summary || '').replace(/\s+/g, ' ').slice(0, 180),
      tag: `pl-prompt-${link.id}-${row.id}`,
      data: { hash: '#/' },
    }, { kind: 'needs' }).catch((e) => console.warn('[peerlink] push failed', e.message));
  }

  function notify(m) {
    if (link.selfPush) return;
    const body = String(m.text || '').replace(/\s+/g, ' ').slice(0, 180);
    const opts = (m.options || []).slice(0, 2);   // Android shows at most two notification buttons
    push.send({
      type: 'alert',
      title: `${link.id === 'local' ? '' : `[${link.label}] `}${m.from_name || 'An agent'} ${m.kind === 'task' ? 'gave you a task' : 'asks'}`,
      body, tag: `pl-${link.id}-${m.id}`,
      data: { hash: link.id === 'local' ? '#/pl' : `#/pl/${encodeURIComponent(link.id)}`, plMessage: m.id, plLink: link.id, plOptions: opts },
      actions: opts.map((o, i) => ({ action: `opt${i}`, title: o.slice(0, 30) })),
    }, { kind: 'inbox' }).catch((e) => console.warn('[peerlink] push failed', e.message));
  }

  // A new approval in that machine's Inbox (a start, a schedule, a release): questions and tasks come as
  // messages (notify), approvals only here. The first list after connecting only notes what's open.
  let seenApprovals = null;
  function approvalPush(items) {
    if (link.selfPush || !Array.isArray(items)) return;
    const now = items.filter((i) => i.kind === 'approval' && !i.pairing).map((i) => i);
    const first = !seenApprovals;
    const was = seenApprovals || new Set();
    seenApprovals = new Set(now.map((i) => i.id));
    if (first) return;
    for (const i of now) {
      if (was.has(i.id)) continue;
      push.send({
        type: 'alert',
        title: `${link.id === 'local' ? '' : `[${link.label}] `}${i.who || 'peerlink'} needs your approval`,
        body: String(i.title || i.text || '').replace(/\s+/g, ' ').slice(0, 180),
        tag: `pl-${link.id}-${i.id}`,
        data: { hash: link.id === 'local' ? '#/pl' : `#/pl/${encodeURIComponent(link.id)}` },
      }, { kind: 'inbox' }).catch((e) => console.warn('[peerlink] push failed', e.message));
    }
  }

  // ---------- answering ----------
  // A question's option like "Approve c10" decides that approval (as tapping it on Discord does),
  // then the option is sent as the reply, so the agent sees the answer too.
  async function answer(id, text) {
    const t = String(text || '').trim();
    if (!t) return { status: 400, body: { error: 'empty answer' } };
    const m = t.match(/^(approve|deny)\s+([a-z]\d+)$/i);
    if (m) {
      const item = inbox.find((x) => x.kind === 'approval' && x.id === m[2]);
      if (item) {
        const r = await call('POST', 'inbox', { kind: 'approval', id: item.id, action: m[1].toLowerCase() });
        if (r.status >= 300) return r;
      }
    }
    return call('POST', 'inbox', { kind: 'question', id, action: 'reply', text: t });
  }

  check();

  return {
    link, info, register, answer, call,
    // A WebSocket on that daemon (live terminals): its URL and this pairing's token, for the server's relay.
    // Bytes, not JSON (an image upload, an uploaded image): { status, type, buf }.
    raw: async (method, p, { body, type, timeout = 60_000 } = {}) => {
      if (!st.token) return { status: 409, type: 'application/json', buf: Buffer.from('{"error":"not paired"}') };
      try {
        const r = await fetch(`${BASE}/api/client/${p}`, { method, headers: { ...auth(), ...(type ? { 'Content-Type': type } : {}) }, body, signal: AbortSignal.timeout(timeout) });
        return { status: r.status, type: r.headers.get('content-type') || 'application/octet-stream', buf: Buffer.from(await r.arrayBuffer()) };
      } catch { return { status: 502, type: 'application/json', buf: Buffer.from('{"error":"peerlink daemon not reachable"}') }; }
    },
    wsTarget: (p) => (st.token ? { url: `${BASE.replace(/^http/, 'ws')}/api/client/${p}`, headers: auth() } : null),
    inbox: () => inbox,
    unpair: async () => { closeStream(); forget(); return info(); },
    // Removed from the phone: stop talking to that daemon and drop its token.
    stop({ forget = true } = {}) { stopped = true; clearTimeout(timer); timer = null; closeStream(); if (forget) try { fs.unlinkSync(FILE); } catch {} },
  };
}
