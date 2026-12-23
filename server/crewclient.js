// phone-companion as a Crewbell client (Crewbell's /v1/client/* API), beside peerclient.js.
// Same interface as makePeerClient, so peerlinks.js, the routes in index.js and the phone don't
// care which hub a link is: this file turns Crewbell's shapes into peerlink's.
//
// Crewbell keeps everything for the user in one Inbox: questions and FYIs point at a message
// (ref_id), the rest (permission, spawn, proposal, workflow gate) are approvals. The phone shows
// questions and FYIs as messages and the rest as approval cards.
//
// The SSE stream (/v1/client/events) only says "something changed": on any event we refetch the
// inbox and recent messages and send the phone what's new. A 20 s resync covers events the hub
// doesn't send yet.
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './store.js';

const APP_NAME = 'phone-companion-server';
const PUSH_MAX_AGE_S = 60 * 60;
const RESYNC_MS = 20_000;
const APPROVAL_KINDS = new Set(['permission', 'spawn', 'proposal', 'workflow_gate']);

const num = (id) => Number(String(id || '').replace(/^\D+/, '')) || 0;
export const crewStateFile = (id) => path.join(STATE_DIR, `crewbell-${id}.json`);

export function makeCrewClient({ push, broadcast: send, link }) {
  const BASE = String(link.url).replace(/\/+$/, '');
  const FILE = crewStateFile(link.id);    // { token, device, lastId }
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const save = (s) => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(s, null, 2)); fs.renameSync(FILE + '.tmp', FILE); };
  let stopped = false;
  const broadcast = (event, data) => {
    if (stopped) return;
    if (event === 'pl-inbox') send(event, { link: link.id, items: data });
    else send(event, event === 'pl-status' ? data : { ...data, link: link.id });
  };
  let st = load();
  let status = st.token ? 'checking' : 'unpaired';   // unpaired | active | down | checking
  let raw = { items: [], messages: [] };              // last fetch from the hub
  let byMsg = new Map();                              // message id -> what the phone has
  let approvals = [];
  let streamAbort = null, timer = null, resyncTimer = null, syncing = null;

  const auth = () => ({ Authorization: `Bearer ${st.token}` });

  async function hub(method, p, body, { timeout = 10_000 } = {}) {
    if (!st.token) return { status: 409, body: { error: 'not paired' } };
    let r;
    try {
      r = await fetch(`${BASE}/v1/client/${p}`, {
        method, headers: { ...auth(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
      });
    } catch { setStatus('down'); return { status: 502, body: { error: 'Crewbell hub not reachable' } }; }
    const out = await r.json().catch(() => ({}));
    if (r.status === 401) forget();
    return { status: r.status, body: out };
  }

  function setStatus(s) {
    if (s === status) return;
    status = s;
    broadcast('pl-status', info());
    if (s === 'active') { openStream(); resync(); } else closeStream();
    // Down: look again in 5 s, not at the next 60 s heartbeat, so a restarted hub is back within seconds.
    if (s === 'down' && !stopped) { clearTimeout(timer); timer = setTimeout(check, 5000); }
  }
  function forget() { st = {}; save(st); setStatus('unpaired'); }
  const info = () => ({ link: link.id, label: link.label, url: BASE, kind: 'crewbell', status });

  // invite: the pairing code the hub shows (Devices, "Pair a device"). It pairs at once.
  async function register({ invite } = {}) {
    if (!invite) return { ...info(), error: 'a Crewbell pairing code is needed' };
    let r;
    try {
      r = await fetch(`${BASE}/v1/client/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: invite, name: APP_NAME }), signal: AbortSignal.timeout(10_000),
      });
    } catch { setStatus('down'); return info(); }
    const b = await r.json().catch(() => ({}));
    if (!r.ok || !b.token) return { ...info(), error: b.error || `pairing failed (${r.status})` };
    st = { token: b.token, device: b.device_id, lastId: st.lastId };
    save(st);
    setStatus('active');
    return info();
  }

  // A slow heartbeat notices a revoke (401) or the hub coming back.
  async function check() {
    clearTimeout(timer);
    if (st.token) {
      const r = await hub('GET', 'me');
      if (r.status === 200) setStatus('active');
    }
    if (!stopped) timer = setTimeout(check, status === 'down' ? 5000 : 60_000);
  }

  // ---------- Crewbell -> peerlink shapes ----------
  const nameOf = (agentId) => raw.messages.find((m) => m.from_agent_id === agentId)?.from_name || agentId || 'an agent';

  function toMessage(m, item) {
    const open = item?.status === 'open';
    const question = !!m.expects_reply || item?.kind === 'question';
    const state = question ? (open ? 'open' : item ? (item.status === 'dismissed' ? 'dismissed' : 'answered') : 'open')
      : (open ? 'unread' : 'read');
    return {
      id: m.id, ts: m.ts, from: m.from_agent_id, from_name: m.from_name, text: m.text,
      kind: m.kind === 'task' ? 'task' : question ? 'question' : 'info',
      options: m.options || [], needs_answer: question && open, state,
      default: item?.default || undefined, default_after: item?.default_after || undefined,
      reply_to: m.reply_to, files: m.files, inbox_id: item?.id,
    };
  }
  const toApproval = (i) => ({
    kind: 'approval', id: i.id, who: nameOf(i.agent_id), title: i.title, text: i.body,
    options: i.options || [], ts: i.created_at, crewbell_kind: i.kind,
  });

  async function fetchAll() {
    const [box, feed] = await Promise.all([hub('GET', 'inbox?status=all'), hub('GET', 'messages?limit=200')]);
    if (box.status !== 200 || feed.status !== 200) return false;
    // Oldest first, so lastId only moves forward while we walk the list.
    const mine = (feed.body.messages || []).filter((m) => m.to_kind === 'user').sort((a, b) => num(a.id) - num(b.id));
    raw = { items: box.body.items || [], messages: mine };
    return true;
  }
  const itemFor = (msgId) => raw.items.find((i) => i.ref_id === msgId && (i.kind === 'question' || i.kind === 'fyi' || i.kind === 'task'));

  // Refetch and tell the phone what changed (new or changed messages, the approvals list).
  function resync() {
    if (syncing || stopped || status !== 'active') return syncing;
    syncing = (async () => {
      if (!(await fetchAll())) return;
      for (const m of raw.messages) {
        const x = toMessage(m, itemFor(m.id));
        const was = byMsg.get(m.id);
        byMsg.set(m.id, x);
        if (!was) {
          broadcast('pl-message', x);
          const fresh = num(m.id) > num(st.lastId);
          if (fresh) { st.lastId = m.id; save(st); }
          if (fresh && (x.needs_answer || x.kind === 'task') && Date.now() / 1000 - (m.ts || 0) < PUSH_MAX_AGE_S) notify(x);
        } else if (was.state !== x.state || was.needs_answer !== x.needs_answer) {
          broadcast('pl-update', { id: x.id, state: x.state, needs_answer: x.needs_answer });
        }
      }
      const next = raw.items.filter((i) => i.status === 'open' && APPROVAL_KINDS.has(i.kind)).map(toApproval);
      if (JSON.stringify(next) !== JSON.stringify(approvals)) { approvalPush(next); approvals = next; broadcast('pl-inbox', approvals); }
    })().finally(() => { syncing = null; });
    return syncing;
  }

  // ---------- the stream ----------
  function closeStream() { streamAbort?.abort(); streamAbort = null; clearInterval(resyncTimer); resyncTimer = null; }

  async function openStream() {
    if (streamAbort || stopped) return;
    const ctl = new AbortController();
    streamAbort = ctl;
    clearInterval(resyncTimer);
    resyncTimer = setInterval(resync, RESYNC_MS);
    try {
      const r = await fetch(`${BASE}/v1/client/events`, { headers: { ...auth(), Accept: 'text/event-stream' }, signal: ctl.signal });
      if (r.status === 401) { forget(); return; }
      if (!r.ok) throw new Error(`stream ${r.status}`);
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^event:/m.test(block)) resync();   // ready, message, update, inbox: all mean "look again"
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
      console.warn('[crewbell] stream dropped:', e.message);
    }
    if (streamAbort === ctl) streamAbort = null;
    if (!stopped) setTimeout(() => { if (stopped) return; if (status === 'active') openStream(); else check(); }, 3000);
  }

  // ---------- push ----------
  const where = () => `#/pl/${encodeURIComponent(link.id)}`;
  function notify(m) {
    if (link.selfPush) return;
    const opts = (m.options || []).slice(0, 2);   // Android shows at most two notification buttons
    push.send({
      type: 'alert',
      title: `[${link.label}] ${m.from_name || 'An agent'} ${m.kind === 'task' ? 'gave you a task' : 'asks'}`,
      body: String(m.text || '').replace(/\s+/g, ' ').slice(0, 180), tag: `pl-${link.id}-${m.id}`,
      data: { hash: where(), plMessage: m.id, plLink: link.id, plOptions: opts },
      actions: opts.map((o, i) => ({ action: `opt${i}`, title: o.slice(0, 30) })),
    }, { kind: 'inbox' }).catch((e) => console.warn('[crewbell] push failed', e.message));
  }
  let seenApprovals = null;
  function approvalPush(items) {
    if (link.selfPush) return;
    const first = !seenApprovals;
    const was = seenApprovals || new Set();
    seenApprovals = new Set(items.map((i) => i.id));
    if (first) return;   // the first list after connecting only notes what's open
    for (const i of items) {
      if (was.has(i.id)) continue;
      push.send({
        type: 'alert', title: `[${link.label}] ${i.who} needs your approval`,
        body: String(i.title || i.text || '').replace(/\s+/g, ' ').slice(0, 180),
        tag: `pl-${link.id}-${i.id}`, data: { hash: where() },
      }, { kind: 'inbox' }).catch((e) => console.warn('[crewbell] push failed', e.message));
    }
  }

  // ---------- answering ----------
  const resolve = async (itemId, resolution) => {
    const r = await hub('POST', `inbox/${encodeURIComponent(itemId)}/resolve`, { resolution });
    resync();
    return r;
  };
  // A question's answer resolves its Inbox item (Crewbell routes it to the agent). Anything
  // else is a reply to that agent.
  async function answer(id, text) {
    const t = String(text || '').trim();
    if (!t) return { status: 400, body: { error: 'empty answer' } };
    if (!raw.messages.length) await fetchAll();
    const item = itemFor(id);
    if (item && item.status === 'open') return resolve(item.id, t);
    const m = raw.messages.find((x) => x.id === id);
    if (!m) return { status: 404, body: { error: 'no such message' } };
    const r = await hub('POST', 'messages', { to: m.from_agent_id, text: t, reply_to: id });
    resync();
    return r;
  }

  // The routes in index.js speak peerlink's client API: translate the ones Crewbell has.
  async function call(method, p, body) {
    const [route, query = ''] = String(p).split('?');
    const q = new URLSearchParams(query);
    if (route === 'me' && method === 'GET') {
      const r = await hub('GET', 'me');
      return r.status === 200 ? { status: 200, body: { ...r.body, status: 'active', hub: 'crewbell' } } : r;
    }
    if (route === 'inbox' && method === 'GET') {
      if (status === 'active') await resync();
      return { status: 200, body: { items: approvals } };
    }
    if (route === 'inbox' && method === 'POST') {
      const item = raw.items.find((i) => i.id === body?.id);
      if (!item) return { status: 404, body: { error: 'no such inbox item' } };
      const want = body.action === 'reply' ? body.text : body.action;
      const opt = (item.options || []).find((o) => o.toLowerCase().startsWith(String(want || '').toLowerCase()));
      return resolve(item.id, opt || String(want || '').replace(/^./, (c) => c.toUpperCase()));
    }
    if (route === 'messages' && method === 'GET') {
      if (status === 'active') await resync();
      const after = num(q.get('after'));
      const list = [...byMsg.values()].filter((m) => !after || num(m.id) > after).sort((a, b) => b.ts - a.ts);
      return { status: 200, body: { messages: list.slice(0, Number(q.get('limit')) || 200) } };
    }
    let m = route.match(/^messages\/([^/]+)\/(read|dismiss)$/);
    if (m && method === 'POST') {
      const item = itemFor(m[1]);
      if (m[2] === 'read' || !item || item.status !== 'open') return { status: 200, body: { ok: true } };
      return resolve(item.id, 'Dismissed');
    }
    if (route === 'send' && method === 'POST') {
      const r = await hub('POST', 'messages', { to: body?.to, text: body?.text });
      resync();
      return r;
    }
    if (route === 'peers' && method === 'GET') {
      const r = await hub('GET', 'agents');
      if (r.status !== 200) return r;
      const peers = (r.body.agents || []).filter((a) => a.status !== 'retired').map((a) => ({
        id: a.id, name: a.canonical_name, cwd: a.cwd, space: a.space, role: a.role, summary: a.summary || a.headline,
        branch: a.branch, model: a.model, effort: a.effort, busy: a.busy, status: a.status,
        live: a.status === 'online' || a.status === 'live', cli: a.cli_kind, run_style: a.run_style,
      }));
      return { status: 200, body: { peers } };
    }
    if (route === 'tasks' && method === 'GET') return hub('GET', `tasks${query ? `?${query}` : ''}`);
    return { status: 501, body: { error: 'not available on Crewbell yet' } };
  }

  check();

  return {
    link, info, register, answer, call,
    raw: async () => ({ status: 501, type: 'application/json', buf: Buffer.from('{"error":"not available on Crewbell yet"}') }),
    wsTarget: () => null,
    inbox: () => approvals,
    unpair: async () => { closeStream(); forget(); return info(); },
    stop({ forget: drop = true } = {}) { stopped = true; clearTimeout(timer); timer = null; closeStream(); if (drop) try { fs.unlinkSync(FILE); } catch {} },
  };
}
