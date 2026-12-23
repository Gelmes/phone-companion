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
import { createCrewCore } from '../public/crewcore.js';

const APP_NAME = 'phone-companion-server';
const PUSH_MAX_AGE_S = 60 * 60;
const RESYNC_MS = 20_000;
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
  let streamAbort = null, timer = null, resyncTimer = null;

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

  // ---------- Crewbell -> peerlink shapes (public/crewcore.js, shared with the phone) ----------
  const core = createCrewCore({
    hub, emit: (e, d) => broadcast(`pl-${e}`, d), active: () => !stopped && status === 'active',
    lastId: () => st.lastId, setLastId: (id) => { st.lastId = id; save(st); },
    onFresh: (x, m) => { if (Date.now() / 1000 - (m.ts || 0) < PUSH_MAX_AGE_S) notify(x); },
    onApprovals: (next, first) => { if (!first) approvalPush(next, core.approvals()); },
  });
  const resync = () => core.resync();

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
  function approvalPush(items, before) {
    if (link.selfPush) return;
    const was = new Set(before.map((i) => i.id));
    for (const i of items) {
      if (was.has(i.id)) continue;
      push.send({
        type: 'alert', title: `[${link.label}] ${i.who} needs your approval`,
        body: String(i.title || i.text || '').replace(/\s+/g, ' ').slice(0, 180),
        tag: `pl-${link.id}-${i.id}`, data: { hash: where() },
      }, { kind: 'inbox' }).catch((e) => console.warn('[crewbell] push failed', e.message));
    }
  }

  check();

  return {
    link, info, register, answer: core.answer, call: (method, p, body) => core.call(method, p, body),
    raw: async () => ({ status: 501, type: 'application/json', buf: Buffer.from('{"error":"not available on Crewbell yet"}') }),
    wsTarget: () => null,
    inbox: () => core.approvals(),
    unpair: async () => { closeStream(); forget(); return info(); },
    stop({ forget: drop = true } = {}) { stopped = true; clearTimeout(timer); timer = null; closeStream(); if (drop) try { fs.unlinkSync(FILE); } catch {} },
  };
}
