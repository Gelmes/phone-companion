// Live session model: hc terminals running claude-code, enriched by hook events.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { hc } from './hc.js';
import { collection } from './store.js';
import { newestTranscript, projectDir } from './transcript.js';

import { peerFor, peerByTerminal, hasRoster, rosterRows, rosterAgent, rosterViewed, refreshSoon } from './peerlink.js';

// `hc attach [opts] <target>` -> target, else null.
function attachTarget(argv) {
  if (!argv || argv.length < 3 || !/^hc(\.exe)?$/i.test(path.win32.basename(argv[0])) || argv[1] !== 'attach') return null;
  const last = argv[argv.length - 1];
  return last.startsWith('-') ? null : last;
}

// terminal -> transcript, learned from hooks; survives server restarts.
const known = collection('terminals.json');

const tailText = (s, n = 280) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Last assistant text in a Claude Code transcript (.jsonl). Reads only the file's tail.
export function lastAssistantText(transcriptPath) {
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      // Tool output can bury the last reply: widen the window until we find one (max 8 MB).
      for (let len = 256 * 1024; ; len *= 4) {
        const n = Math.min(size, len);
        const buf = Buffer.alloc(n);
        fs.readSync(fd, buf, 0, n, size - n);
        const lines = buf.toString('utf8').split('\n').reverse();
        for (const line of lines) {
          if (!line.includes('"assistant"')) continue;
          let rec;
          try { rec = JSON.parse(line); } catch { continue; }
          if (rec.type !== 'assistant' || rec.isSidechain) continue;
          const parts = (rec.message?.content || []).filter((c) => c.type === 'text').map((c) => c.text);
          if (parts.length) return parts.join('\n').trim();
        }
        if (n >= size || len >= 8 * 1024 * 1024) break;
      }
    } finally { fs.closeSync(fd); }
  } catch { /* missing or unreadable */ }
  return '';
}

const branchCache = new Map(); // cwd -> { branch, at }
function gitBranch(cwd) {
  const hit = branchCache.get(cwd);
  if (hit && Date.now() - hit.at < 30_000) return hit.branch;
  branchCache.set(cwd, { branch: hit?.branch ?? null, at: Date.now() });
  execFile('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { windowsHide: true, timeout: 3000 },
    (err, out) => branchCache.set(cwd, { branch: err ? null : out.trim(), at: Date.now() }));
  return hit?.branch ?? null;
}

export class Sessions extends EventEmitter {
  constructor() {
    super();
    this.terminals = [];          // latest hc snapshot (claude-code only)
    this.byTerminal = new Map();  // terminal address -> { sessionId, lastMessage, lastEvent, at, transcript }
    this.approvals = new Map();   // id -> approval
  }

