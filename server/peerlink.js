// Read-only view of peerlink through its daemon API (127.0.0.1:7899, X-Peerlink-Key):
// agent names, spaces and leads. phone-companion is a client: it never writes, and it never
// reads ~/.peerlink state files (internal, rewritten under the daemon's lock).
// Daemon down or key missing just means no names are shown.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = process.env.PEERLINK_DIR || path.join(os.homedir(), '.peerlink');
const BASE = process.env.PEERLINK_URL || 'http://127.0.0.1:7899';
// Each roster read past peerlink's 5 s cache starts a process on the PC (hc ls), so poll slowly and
// refresh on demand instead (refreshSoon: a terminal came or went, or the drawer asked for its list).
const POLL_MS = 30_000;
const MIN_GAP_MS = 5000;

let peers = [];   // live local agents, as /api/peers?local=1 returns them

function key() {
  try { return fs.readFileSync(path.join(DIR, 'key'), 'utf8').trim(); } catch { return null; }
}

// peerlink 0.9.127+: one row per running agent with its hc terminal, herdr place, the panes that
// only view it (`hc attach`) and any duplicate Claude processes. null = older daemon (404) or
// none yet: the old matching (foreground argv, session id) is used then.
let roster = null;

let last = 0, timer = null;
async function refresh() {
  last = Date.now();
  const k = key();
  if (!k) return;
  const get = (p) => fetch(`${BASE}${p}`, { headers: { 'X-Peerlink-Key': k }, signal: AbortSignal.timeout(4000) });
  try {
    const r = await get('/api/peers?local=1');
    if (r.ok) peers = (await r.json()).peers || [];
  } catch { /* daemon down: keep the last good list */ }
  try {
    const before = JSON.stringify(roster);
    const r = await get('/api/roster');
    if (r.ok) roster = (await r.json()).agents || [];
    else if (r.status === 404) roster = null;
    if (JSON.stringify(roster) !== before) for (const fn of listeners) fn();
  } catch { /* keep the last good roster */ }
}
const listeners = new Set();
// Called when the roster changed (names, places, viewers, duplicates).
export const onRoster = (fn) => listeners.add(fn);

export const hasRoster = () => Array.isArray(roster);
export const rosterRows = () => roster || [];
// The roster row for the agent running in this terminal.
export const rosterAgent = (terminal) => (terminal && roster?.find((a) => a.terminal === terminal)) || null;
// The roster row this terminal is only a view of (a pane running `hc attach` on it).
export const rosterViewed = (terminal) => (terminal && roster?.find((a) => (a.viewers || []).some((v) => v.terminal === terminal))) || null;
// At most one read per MIN_GAP_MS; calls in between share the next one.
export function refreshSoon() {
  if (timer) return;
  const wait = Math.max(0, last + MIN_GAP_MS - Date.now());
  timer = setTimeout(() => { timer = null; refresh(); }, wait);
  timer.unref?.();
}
refresh();
setInterval(() => { if (Date.now() - last >= POLL_MS - 1000) refresh(); }, POLL_MS).unref();


// peerlink knows which hc terminal each agent is in ("hc attach t29"). Trust that first:
// a terminal's hc folder is where its shell started, not where Claude runs.
export function peerByTerminal(terminal) {
  if (!terminal) return null;
  const r = rosterAgent(terminal);
  if (r) return { ...(peers.find((p) => p.id === r.sid) || {}), id: r.sid, name: r.name, space: r.space, cwd: r.cwd };
  if (hasRoster()) return null;   // the roster is the whole truth: a terminal not in it runs no agent
  return peers.find((p) => String(p.attach || '').trim() === `hc attach ${terminal}`) || null;
}

// -> { name, space, lead } or null. Never matched by folder: several agents share one.
export function peerFor({ sessionId, terminal }) {
  let agent = peerByTerminal(terminal);
  // The peer id is the Claude session id.
  if (!agent && sessionId && !hasRoster()) agent = peers.find((p) => p.id === sessionId) || null;
  if (!agent) return null;
  return { name: agent.name, space: agent.space || 'default', lead: !!agent.leads };
}
