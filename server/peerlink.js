// Read-only view of peerlink through its daemon API (127.0.0.1:7899, X-Peerlink-Key):
// agent names, spaces and leads. phone-companion is a client: it never writes, and it never
// reads ~/.peerlink state files (internal, rewritten under the daemon's lock).
// Daemon down or key missing just means no names are shown.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = process.env.PEERLINK_DIR || path.join(os.homedir(), '.peerlink');
const BASE = process.env.PEERLINK_URL || 'http://127.0.0.1:7899';
const POLL_MS = 5000;

let peers = [];   // live local agents, as /api/peers?local=1 returns them

function key() {
  try { return fs.readFileSync(path.join(DIR, 'key'), 'utf8').trim(); } catch { return null; }
}

async function refresh() {
  const k = key();
  if (!k) return;
  try {
    const r = await fetch(`${BASE}/api/peers?local=1`, { headers: { 'X-Peerlink-Key': k }, signal: AbortSignal.timeout(4000) });
    if (r.ok) peers = (await r.json()).peers || [];
  } catch { /* daemon down: keep the last good list */ }
}
refresh();
setInterval(refresh, POLL_MS).unref();

const norm = (p) => String(p || '').toLowerCase().replace(/[\\/]+$/, '');

// peerlink knows which hc terminal each agent is in ("hc attach t29"). Trust that first:
// a terminal's hc folder is where its shell started, not where Claude runs.
export function peerByTerminal(terminal) {
  if (!terminal) return null;
  return peers.find((p) => String(p.attach || '').trim() === `hc attach ${terminal}`) || null;
}

// -> { name, space, lead } or null
export function peerFor({ sessionId, cwd, terminal }) {
  let agent = peerByTerminal(terminal);
  // The peer id is the Claude session id.
  if (!agent && sessionId) agent = peers.find((p) => p.id === sessionId) || null;
  // No session id yet (no hook since we started): the agent in that folder seen most recently.
  if (!agent && cwd) {
    agent = peers.filter((p) => norm(p.cwd) === norm(cwd)).sort((a, b) => (a.last_seen_s ?? 1e9) - (b.last_seen_s ?? 1e9))[0] || null;
  }
  if (!agent) return null;
  return { name: agent.name, space: agent.space || 'default', lead: !!agent.leads };
}