  start() {
    // `hc events` opens with a full snapshot (including each terminal's foreground process,
    // which `hc ls` leaves out), then sends one per change. `hc ls` only covers the gap.
    const refresh = () => hc.ls().then((t) => this.#setTerminals(t)).catch(() => {});
    refresh();
    hc.follow((ev) => { if (Array.isArray(ev.terminals)) this.#setTerminals(ev.terminals); });
    setInterval(refresh, 15_000); // belt and braces if the event stream stalls
    setTimeout(refresh, 6_000);   // again once peerlink's agents have loaded (isClaude uses them)
  }

  #setTerminals(all) {
    this.fg ||= new Map(); // address -> foreground argv (only events carry it)
    for (const t of all) if (t.foreground) this.fg.set(t.address, t.foreground.argv || []);
    const live = all.filter((t) => t.state === 'live');
    // A herdr pane that runs `hc attach tX` is a window onto tX, not a session of its own.
    this.viewers = new Map(); // target address -> where it is shown
    // peerlink's roster names the viewers outright (herdr reports pwsh, not hc, as their foreground).
    if (hasRoster()) for (const a of rosterRows()) {
      const v = (a.viewers || [])[0];
      if (v) this.viewers.set(a.terminal, { where: a.place || v.place, via: v.terminal });
    }
    else for (const t of live) {
      const target = attachTarget(this.fg.get(t.address));
      const where = t.where || t.labels?.where;
      if (target && where) {
        const real = live.find((x) => x.address === target || x.name === target);
        if (real) this.viewers.set(real.address, { where, via: t.address });
      }
    }
    const next = live.filter((t) => this.isClaude(t) && !this.viewOf(t));
    const key = (list) => list.map((t) => `${t.address}:${t.status?.state ?? t.status}:${t.turn}:${t.title ?? ''}:${this.whereOf(t) ?? ''}:${t.agent}:${(this.fg.get(t.address) || [])[0] ?? ''}`).join('|');
    const allChanged = key(live) !== key(this.all || []);
    this.all = live;
    if (key(next) !== key(this.terminals)) { this.terminals = next; refreshSoon(); this.emit('change'); }
    else if (allChanged) this.emit('change');
  }

  // Claude is running there now: judge by the foreground process when we know it
  // (hc keeps agent=claude-code after Claude exits back to the shell).
  isClaude(t) {
    // A live peerlink agent in this terminal settles it: in some herdr tabs hc reports the
    // shell as the foreground while Claude runs under it (Razz, Meek, Wheeliam).
    if (peerByTerminal(t.address)) return true;
    if (rosterViewed(t.address)) return false;
    const argv0 = (this.fg?.get(t.address) || [])[0];
    if (argv0) return /^claude(\.exe)?$/i.test(path.win32.basename(argv0));
    return t.agent === 'claude-code' || t.status?.app === 'claude-code';
  }

  viewOf(t) { return rosterViewed(t.address) || attachTarget(this.fg?.get(t.address)) ? t : null; }
  whereOf(t) { return rosterAgent(t.address)?.place || t.where || t.labels?.where || this.viewers?.get(t.address)?.where || null; }

  // Other Claude processes open on this agent's conversation (peerlink roster): [{pid, why}].
  // Only when the row's own pid is known and differs: right after a daemon restart a row can have
  // pid null and list the agent's own process as a duplicate (peerlink 0.9.127; fixed in 202c453).
  duplicatesOf(address) {
    const a = rosterAgent(address);
    if (!a?.pid) return [];
    return (a.duplicates || []).filter((d) => d.pid && d.pid !== a.pid);
  }

  // Claude session id for a terminal: hooks first, then `claude --resume <id>`, then the transcript file name.
  sessionIdOf(t) {
    const info = this.byTerminal.get(t.address);
    if (info?.sessionId) return info.sessionId;
    const peer = peerByTerminal(t.address);
    if (peer?.id) return peer.id;
    const argv = this.fg?.get(t.address) || [];
    const r = argv.indexOf('--resume');
    if (r >= 0 && argv[r + 1]) return argv[r + 1];
    const tr = this.transcriptFor(t.address);
    return tr?.exact || tr?.alone ? path.basename(tr.file, '.jsonl') : null;
  }

  // The live Claude terminal running a peerlink agent (its peer id is the Claude session id).
  terminalForSession(sessionId) {
    const t = this.terminals.find((x) => this.isClaude(x) && this.sessionIdOf(x) === sessionId);
    return t?.address || null;
  }

  // Where Claude runs: peerlink's folder for the agent in this terminal, else hc's (the folder
  // the terminal's shell started in, which differs after a cd).
  cwdOf(t) { return (this.isClaude(t) && peerByTerminal(t.address)?.cwd) || t.cwd; }

  peerOf(t) {
    if (!this.isClaude(t)) return null;
    return peerFor({ terminal: t.address, sessionId: this.sessionIdOf(t) });
  }

  // Every live hc terminal, grouped as herdr shows them: workspace -> tab -> terminals.
  workspaces() {
    const groups = new Map();
    for (const t of this.all || []) {
      if (this.viewOf(t)) continue; // shown under the terminal it attaches to
      const where = this.whereOf(t) || '';
      const [ws, tab] = where ? where.split(' / ') : ['Headless', ''];
      if (!groups.has(ws)) groups.set(ws, new Map());
      const tabs = groups.get(ws);
      if (!tabs.has(tab)) tabs.set(tab, []);
      const status = typeof t.status === 'object' ? t.status?.state : t.status;
      const isClaude = this.isClaude(t);
      const peer = this.peerOf(t);
      const argv0 = (this.fg?.get(t.address) || [])[0];
      tabs.get(tab).push({
        terminal: t.address,
        name: peer?.name || t.name || null,
        space: peer?.space || null,
        kind: isClaude ? 'claude' : path.win32.basename(String(argv0 || t.agent || 'shell')).replace(/\.exe$/i, '').toLowerCase(),
        folder: path.basename(this.cwdOf(t) || ''),
        title: t.title || null,
        state: isClaude ? (status === 'working' ? 'working' : 'done') : null,
        dups: this.duplicatesOf(t.address),
      });
    }
    return [...groups].map(([name, tabs]) => ({ name, tabs: [...tabs].map(([tab, terminals]) => ({ tab, terminals })) }));
  }

  isLive(address) { return (this.all || []).some((t) => t.address === address || t.name === address); }

  list() {
    return this.terminals.map((t) => {
      const info = this.byTerminal.get(t.address) || {};
      const status = typeof t.status === 'object' ? t.status?.state : t.status;
      const pending = [...this.approvals.values()].find((a) => a.terminal === t.address && a.state === 'pending');
      const peer = this.peerOf(t);
      const cwd = this.cwdOf(t);
      return {
        terminal: t.address,
        cwd,
        folder: path.basename(cwd || ''),
        name: peer?.name || null,
        space: peer?.space || null,
        lead: !!peer?.lead,
        branch: cwd ? gitBranch(cwd) : null,
        where: this.whereOf(t),
        title: t.title || null,
        model: t.labels?.['claude.model'] || null,
        state: pending ? 'needs-approval' : info.needsInput ? 'needs-input' : status === 'working' ? 'working' : 'done',
        lastMessage: info.lastMessage || this.#previewFromTranscript(t.address),
        at: info.at || t.status_ms || null,
        approval: pending ? publicApproval(pending) : null,
      };
    }).sort((a, b) => (b.at || 0) - (a.at || 0));
  }

  // Before any hook has fired for a terminal, show the last thing Claude said in its transcript.
  #previewFromTranscript(address) {
    this.previews ||= new Map(); // file -> { mtime, text }
    const tr = this.transcriptFor(address);
    if (!tr || (!tr.exact && !tr.alone)) return '';
    let mtime = 0;
    try { mtime = fs.statSync(tr.file).mtimeMs; } catch { return ''; }
    const hit = this.previews.get(tr.file);
    if (hit && hit.mtime === mtime) return hit.text;
    const text = tailText(lastAssistantText(tr.file));
    this.previews.set(tr.file, { mtime, text });
    return text;
  }

  terminalLabel(address) {
    const t = this.terminals.find((x) => x.address === address);
    if (!t) return address || 'Claude';
    const where = this.whereOf(t);
    return (this.peerOf(t)?.name || path.basename(this.cwdOf(t) || '')) + (where ? ` · ${where}` : '');
  }

  // ---- hook events ----
  noteHook(ev) {
    const t = ev.hc_terminal;
    if (!t) return;
    const info = this.byTerminal.get(t) || {};
    info.sessionId = ev.session_id;
    info.transcript = ev.transcript_path || info.transcript;
    info.at = Date.now();
    info.lastEvent = ev.hook_event_name;
    this.byTerminal.set(t, info);
    const prev = known.find((k) => k.terminal === t);
    if (info.transcript && prev?.transcript !== info.transcript) {
      known.upsert({ terminal: t, sessionId: ev.session_id, transcript: info.transcript, cwd: ev.cwd }, 'terminal');
      this.emit('transcript', t, info.transcript);
    }
  }

  // Transcript file for a terminal: from hooks if we've seen one, else the newest in its folder.
  transcriptFor(address) {
    const t = this.terminals.find((x) => x.address === address);
    if (!t) return null;
    const k = known.find((x) => x.terminal === address);
    if (k?.transcript && fs.existsSync(k.transcript)) return { file: k.transcript, exact: true };
    // A peerlink agent: its peer id is the session id, its folder is where Claude runs.
    const peer = this.isClaude(t) ? peerByTerminal(address) : null;
    if (peer?.id && peer.cwd) {
      const f = path.join(projectDir(peer.cwd), `${peer.id}.jsonl`);
      if (fs.existsSync(f)) return { file: f, exact: true };
    }
    const cwd = this.cwdOf(t);
    // `claude --resume <id>` names its transcript.
    const argv = this.fg?.get(address) || [];
    const r = argv.indexOf('--resume');
    if (r >= 0 && argv[r + 1] && cwd) {
      const f = path.join(projectDir(cwd), `${argv[r + 1]}.jsonl`);
      if (fs.existsSync(f)) return { file: f, exact: true };
    }
    const f = cwd ? newestTranscript(cwd) : null;
    // A guess is only trustworthy when this is the one Claude session in that folder.
    const alone = this.terminals.filter((x) => this.cwdOf(x) === cwd).length === 1;
    return f ? { file: f, exact: false, alone } : null;
  }

  terminal(address) { return this.terminals.find((x) => x.address === address) || null; }

  setLastMessage(t, text, needsInput) {
    if (!t) return;
    const info = this.byTerminal.get(t) || {};
    if (text) info.lastMessage = tailText(text);
    info.needsInput = needsInput;
    info.at = Date.now();
    this.byTerminal.set(t, info);
    this.emit('change');
  }

  addApproval({ terminal, sessionId, tool, summary, detail = '', kind = 'permission', questions = null }) {
    // One pending approval per terminal: a newer prompt replaces the old one.
    for (const a of this.approvals.values()) {
      if (a.terminal === terminal && a.state === 'pending') a.state = 'superseded';
    }
    const a = { id: crypto.randomUUID(), terminal, sessionId, tool, summary, detail, kind, questions, state: 'pending', created: Date.now() };
    this.approvals.set(a.id, a);
    this.emit('change');
    return a;
  }

  pendingFor(terminal) {
    return [...this.approvals.values()].find((a) => a.terminal === terminal && a.state === 'pending');
  }

  resolve(id, state) {
    const a = this.approvals.get(id);
    if (!a || a.state !== 'pending') return null;
    a.state = state;
    a.resolved = Date.now();
    this.emit('change');
    return a;
  }

  // Forget resolved approvals after an hour.
  gc() {
    const cutoff = Date.now() - 3600_000;
    for (const [id, a] of this.approvals) if (a.state !== 'pending' && (a.resolved || a.created) < cutoff) this.approvals.delete(id);
  }
}

export const publicApproval = (a) => ({ id: a.id, terminal: a.terminal, tool: a.tool, summary: a.summary, detail: a.detail, kind: a.kind || 'permission', questions: a.questions || undefined, state: a.state, created: a.created });

// AskUserQuestion's questions, trimmed to what the phone needs to draw and answer them.
export function questionsOf(input = {}) {
  const qs = Array.isArray(input.questions) ? input.questions : [];
  const out = qs.map((q) => ({
    question: String(q.question || ''),
    header: String(q.header || ''),
    multiSelect: !!q.multiSelect,
    options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: String(o.label || ''), description: String(o.description || '') })),
  })).filter((q) => q.question && q.options.length && q.options.length <= 8);
  return out.length && out.length === qs.length ? out : null;
}

