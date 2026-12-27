// Machines this phone pairs with itself: the app calls that machine's peerlink directly
// (https://<machine>.ts.net:7899, peerlink 0.9.143+ "Set up HTTPS with Tailscale"), with its own token,
// and no phone-companion server in between. Step 1 of docs/peerlink-app-api.md.
//
// Kept in this phone's localStorage: [{ id, label, url, token, lastId }]. The token is this phone's
// own pairing with that daemon (name pc-phone-xxxx), apart from any server's.
//
// A copy (url, token, label) also sits in IndexedDB, where the service worker reads it to answer a prompt from its
// notification (Allow / Deny) with the app closed.
//
// A Crewbell hub (kind 'crewbell', paired with its 8-character code) is a direct machine too: its calls go
// through crewcore.js, which speaks Crewbell's /v1/client/* in peerlink's shapes, and its alerts come from
// the hub (Web Push), not from any phone-companion server.
import { createCrewCore } from './crewcore.js';

const KEY = 'pc.direct';
const NAME_KEY = 'pc.direct.name';

const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const write = (list) => { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch {} mirror(list); };

// IndexedDB "pc" › store "kv" › key "direct": [{ id, label, url, token }]. Same layout in sw.js.
function mirror(list) {
  try {
    const req = indexedDB.open('pc', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(list.map(({ id, label, url, token, kind }) => ({ id, label, url, token, kind })), 'direct');
      tx.oncomplete = () => db.close();
    };
  } catch {}
}
mirror(read());

// One name per phone, so pairing again replaces this phone's pairing and nothing else's.
function appName() {
  try {
    let n = localStorage.getItem(NAME_KEY);
    if (!n) {
      const r = crypto.getRandomValues(new Uint8Array(3));
      n = `pc-phone-${[...r].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 5)}`;
      localStorage.setItem(NAME_KEY, n);
    }
    return n;
  } catch { return 'pc-phone'; }
}

export const isDirectUrl = (u) => /^https:\/\//i.test(String(u || '').trim());
// A Crewbell pairing link: …/pair?code=XXXXXXXX (Devices › Pair a phone on the hub).
export const isCrewLink = (u) => /[?&]code=[0-9a-f]{8}\b/i.test(String(u || ''));

// Invite link -> { base, invite, host }. Accepts https://host:port/pair?invite=pli_…&host=NAME.
export function parseInvite(text) {
  const s = String(text || '').trim();
  try {
    const u = new URL(s);
    return { base: `${u.protocol}//${u.host}`, invite: u.searchParams.get('invite') || '', host: u.searchParams.get('host') || u.hostname.split('.')[0] };
  } catch { return null; }
}

