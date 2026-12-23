// The peerlink daemons phone-companion talks to, one paired-app client each: this PC's ('local',
// always there) and other machines you add from the phone. The list is kept in
// peerlinks.json ([{id, label, url}]); each machine's token sits in its own peerlink-<id>.json.
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR, settings } from './store.js';
import { makePeerClient } from './peerclient.js';
import { makeCrewClient } from './crewclient.js';

const FILE = path.join(STATE_DIR, 'peerlinks.json');

const load = () => { try { const l = JSON.parse(fs.readFileSync(FILE, 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } };
const save = (l) => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(l, null, 2)); fs.renameSync(FILE + '.tmp', FILE); };

export function makePeerLinks({ push, broadcast }) {
  // A link is a peerlink daemon, or a Crewbell hub (kind: 'crewbell'): same interface either way.
  const makeClient = (link) => (link.kind === 'crewbell' ? makeCrewClient : makePeerClient)({ push, broadcast, link });
  const local = makePeerClient({ push, broadcast });
  // This PC paired from the phone too, and its peerlink alerts the phone itself: kept apart, since
  // peerlinks.json lists only the other machines.
  const localPrefs = settings('local-link.json', { selfPush: false });
  if (localPrefs.get().selfPush) local.link.selfPush = true;
  const clients = new Map([['local', local]]);
  for (const l of load()) clients.set(l.id, makeClient(l));

  const list = () => [...clients.values()].map((c) => c.link).filter((l) => l.id !== 'local');
  const infos = () => [...clients.values()].map((c) => c.info());

  // "100.x.y.z:7899" or "lab-pc" work too: http:// is added, and peerlink's port when none is given.
  function baseOf(url) {
    let raw = String(url || '').trim().replace(/\/+$/, '');
    if (raw && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}${/:\d+$/.test(raw) ? '' : ':7899'}`;
    let u;
    try { u = new URL(raw); } catch { throw Object.assign(new Error('that isn’t a URL (e.g. http://100.64.0.2:7899)'), { status: 400 }); }
    if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('the URL must start with http:// or https://'), { status: 400 });
    return `${u.protocol}//${u.host}`;
  }

  // url may be an invite link (http://<addr>:<port>/pair?invite=pli_…&host=NAME): it pairs at once,
  // and the host names the machine unless a name is given.
  // A Crewbell hub answers /v1/health with name "crewbell"; its pairing link carries ?code=.
  async function isCrewbell(base) {
    try { const r = await fetch(`${base}/v1/health`, { signal: AbortSignal.timeout(4000) }); return r.ok && (await r.json()).name === 'crewbell'; } catch { return false; }
  }

  async function add({ label, url }) {
    let invite = null, host = '';
    try { const iu = new URL(String(url || '').trim()); invite = iu.searchParams.get('invite') || iu.searchParams.get('code'); host = iu.searchParams.get('host') || ''; } catch {}
    const name = String(label || host || '').trim().slice(0, 40);
    const base = baseOf(url);
    if (!name) throw Object.assign(new Error('give the machine a name'), { status: 400 });
    if ([...clients.values()].some((c) => c.link.label.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error('a machine has that name already'), { status: 409 });
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'pc';
    let id = slug === 'local' ? 'local-2' : slug;
    for (let n = 2; clients.has(id); n++) id = `${slug}-${n}`;
    const link = { id, label: name, url: base, ...((await isCrewbell(base)) ? { kind: 'crewbell' } : {}) };
    clients.set(id, makeClient(link));
    save(list());
    console.log(`[pl] added machine ${id} at ${base}`);
    broadcast('pl-links', infos());
    if (invite) return clients.get(id).register({ invite });
    return clients.get(id).info();
  }

  function remove(id) {
    if (id === 'local') throw Object.assign(new Error('this PC’s peerlink can’t be removed'), { status: 400 });
    const c = clients.get(id);
    if (!c) throw Object.assign(new Error('no such machine'), { status: 404 });
    c.stop();
    clients.delete(id);
    save(list());
    console.log(`[pl] removed machine ${id}`);
    broadcast('pl-links', infos());
  }

  // A machine moved (e.g. its peerlink now serves https on another port): same pairing, new address.
  function setUrl(id, url) {
    if (id === 'local') throw Object.assign(new Error('this PC’s peerlink address is fixed'), { status: 400 });
    const c = clients.get(id);
    if (!c) throw Object.assign(new Error('no such machine'), { status: 404 });
    const base = baseOf(url);
    c.stop({ forget: false });
    const link = { ...c.link, url: base };
    clients.set(id, makeClient(link));
    save(list());
    console.log(`[pl] machine ${id} now at ${base}`);
    broadcast('pl-links', infos());
    return clients.get(id).info();
  }

  // A new name for a machine you added (the pairing stays).
  function setLabel(id, label) {
    const name = String(label || '').trim().slice(0, 40);
    if (id === 'local') throw Object.assign(new Error('this PC keeps its name'), { status: 400 });
    const c = clients.get(id);
    if (!c) throw Object.assign(new Error('no such machine'), { status: 404 });
    if (!name) throw Object.assign(new Error('give it a name'), { status: 400 });
    if ([...clients.values()].some((x) => x !== c && x.link.label.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error('a machine has that name already'), { status: 409 });
    c.link.label = name;
    save(list());
    broadcast('pl-links', infos());
    return c.info();
  }

  // The phone found this machine pushing to it itself (peerlink 0.9.147, paired from the phone too): stop ours, or
  // start again when it stops.
  function setSelfPush(id, on) {
    const c = clients.get(id);
    if (!c) throw Object.assign(new Error('no such machine'), { status: 404 });
    if (!!c.link.selfPush === !!on) return { ok: true };
    if (on) c.link.selfPush = true; else delete c.link.selfPush;
    if (id === 'local') localPrefs.set({ selfPush: !!on }); else save(list());
    console.log(`[pl] machine ${id}: ${on ? 'pushes itself, ours off' : 'our pushes back on'}`);
    return { ok: true };
  }

  return { local, get: (id) => clients.get(id || 'local'), infos, add, remove, setUrl, setSelfPush, setLabel };
}