// One-line description of a tool call for the notification body.
// Questions and plan approvals are not yes/no prompts: "Allow" would press "1" and pick the
// first option. The phone shows them in full but sends no keys for them.
export const approvalKind = (name) => (name === 'AskUserQuestion' ? 'question' : name === 'ExitPlanMode' ? 'plan' : 'permission');

// Everything you need to decide, untruncated (capped at 6000 chars).
export function detailTool(name, input = {}) {
  const cap = (t, n = 6000) => tailText(String(t || ''), n);
  switch (name) {
    case 'Bash': case 'PowerShell':
      return cap([input.description && `# ${input.description}`, input.command].filter(Boolean).join('\n'));
    case 'Edit':
      return cap(`${input.file_path}\n\n− replace:\n${tailText(input.old_string || '', 2500)}\n\n+ with:\n${tailText(input.new_string || '', 2500)}`);
    case 'Write':
      return cap(`${input.file_path}\n\n${tailText(input.content || '', 4000)}`);
    case 'AskUserQuestion':
      return cap((input.questions || []).map((q) => [
        q.question + (q.multiSelect ? ' (pick any)' : ''),
        ...(q.options || []).map((o, i) => `  ${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`),
      ].join('\n')).join('\n\n'));
    case 'ExitPlanMode':
      return cap(input.plan || '');
    default: {
      const j = JSON.stringify(input, null, 2);
      return cap(j === '{}' ? '' : j);
    }
  }
}

export function describeTool(name, input = {}) {
  if (name === 'AskUserQuestion') return tailText(input.questions?.[0]?.question || 'Claude has a question', 200);
  if (name === 'ExitPlanMode') return 'Claude has a plan ready for approval';
  switch (name) {
    case 'Bash': case 'PowerShell': return tailText(input.command || '', 200);
    case 'Edit': case 'Write': case 'Read': case 'NotebookEdit': return input.file_path || input.notebook_path || '';
    case 'WebFetch': return input.url || '';
    case 'WebSearch': return input.query || '';
    default: {
      const s = JSON.stringify(input);
      return tailText(s === '{}' ? '' : s, 200);
    }
  }
}