export function createDirect({ onStatus, onEvent, onList }) {
  const machines = new Map(read().map((m) => [m.id, { ...m, status: 'checking' }]));
  const streams = new Map();   // id -> AbortController
  const timers = new Map();
  const save = () => write([...machines.values()].map(({ id, label, url, token, lastId, grants, kind, device }) => ({ id, label, url, token, lastId, grants, kind, device })));
  const info = (m) => ({ link: m.id, label: m.label, url: m.url, status: m.status, direct: true, kind: m.kind || 'peerlink' });
  const isCrew = (m) => m?.kind === 'crewbell';

  // ---------- a Crewbell hub: its calls to /v1/client/*, translated by crewcore.js ----------
  const cores = new Map();   // id -> crewcore
  async function hubFetch(m, method, path, body, timeout = 15_000) {
    let r;
    try {
      r = await fetch(`${m.url}/v1/client/${path}`, {
        method, headers: { Authorization: `Bearer ${m.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (e.name !== 'TimeoutError') setStatus(m, 'down');
      return { status: 502, body: { error: `${m.label} isn’t reachable` } };
    }
    const b = await r.json().catch(() => ({}));
    if (r.status === 401) { setStatus(m, 'unpaired'); m.token = ''; save(); }
    return { status: r.status, body: b };
  }
  function coreOf(m) {
    let c = cores.get(m.id);
    if (!c) {
      c = createCrewCore({
        hub: (method, path, body) => hubFetch(m, method, path, body),
        emit: (event, d) => onEvent?.(m.id, event, d),
        active: () => m.status === 'active' && machines.get(m.id) === m,
        lastId: () => m.lastId, setLastId: (id) => { m.lastId = id; save(); },
      });
      cores.set(m.id, c);
    }
    return c;
  }

  function setStatus(m, status, extra = {}) {
    const was = m.status;
    m.status = status;
    Object.assign(m, extra);
    if (was !== status) onStatus?.(info(m));
  }

  async function call(id, method, path, body, { timeout = 15_000 } = {}) {
    const m = machines.get(id);
    if (!m?.token) throw Object.assign(new Error('not paired'), { status: 409 });
    if (isCrew(m)) {
      const r = await coreOf(m).call(method, path, body);
      if (r.status === 502) throw Object.assign(new Error(r.body.error), { status: 502 });
      if (r.status < 200 || r.status >= 300) throw Object.assign(new Error(r.body?.error || `HTTP ${r.status}`), { body: r.body, status: r.status });
      return r.body;
    }
    let r;
    try {
      r = await fetch(`${m.url}/api/client/${path}`, {
        method,
        headers: { Authorization: `Bearer ${m.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (e.name !== 'TimeoutError') setStatus(m, 'down');
      throw Object.assign(new Error(`${m.label} isn’t reachable`), { status: 502 });
    }
    const b = await r.json().catch(() => ({}));
    if (r.status === 401) { setStatus(m, 'unpaired'); m.token = ''; save(); }
    else if (r.status === 403 && b.status) setStatus(m, b.status);
    else if (r.status === 403 && /another address/i.test(b.error || '')) { setStatus(m, 'unpaired'); m.token = ''; save(); }
    if (!r.ok) throw Object.assign(new Error(b.error || `HTTP ${r.status}`), { body: b, status: r.status });
    return b;
  }

  // Bytes in or out (an image upload, an uploaded image): the raw Response, errors thrown as call() does.
  async function raw(id, method, path, { body, type, timeout = 60_000 } = {}) {
    const m = machines.get(id);
    if (!m?.token) throw Object.assign(new Error('not paired'), { status: 409 });
    if (isCrew(m)) throw Object.assign(new Error('not available on Crewbell yet'), { status: 501 });
    let r;
    try {
      r = await fetch(`${m.url}/api/client/${path}`, { method, headers: { Authorization: `Bearer ${m.token}`, ...(type ? { 'Content-Type': type } : {}) }, body, signal: AbortSignal.timeout(timeout) });
    } catch { throw Object.assign(new Error(`${m.label} isn’t reachable`), { status: 502 }); }
    if (!r.ok) { const b = await r.json().catch(() => ({})); throw Object.assign(new Error(b.error || `HTTP ${r.status}`), { body: b, status: r.status }); }
    return r;
  }

  // ---------- the stream: one per machine, fetch-read (EventSource can't send the token) ----------
  function closeStream(id) { streams.get(id)?.abort(); streams.delete(id); clearInterval(resyncs.get(id)); resyncs.delete(id); }
  const resyncs = new Map();   // id -> the 20 s resync of a Crewbell hub while its stream is open

  // A Crewbell hub's stream only says "something changed": any event means look again.
  async function openCrewStream(m) {
    const ctl = new AbortController();
    streams.set(m.id, ctl);
    const core = coreOf(m);
    clearInterval(resyncs.get(m.id));
    resyncs.set(m.id, setInterval(() => core.resync(), 20_000));
    try {
      const r = await fetch(`${m.url}/v1/client/events`, { headers: { Authorization: `Bearer ${m.token}`, Accept: 'text/event-stream' }, signal: ctl.signal });
      if (r.status === 401) { setStatus(m, 'unpaired'); m.token = ''; save(); }
      if (!r.ok) throw new Error(`stream ${r.status}`);
      setStatus(m, 'active');
      core.resync();
      const rd = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^event:/m.test(block)) core.resync();
        }
      }
    } catch { if (ctl.signal.aborted) return; }
    if (streams.get(m.id) === ctl) { streams.delete(m.id); clearInterval(resyncs.get(m.id)); resyncs.delete(m.id); }
    schedule(m.id, 3000);
  }

  async function openStream(id) {
    const m = machines.get(id);
    if (!m?.token || streams.has(id)) return;
    if (isCrew(m)) return openCrewStream(m);
    const ctl = new AbortController();
    streams.set(id, ctl);
    try {
      const after = m.lastId ? `?after=${encodeURIComponent(m.lastId)}` : '';
      const r = await fetch(`${m.url}/api/client/stream${after}`, { headers: { Authorization: `Bearer ${m.token}`, Accept: 'text/event-stream' }, signal: ctl.signal });
      if (!r.ok) throw new Error(`stream ${r.status}`);
      setStatus(m, 'active');
      const rd = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          let event = 'message', data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trimStart();
          }
          if (!data) continue;
          let d; try { d = JSON.parse(data); } catch { continue; }
          if (event === 'message' && d.id && Number(String(d.id).replace(/\D/g, '')) > Number(String(m.lastId || '').replace(/\D/g, '') || 0)) { m.lastId = d.id; save(); }
          onEvent?.(id, event, d);
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
    }
    if (streams.get(id) === ctl) streams.delete(id);
    // Dropped (daemon restart, phone asleep): check again soon.
    schedule(id, 3000);
  }

  function schedule(id, ms) {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => check(id), ms));
  }
  async function check(id) {
    const m = machines.get(id);
    if (!m) return;
    if (!m.token) { setStatus(m, 'unpaired'); return; }
    try {
      const me = await call(id, 'GET', 'me', null, { timeout: 8000 });
      setStatus(m, me.status || 'active');
      if (m.status === 'active') openStream(id);
    } catch { /* status set by call() */ }
    schedule(id, m.status === 'active' ? 60_000 : 10_000);
  }

  // Pair with an invite (https link). Returns the machine's info, or throws with peerlink's error.
  // Pair with a Crewbell hub's code link (https://<hub>.ts.net:7902/pair?code=XXXXXXXX).
  async function pairCrew(text, label) {
    const u = new URL(String(text).trim());
    const base = `${u.protocol}//${u.host}`;
    const code = u.searchParams.get('code');
    let r;
    try {
      r = await fetch(`${base}/v1/client/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: appName() }), signal: AbortSignal.timeout(15_000) });
    } catch (e) { throw new Error(`Can’t reach ${base} (${e?.name === "TimeoutError" ? "timed out" : e?.message || e}): is the hub published on Tailscale (tailscale serve) and allowing this app?`); }
    const b = await r.json().catch(() => ({}));
    if (!r.ok || !b.token) throw new Error(b.error || `pairing failed (${r.status})`);
    let m = [...machines.values()].find((x) => x.url === base);
    if (!m) { m = { id: 'd-crewbell', status: 'checking' }; while (machines.has(m.id)) m.id += 'x'; }
    Object.assign(m, { kind: 'crewbell', label: (label || '').trim() || m.label || 'Crewbell', url: base, token: b.token, device: b.device_id, lastId: m.lastId || '', grants: [] });
    machines.set(m.id, m);
    cores.delete(m.id);
    save();
    closeStream(m.id);
    onList?.();
    setStatus(m, 'checking');
    check(m.id);
    return { ...info(m), grants: [] };
  }

  async function pair(text, label) {
    if (isCrewLink(text) && isDirectUrl(text)) return pairCrew(text, label);
    const p = parseInvite(text);
    if (!p || !isDirectUrl(p.base)) throw new Error('That isn’t an https invite link');
    if (!p.invite) throw new Error('The link has no invite in it: make one in that machine’s peerlink (Setup › Invite an app)');
    const body = { name: appName(), invite: p.invite, scopes: ['drive'], origin: location.origin };
    let r;
    try {
      r = await fetch(`${p.base}/api/client/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
      if (r.status === 400) {   // an older daemon without the drive scope
        delete body.scopes;
        r = await fetch(`${p.base}/api/client/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
      }
    } catch (e) { throw new Error(`Can’t reach ${p.base} (${e?.name === "TimeoutError" ? "timed out" : e?.message || e}): is HTTPS set up in that machine’s peerlink (Setup › Set up HTTPS with Tailscale)?`); }
    const b = await r.json().catch(() => ({}));
    if (!r.ok || !b.token) throw new Error(b.error || `pairing failed (${r.status})`);
    // One entry per address: pairing again replaces it.
    let m = [...machines.values()].find((x) => x.url === p.base);
    if (!m) { m = { id: `d-${p.host.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'pc'}`, status: 'checking' }; while (machines.has(m.id)) m.id += 'x'; }
    // grants (peerlink 0.9.149): what the invite allowed besides scopes, e.g. "push" = may send alerts here, no OK on screen.
    Object.assign(m, { label: (label || '').trim() || m.label || p.host, url: p.base, token: b.token, lastId: m.lastId || '', grants: Array.isArray(b.grants) ? b.grants : [] });
    machines.set(m.id, m);
    save();
    closeStream(m.id);
    onList?.();
    setStatus(m, 'checking');
    check(m.id);
    return { ...info(m), grants: m.grants };
  }

  function setUrl(id, url) {
    const m = machines.get(id);
    if (!m) throw new Error('no such machine');
    let u;
    try { u = new URL(String(url || '').trim()); } catch { throw new Error('that isn’t a URL'); }
    if (u.protocol !== 'https:') throw new Error('a machine paired from the phone needs an https:// address');
    m.url = `${u.protocol}//${u.host}`;
    save();
    closeStream(id);
    onList?.();
    check(id);
    return info(m);
  }

  function setLabel(id, label) {
    const m = machines.get(id);
    const name = String(label || '').trim().slice(0, 40);
    if (!m) throw new Error('no such machine');
    if (!name) throw new Error('give it a name');
    m.label = name;
    save();
    onList?.();
    return info(m);
  }

  function remove(id) {
    closeStream(id);
    cores.delete(id);
    clearTimeout(timers.get(id));
    machines.delete(id);
    save();
    onList?.();
  }

  // Back in the foreground: streams die while the phone sleeps.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    for (const id of machines.keys()) if (!streams.has(id)) check(id);
  });

  return {
    list: () => [...machines.values()].map(info),
    has: (id) => machines.has(id),
    call, raw, pair, remove, setUrl, setLabel,
    start() { for (const id of machines.keys()) check(id); },
  };
}
