// phone-companion server. Binds to 127.0.0.1 only; reach it via `tailscale serve`.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, STATE_DIR } from './store.js';
import { makeAuth, pairCode } from './auth.js';
import { makePush } from './push.js';
import { hc } from './hc.js';
import { Sessions, lastAssistantText, describeTool, detailTool, approvalKind, publicApproval, questionsOf } from './sessions.js';
import { tailer } from './transcript.js';
import { attachTerminals } from './term.js';
import { makePeerLinks } from './peerlinks.js';
import * as gitdiff from './diff.js';
import * as usage from './usage.js';
import * as files from './files.js';
import * as commands from './commands.js';
import * as herdr from './herdr.js';
import { repoMap } from './repos.js';
import { refreshSoon as rosterSoon, onRoster } from './peerlink.js';

// What's running: package.json version + git commit ("+" = uncommitted changes), read at startup.
const VERSION = (() => {
  const v = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
  try {
    const opt = { cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8', windowsHide: true };
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], opt).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], opt).trim() ? '+' : '';
    return { version: v, commit: sha + dirty };
  } catch { return { version: v, commit: '' }; }
})();
console.log(`phone-companion v${VERSION.version} ${VERSION.commit}`);

const cfg = loadConfig();
files.addRoots(cfg.fileRoots);
const push = makePush(cfg);
const auth = makeAuth(cfg, {
  // Tell the approved devices someone wants in.
  onPending: (d) => push.send({
    type: 'alert', title: 'New device wants to pair',
    body: `Code ${pairCode(d)} · ${uaLabel(d.ua)}. Open Devices to approve or ignore.`,
    tag: 'pair', data: { hash: '#/devices' },
  }).catch((e) => console.warn('[pair] push failed', e.message)),
});
auth.onRevoke((id) => {
  push.removeDevice(id);
  for (const res of clients) if (res.deviceId === id) res.end();
});
const sessions = new Sessions();
onRoster(() => sessions.emit('change'));   // names, places, duplicates: the drawer redraws
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
// Third-party browser modules, served from node_modules (no CDN; works tailnet-only).
const VENDOR = {
  '/vendor/xterm.mjs': 'node_modules/@xterm/xterm/lib/xterm.mjs',
  '/vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  '/vendor/addon-fit.mjs': 'node_modules/@xterm/addon-fit/lib/addon-fit.mjs',
  '/vendor/hljs/core.mjs': 'node_modules/@highlightjs/cdn-assets/es/core.min.js',
  '/vendor/hljs/github-dark.css': 'node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css',
  '/vendor/jsqr.js': 'node_modules/jsqr/dist/jsQR.js',   // QR scanning where BarcodeDetector is missing
};
// highlight.js grammars, loaded on demand by the diff view: /vendor/hljs/lang/<name>.mjs
const HLJS_LANGS = new Set(['bash', 'c', 'cmake', 'cpp', 'csharp', 'css', 'diff', 'go', 'ini', 'java', 'javascript', 'json',
  'makefile', 'markdown', 'powershell', 'python', 'rust', 'sql', 'typescript', 'xml', 'yaml', 'dos', 'armasm', 'x86asm', 'ruby', 'php', 'kotlin', 'swift', 'lua', 'perl', 'scss', 'dockerfile']);
for (const l of HLJS_LANGS) VENDOR[`/vendor/hljs/lang/${l}.mjs`] = `node_modules/@highlightjs/cdn-assets/es/languages/${l}.min.js`;

// ---------- helpers ----------
function uaLabel(ua = '') {
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.split(/[\/ ]/)[0];
  return [os, br].filter(Boolean).join(' · ') || 'unknown';
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

function send(res, status, body, headers = {}) {
  const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---------- image uploads (kept 30 days, for thumbnails in the chat) ----------
const UPLOADS = path.join(STATE_DIR, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const UPLOAD_NAME = /^pc-\d{10,14}-[0-9a-f]{6}\.(jpg|png|webp|gif)$/;
function pruneUploads() {
  const cutoff = Date.now() - 30 * 86400_000;
  for (const n of fs.readdirSync(UPLOADS)) {
    try { const p = path.join(UPLOADS, n); if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch {}
  }
}
pruneUploads();
setInterval(pruneUploads, 6 * 3600_000).unref();

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel === '/') rel = '/index.html';
  const file = VENDOR[rel] ? path.join(ROOT, VENDOR[rel]) : path.normalize(path.join(PUBLIC, rel));
  if (!VENDOR[rel] && !file.startsWith(PUBLIC)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
    // The shell is cached by the service worker; the network copy must always be fresh.
    headers['Cache-Control'] = 'no-cache';
    // Stamp the build into the shell: index.html carries the version it was served with (the
    // phone's cached copy then says what the phone runs), and the service worker's cache name
    // follows the build, so every release refreshes the phone's cache by itself.
    const build = `${VERSION.version}${VERSION.commit ? ` · ${VERSION.commit}` : ''}`;
    if (rel === '/index.html') data = Buffer.from(String(data).replace('%%PC_BUILD%%', build));
    else if (rel === '/sw.js') data = Buffer.from(String(data).replace(/const SHELL = '[^']*';/, `const SHELL = 'pc-shell-${build.replace(/[^\w.+-]/g, '_')}';`));
    send(res, 200, data, headers);
  });
}

// ---------- live updates (SSE) ----------
const clients = new Set();
// peerlink events go to every phone as-is.
function sendEvent(event, data) {
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(line);
}
// One paired-app client per peerlink daemon; `pl` is this PC's.
const links = makePeerLinks({ push, broadcast: sendEvent });
const pl = links.local;
let pendingBroadcast = null;
function broadcast() {
  if (pendingBroadcast) return;
  pendingBroadcast = setTimeout(() => {
    pendingBroadcast = null;
    const data = `event: sessions\ndata: ${JSON.stringify(sessions.list())}\n\n` +
      `event: workspaces\ndata: ${JSON.stringify(sessions.workspaces())}\n\n`;
    for (const res of clients) res.write(data);
  }, 80);
}
sessions.on('change', broadcast);
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); sessions.gc(); }, 25_000);

// ---------- notifications ----------
const closeNotification = (tag) => push.send({ type: 'close', tag }, { urgency: 'normal', ttl: 60 }).catch(() => {});

// This PC's own peerlink alerts the phone for its agents' prompts (the phone paired it directly): don't send ours
// too. Nor idle and finished-turn alerts: peerlink 0.9.156 sends those to an app that switched them on (push/prefs,
// which the app sets from its Notifications sheet).
const localPushes = () => !!links.get('local')?.link?.selfPush;

function notifyApproval(a) {
  if (localPushes()) return Promise.resolve();
  // A question or a plan: no Allow/Deny buttons, tapping opens the session.
  if (a.kind && a.kind !== 'permission') {
    return push.send({
      type: 'approval',
      title: `${a.kind === 'plan' ? 'Plan to approve' : 'Question'} · ${sessions.terminalLabel(a.terminal)}`,
      body: a.summary, tag: `approval-${a.terminal}`, data: { terminal: a.terminal },
    }, { kind: 'needs' });
  }
  return push.send({
    type: 'approval',
    title: `Approve ${a.tool || 'action'}? · ${sessions.terminalLabel(a.terminal)}`,
    body: a.summary || 'Claude is waiting for permission',
    tag: `approval-${a.terminal}`,
    data: { approvalId: a.id, terminal: a.terminal },
    actions: [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }],
  }, { kind: 'needs' });
}

// Answered somewhere other than the phone (desk keyboard): drop the phone prompt.
function resolveElsewhere(terminal) {
  const a = sessions.pendingFor(terminal);
  if (!a) return;
  sessions.resolve(a.id, 'answered-elsewhere');
  closeNotification(`approval-${terminal}`);
}

// The tool call each terminal is running (PreToolUse until it ends): a permission Notification with no
// PermissionRequest before it says only "Claude needs your permission", so the card names this instead.
const running = new Map(); // terminal -> { tool, input }

async function handleHook(ev) {
  const t = ev.hc_terminal || null;
  const name = ev.hook_event_name;
  sessions.noteHook(ev);

  switch (name) {
    case 'PermissionRequest': {
      if (!t) return; // can't answer a prompt outside hc; Notification will still alert
      const a = sessions.addApproval({
        terminal: t, sessionId: ev.session_id, tool: ev.tool_name, kind: approvalKind(ev.tool_name),
        summary: describeTool(ev.tool_name, ev.tool_input), detail: detailTool(ev.tool_name, ev.tool_input),
        questions: ev.tool_name === 'AskUserQuestion' ? questionsOf(ev.tool_input) : null,
      });
      await notifyApproval(a);
      return;
    }
    case 'Notification': {
      const type = ev.notification_type || (/permission/i.test(ev.message || '') ? 'permission_prompt' : 'other');
      if (type === 'permission_prompt') {
        if (t) {
          const pending = sessions.pendingFor(t);
          if (pending && Date.now() - pending.created < 15_000) return; // PermissionRequest already covered it
          const r = running.get(t);
          const a = sessions.addApproval(r
            ? { terminal: t, sessionId: ev.session_id, tool: r.tool, summary: describeTool(r.tool, r.input) || ev.message || '', detail: detailTool(r.tool, r.input) }
            : { terminal: t, sessionId: ev.session_id, tool: null, summary: ev.message || '' });
          await notifyApproval(a);
        } else {
          if (!localPushes()) await push.send({ type: 'alert', title: `Needs permission · ${path.basename(ev.cwd || '')}`, body: ev.message || '', tag: `session-${ev.session_id}` }, { kind: 'needs' });
        }
        return;
      }
      sessions.setLastMessage(t, null, true);
      if (localPushes() && type !== 'elicitation_dialog') return;
      await push.send({
        type: 'alert',
        title: `Needs input · ${t ? sessions.terminalLabel(t) : path.basename(ev.cwd || '')}`,
        body: ev.message || 'Claude is waiting for you',
        tag: `session-${t || ev.session_id}`,
        data: { terminal: t },
      // An MCP server asking for input is a request; Claude's "waiting for your input" after a minute idle is not.
      }, { kind: type === 'elicitation_dialog' ? 'needs' : 'idle' });
      return;
    }
    case 'Stop': {
      if (t) { resolveElsewhere(t); running.delete(t); }
      const text = ev.last_assistant_message || (ev.transcript_path ? lastAssistantText(ev.transcript_path) : '');
      sessions.setLastMessage(t, text, false);
      if (localPushes()) return;
      await push.send({
        type: 'alert',
        title: `Finished · ${t ? sessions.terminalLabel(t) : path.basename(ev.cwd || '')}`,
        body: text ? text.slice(0, 240) : 'Turn complete',
        tag: `session-${t || ev.session_id}`,
        data: { terminal: t },
      }, { urgency: 'normal', kind: 'done' });
      return;
    }
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'PreToolUse':
      if (t) {
        if (name === 'PreToolUse' && ev.tool_name) running.set(t, { tool: ev.tool_name, input: ev.tool_input || {} });
        else running.delete(t);
        resolveElsewhere(t); sessions.setLastMessage(t, null, false);
      }
      return;
    default:
      sessions.emit('change');
  }
}

// The prompt must still be on screen, or the desk already answered it.
const PROMPT_RE = /Do you want to|Would you like to|1\.\s*Yes/;
async function answerApproval(id, decision) {
  const a = sessions.approvals.get(id);
  if (!a) return { status: 404, body: { error: 'unknown approval' } };
  if (a.state !== 'pending') return { status: 409, body: { error: 'already answered', state: a.state } };
  if (a.kind && a.kind !== 'permission') return { status: 400, body: { error: 'answer this one in the terminal' } };
  let screen = '';
  try { screen = await hc.read(a.terminal); } catch { /* fall through */ }
  const tail = screen.split('\n').slice(-40).join('\n');
  if (!PROMPT_RE.test(tail)) {
    sessions.resolve(id, 'answered-elsewhere');
    closeNotification(`approval-${a.terminal}`);
    return { status: 409, body: { error: 'prompt no longer showing', state: 'answered-elsewhere' } };
  }
  // Claim it before sending keys so a second tap can't double-answer.
  sessions.resolve(id, decision === 'allow' ? 'allowed' : 'denied');
  try {
    await hc.keys(a.terminal, decision === 'allow' ? '1' : 'esc');
  } catch (e) {
    a.state = 'pending';
    return { status: 502, body: { error: 'hc keys failed', detail: String(e.stderr || e.message) } };
  }
  closeNotification(`approval-${a.terminal}`);
  return { status: 200, body: { ok: true, approval: publicApproval(a) } };
}

// Answer AskUserQuestion by driving its dialog (key sequence checked on Claude Code 2.1.331):
// single choice: the option's number picks it and moves on; "Type something" is number n+1,
// then the text and Enter; multiple choice: numbers toggle, then → moves on. With several
// questions or any multiple choice, a review screen follows, where 1 submits.
// answers: one per question, { pick: [optionIndex...] } or { text }.
const flat = (s) => String(s).replace(/\s+/g, ' ').trim();
const screenTail = async (t, n = 45) => flat((await hc.read(t)).split('\n').slice(-n).join('\n'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(t, test, tries = 8) {
  for (let i = 0; i < tries; i++) {
    const s = await screenTail(t).catch(() => '');
    if (test(s)) return s;
    await pause(250);
  }
  return null;
}

function checkAnswers(qs, answers) {
  if (!Array.isArray(answers) || answers.length !== qs.length) return 'one answer per question';
  for (const [i, q] of qs.entries()) {
    const a = answers[i] || {};
    const pick = Array.isArray(a.pick) ? a.pick : [];
    const text = typeof a.text === 'string' ? a.text.replace(/\s+/g, ' ').trim() : '';
    if (pick.some((p) => !Number.isInteger(p) || p < 0 || p >= q.options.length) || new Set(pick).size !== pick.length) return `question ${i + 1}: bad option`;
    if (q.multiSelect ? (!pick.length || text) : (pick.length + (text ? 1 : 0) !== 1)) return `question ${i + 1}: ${q.multiSelect ? 'pick at least one option' : 'pick one option or type an answer'}`;
    if (text.length > 2000) return `question ${i + 1}: answer too long`;
  }
  return null;
}

async function answerQuestion(id, answers) {
  const a = sessions.approvals.get(id);
  if (!a) return { status: 404, body: { error: 'unknown question' } };
  if (a.state !== 'pending') return { status: 409, body: { error: 'already answered', state: a.state } };
  const qs = a.questions;
  if (a.kind !== 'question' || !qs) return { status: 400, body: { error: 'answer this one in the terminal' } };
  const bad = checkAnswers(qs, answers);
  if (bad) return { status: 400, body: { error: bad } };

  const showing = (q) => (s) => /Enter to select/.test(s) && s.includes(flat(q.question).slice(0, 60));
  if (!(await waitFor(a.terminal, showing(qs[0]), 2))) {
    sessions.resolve(id, 'answered-elsewhere');
    closeNotification(`approval-${a.terminal}`);
    return { status: 409, body: { error: 'question no longer showing', state: 'answered-elsewhere' } };
  }
  // Claim it before sending keys so a second tap can't double-answer.
  sessions.resolve(id, 'answered');
  const fail = (i, e) => {
    a.state = 'pending';
    sessions.emit('change');
    return { status: 502, body: { error: `Stopped at question ${i + 1}; finish it in the terminal`, detail: String(e?.stderr || e?.message || e || '') } };
  };
  for (const [i, q] of qs.entries()) {
    if (i > 0 && !(await waitFor(a.terminal, showing(q)))) return fail(i, 'question not on screen');
    const ans = answers[i];
    const text = typeof ans.text === 'string' ? ans.text.replace(/\s+/g, ' ').trim() : '';
    try {
      if (q.multiSelect) await hc.keys(a.terminal, ...ans.pick.map((p) => String(p + 1)), 'right');
      else if (text) {
        await hc.keys(a.terminal, String(q.options.length + 1));
        await pause(150);
        await hc.type(a.terminal, text);
      } else await hc.keys(a.terminal, String(ans.pick[0] + 1));
    } catch (e) { return fail(i, e); }
    await pause(200);
  }
  const review = await waitFor(a.terminal, (s) => /Review your answers/.test(s) || !/Enter to select/.test(s), 6);
  if (review && /Review your answers/.test(review)) {
    try { await hc.keys(a.terminal, '1'); } catch (e) { return fail(qs.length - 1, e); }
  }
  closeNotification(`approval-${a.terminal}`);
  return { status: 200, body: { ok: true, approval: publicApproval(a) } };
}

// ---------- chat ----------
const PAGE = 120;

async function sessionRoute(address, action, req, res, url) {
  const term = sessions.terminal(address);
  if (!term) return send(res, 404, { error: 'no such live Claude terminal' });

  if (action === 'chat' && req.method === 'GET') {
    // Older pages: ?before=<index>
    const tr = sessions.transcriptFor(address);
    if (!tr) return send(res, 200, { items: [], start: 0, total: 0 });
    const items = tailer(tr.file).parser.items;
    const before = Math.min(Number(url.searchParams.get('before') ?? items.length), items.length);
    const start = Math.max(0, before - PAGE);
    return send(res, 200, { items: items.slice(start, before), start, total: items.length });
  }

  if (action === 'stream' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    let unsub = () => {};
    const attach = () => {
      unsub();
      const tr = sessions.transcriptFor(address);
      if (!tr) { res.write(`event: init\ndata: ${JSON.stringify({ items: [], start: 0, total: 0 })}\n\n`); return; }
      const t = tailer(tr.file);
      const items = t.parser.items;
      const start = Math.max(0, items.length - PAGE);
      res.write(`event: init\ndata: ${JSON.stringify({ items: items.slice(start), start, total: items.length, exact: tr.exact })}\n\n`);
      unsub = t.subscribe((d) => res.write(`event: delta\ndata: ${JSON.stringify(d)}\n\n`));
    };
    attach();
    // /clear or a new session in the same terminal switches transcript: start over.
    const onTranscript = (t) => { if (t === address) attach(); };
    sessions.on('transcript', onTranscript);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { unsub(); sessions.off('transcript', onTranscript); clearInterval(ping); });
    return;
  }

  if (action === 'send' && req.method === 'POST') {
    const { text } = await readBody(req);
    if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'empty' });
    if (text.length > 20000) return send(res, 400, { error: 'too long' });
    try { await hc.send(address, text.replace(/\r\n/g, '\n')); }
    catch (e) { return send(res, 502, { error: 'hc send failed', detail: String(e.stderr || e.message) }); }
    return send(res, 200, { ok: true });
  }

  // Run a command an agent gave you, in its own session: pasted with a leading "!", Claude Code
  // runs it in its shell mode and the output lands in that conversation (checked 0.17.3).
  if (action === 'run' && req.method === 'POST') {
    const { command } = await readBody(req);
    const cmd = typeof command === 'string' ? command.trim().replace(/^!\s*/, '') : '';
    if (!cmd) return send(res, 400, { error: 'empty' });
    if (/[\r\n]/.test(cmd) || cmd.length > 4000) return send(res, 400, { error: 'one line only (4,000 characters at most)' });
    const st = typeof term.status === 'object' ? term.status?.state : term.status;
    if (st === 'working') return send(res, 409, { error: 'it’s working: run it when its turn is done' });
    console.log(`[run] ${address}: ${cmd.slice(0, 120)}`);
    try { await hc.send(address, `!${cmd}`); }
    catch (e) { return send(res, 502, { error: 'hc send failed', detail: String(e.stderr || e.message) }); }
    return send(res, 200, { ok: true });
  }

  // Close a second Claude process open on this agent's conversation. Only a pid peerlink's roster
  // lists as this agent's duplicate, and only if that process is still Claude Code.
  if (action === 'close-dup' && req.method === 'POST') {
    const { pid } = await readBody(req);
    const dup = sessions.duplicatesOf(address).find((d) => d.pid === Number(pid));
    if (!dup) return send(res, 404, { error: 'that duplicate is gone' });
    let image = '';
    try { image = execFileSync('tasklist', ['/FI', `PID eq ${dup.pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }); } catch {}
    if (!/^"(claude|node)\.exe"/i.test(image.trim())) return send(res, 409, { error: 'that process isn’t Claude Code any more' });
    console.log(`[close-dup] ${address}: pid ${dup.pid} (${dup.why || 'duplicate'})`);
    try { execFileSync('taskkill', ['/PID', String(dup.pid), '/T', '/F'], { windowsHide: true }); }
    catch (e) { return send(res, 502, { error: 'couldn’t end it', detail: String(e.message) }); }
    return send(res, 200, { ok: true });
  }

  // An image from the phone: saved here (for thumbnails), then put beside the terminal with
  // `hc put`; the phone adds "[Image: <path>]" to its message so Claude reads the file.
  if (action === 'upload' && req.method === 'POST') {
    const ext = IMAGE_EXT[String(req.headers['content-type'] || '').split(';')[0].trim()];
    if (!ext) return send(res, 415, { error: 'images only (jpeg, png, webp, gif)' });
    let buf;
    try { buf = await readRaw(req, 15 << 20); } catch { return send(res, 413, { error: 'image too large (15 MB max)' }); }
    if (!buf.length) return send(res, 400, { error: 'empty' });
    const name = `pc-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
    const file = path.join(UPLOADS, name);
    fs.writeFileSync(file, buf);
    try { return send(res, 200, { name, path: await hc.put(address, file) }); }
    catch (e) { return send(res, 502, { error: 'hc put failed', detail: String(e.stderr || e.message) }); }
  }

  // Read-only git view of the session's repo: uncommitted changes, recent commits, one commit.
  if (action === 'diff' && req.method === 'GET') {
    try {
      const sha = url.searchParams.get('commit');
      if (sha) return send(res, 200, await gitdiff.commit(sessions.cwdOf(term), sha));
      if (url.searchParams.get('view') === 'commits') return send(res, 200, await gitdiff.commits(sessions.cwdOf(term)));
      return send(res, 200, await gitdiff.workingTree(sessions.cwdOf(term)));
    } catch (e) {
      if (e.status) return send(res, e.status, { error: e.message });
      if (/not a git repository/i.test(e.stderr || '')) return send(res, 200, { notRepo: true, cwd: sessions.cwdOf(term) });
      return send(res, 502, { error: 'git failed', detail: String(e.stderr || e.message).slice(0, 400) });
    }
  }

  if (action === 'interrupt' && req.method === 'POST') {
    try { await hc.keys(address, 'esc'); }
    catch (e) { return send(res, 502, { error: 'hc keys failed', detail: String(e.stderr || e.message) }); }
    return send(res, 200, { ok: true });
  }
  send(res, 405, { error: 'method not allowed' });
}

// ---------- peerlink (as a paired app) ----------
// An invite as pasted: the whole link (…/pair?invite=pli_…) or the bare code.
function inviteOf(v) {
  const s = String(v || '').trim();
  if (!s) return undefined;
  try { const u = new URL(s); const i = u.searchParams.get('invite') || u.searchParams.get('code'); if (i) return i; } catch {}
  // peerlink invites start pli_; a Crewbell pairing code is 8 hex characters.
  return /^pli_[\w-]+$/.test(s) || /^[0-9a-f]{8}$/i.test(s) ? s : undefined;
}

async function plRoute(p, req, res, url, pl) {
  const relay = (r) => send(res, r.status, r.body);
  const get = req.method === 'GET', post = req.method === 'POST';
  if (p === 'status' && get) return send(res, 200, pl.info());
  if (p === 'pair' && post) { const b = await readBody(req).catch(() => ({})); return send(res, 200, await pl.register({ invite: inviteOf(b.invite) })); }
  if (p === 'inbox' && get) return relay(await pl.call('GET', 'inbox'));
  if (p === 'inbox' && post) {
    const { kind, id, action, text } = await readBody(req);
    return relay(await pl.call('POST', 'inbox', { kind, id, action, text }));
  }
  if (p === 'messages' && get) {
    const q = new URLSearchParams({ limit: url.searchParams.get('limit') || '200' });
    if (url.searchParams.get('after')) q.set('after', url.searchParams.get('after'));
    return relay(await pl.call('GET', `messages?${q}`));
  }
  if (p === 'answer' && post) {
    const { id, text } = await readBody(req);
    return relay(await pl.answer(id, text));
  }
  let m = p.match(/^messages\/(m\d{1,9})\/(read|dismiss)$/);
  if (m && post) return relay(await pl.call('POST', `messages/${m[1]}/${m[2]}`));
  if (p === 'send' && post) {
    const { to, text, kind } = await readBody(req);
    return relay(await pl.call('POST', 'send', { to, text, kind: kind === 'task' ? 'task' : 'message' }));
  }
  // A file or folder on that machine, and the file itself (peerlink 0.9.154, read-only, its allowed folders).
  if ((p === 'files' || p === 'files/raw') && get) {
    const q = new URLSearchParams();
    for (const k of ['path', 'session']) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
    if (p === 'files') return relay(await pl.call('GET', `files?${q}`, null, { timeout: 30_000 }));
    const r = await pl.raw('GET', `files/raw?${q}`, { timeout: 120_000 });
    res.writeHead(r.status, { 'Content-Type': r.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'" });
    return res.end(r.buf);
  }
  // That machine's Claude Code usage, from its own transcripts (peerlink 0.9.153).
  if (p === 'usage' && get) return relay(await pl.call('GET', 'usage', null, { timeout: 60_000 }));
  // Every live terminal on that machine, shells too (peerlink 0.9.148).
  if (p === 'terminals' && get) return relay(await pl.call('GET', 'terminals'));
  if (p === 'peers' && get) {
    // Add the hc terminal each agent runs in, so the phone can open its chat.
    const r = await pl.call('GET', 'peers');
    if (r.status === 200) for (const a of r.body.peers || []) a.terminal = sessions.terminalForSession(a.id);
    return relay(r);
  }
  if (p === 'tasks' && get) {
    // Tasks name their Jira tickets (task.jira); tell the phone where to link them.
    const r = await pl.call('GET', p);
    if (r.status === 200 && r.body) r.body.jiraBase = String(cfg.jiraBaseUrl || '').replace(/\/+$/, '');
    return relay(r);
  }
  // Starting an agent on a peerlink machine (0.9.136+): its folders, then start, with only the known fields.
  if (p === 'agents/folders' && get) return relay(await pl.call('GET', 'agents/folders'));
  // Whether that machine asks for Allow before an app starts an agent (peerlink 0.9.139+: app_start_asks).
  if (p === 'me' && get) return relay(await pl.call('GET', 'me'));
  if (p === 'agents/start' && post) {
    const b = await readBody(req);
    const body = Object.fromEntries(['dir', 'name', 'space', 'role', 'first_prompt', 'model', 'effort']
      .filter((k) => typeof b[k] === 'string' && b[k].trim()).map((k) => [k, b[k].trim()]));
    console.log(`[pl] start agent in ${body.dir}${body.space ? ` (space ${body.space})` : ''}`);
    return relay(await pl.call('POST', 'agents/start', body, { timeout: 100_000 }));
  }
  // Editing agents (rename, role, space, lead, clear context): passed on with only the known fields.
  if (p === 'spaces' && get) return relay(await pl.call('GET', 'spaces'));
  // Running Claude sessions on that machine, with any prompt waiting (peerlink 0.9.144+), and the answer
  // to one (allow/deny, or a question's answers). The answer needs the "drive" scope there.
  if (p === 'sessions' && get) return relay(await pl.call('GET', 'sessions'));
  m = p.match(/^sessions\/([\w-]{1,80})\/prompt$/);
  if (m && post) {
    const b = await readBody(req);
    const body = { prompt_id: String(b.prompt_id || '') };
    if (b.decision === 'allow' || b.decision === 'deny') body.decision = b.decision;
    else if (Array.isArray(b.answers)) body.answers = b.answers.slice(0, 8).map((a) => (Array.isArray(a?.pick) ? { pick: a.pick.filter(Number.isInteger).slice(0, 20) } : { text: String(a?.text || '').slice(0, 2000) }));
    else return send(res, 400, { error: 'decision or answers' });
    console.log(`[pl] answer ${m[1]} ${body.prompt_id} ${body.decision || 'answers'}`);
    return relay(await pl.call('POST', `sessions/${m[1]}/prompt`, body, { timeout: 30_000 }));
  }
  // A session as chat (peerlink step 3): its transcript, typing into it as you, and keys (Esc to stop).
  m = p.match(/^sessions\/([\w-]{1,80})\/transcript$/);
  if (m && get) {
    const after = url.searchParams.get('after');
    return relay(await pl.call('GET', `sessions/${m[1]}/transcript${after ? `?after=${encodeURIComponent(after)}` : ''}`, null, { timeout: 20_000 }));
  }
  m = p.match(/^sessions\/([\w-]{1,80})\/type$/);
  if (m && post) {
    const text = String((await readBody(req)).text || '').slice(0, 20_000);
    if (!text.trim()) return send(res, 400, { error: 'empty' });
    console.log(`[pl] type into ${m[1]} (${text.length} chars)`);
    return relay(await pl.call('POST', `sessions/${m[1]}/type`, { text }, { timeout: 30_000 }));
  }
  // End an agent, or show it in that machine's herdr window (peerlink 0.9.151, manage).
  m = p.match(/^sessions\/([\w-]{1,80})\/(stop|focus)$/);
  if (m && post) {
    console.log(`[pl] ${m[2]} ${m[1]}`);
    return relay(await pl.call('POST', `sessions/${m[1]}/${m[2]}`, {}, { timeout: 30_000 }));
  }
  // A session's git changes and its slash commands (peerlink 0.9.151).
  m = p.match(/^sessions\/([\w-]{1,80})\/(diff|commands)$/);
  if (m && get) {
    const q = new URLSearchParams();
    for (const k of ['view', 'n', 'sha']) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
    return relay(await pl.call('GET', `sessions/${m[1]}/${m[2]}${q.size ? `?${q}` : ''}`, null, { timeout: 30_000 }));
  }
  // An image for a session's chat (peerlink 0.9.150): saved on that machine, its path comes back.
  m = p.match(/^sessions\/([\w-]{1,80})\/upload$/);
  if (m && post) {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim();
    if (!IMAGE_EXT[type]) return send(res, 415, { error: 'images only (jpeg, png, webp, gif)' });
    let buf;
    try { buf = await readRaw(req, 15 << 20); } catch { return send(res, 413, { error: 'image too large (15 MB max)' }); }
    const r = await pl.raw('POST', `sessions/${m[1]}/upload`, { body: buf, type });
    res.writeHead(r.status, { 'Content-Type': r.type }); return res.end(r.buf);
  }
  m = p.match(/^uploads\/(pc-\d{10,14}-[0-9a-f]{6,8}\.(?:jpg|png|webp|gif))$/);
  if (m && get) {
    const r = await pl.raw('GET', `uploads/${m[1]}`);
    res.writeHead(r.status, { 'Content-Type': r.type, 'X-Content-Type-Options': 'nosniff', ...(r.status === 200 ? { 'Cache-Control': 'private, max-age=86400' } : {}) });
    return res.end(r.buf);
  }
  m = p.match(/^sessions\/([\w-]{1,80})\/keys$/);
  if (m && post) {
    const keys = (await readBody(req)).keys;
    if (!Array.isArray(keys) || !keys.length) return send(res, 400, { error: 'keys' });
    return relay(await pl.call('POST', `sessions/${m[1]}/keys`, { keys: keys.slice(0, 20).map((k) => String(k).slice(0, 20)) }, { timeout: 30_000 }));
  }
  m = p.match(/^agents\/([\w-]{1,80})\/(config|space|clear)$/);
  if (m && post) {
    const b = await readBody(req);
    const pick = { config: ['nickname', 'role', 'muted'], space: ['space'], clear: [] }[m[2]];
    const body = Object.fromEntries(pick.filter((k) => k in b).map((k) => [k, b[k]]));
    console.log(`[pl] agent ${m[1]} ${m[2]} ${Object.keys(body).join(',')}`);
    return relay(await pl.call('POST', `agents/${m[1]}/${m[2]}`, body));
  }
  m = p.match(/^spaces\/([^/]{1,60})\/lead$/);
  if (m && post) {
    const { id } = await readBody(req);
    console.log(`[pl] lead of ${decodeURIComponent(m[1])} -> ${id || '(none)'}`);
    return relay(await pl.call('POST', `spaces/${m[1]}/lead`, { id: String(id || '') }));
  }
  m = p.match(/^tasks\/(t\d{1,9})(\/note)?$/);
  if (m && get && !m[2]) return relay(await pl.call('GET', `tasks/${m[1]}`));
  if (m && post && m[2]) { const { text } = await readBody(req); return relay(await pl.call('POST', `tasks/${m[1]}/note`, { text })); }
  send(res, 404, { error: 'not found' });
}

// ---------- desk admin ----------
async function adminRoute(url, req, res) {
  if (url.pathname === '/admin/devices' && req.method === 'GET') {
    return send(res, 200, auth.list(null).map((d) => ({ ...d, label: uaLabel(d.ua) })));
  }
  const m = url.pathname.match(/^\/admin\/devices\/([A-Za-z0-9-]{1,64})\/(approve|revoke)$/);
  if (m && req.method === 'POST') {
    const id = m[2] === 'approve' ? auth.approve(m[1], 'desk') : auth.revoke(m[1]);
    return id ? send(res, 200, { ok: true, id }) : send(res, 404, { error: 'no unique device with that id or code' });
  }
  if (url.pathname === '/admin/devices/prune' && req.method === 'POST') {
    const days = Number(url.searchParams.get('days') ?? 7);
    return send(res, 200, { removed: auth.pruneUnused(days, null) });
  }
  send(res, 404, { error: 'not found' });
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    // Supervisor health check: loopback only, never via tailscale serve. Reveals nothing.
    if (url.pathname === '/healthz' && !req.headers['tailscale-user-login']) {
      const a = req.socket.remoteAddress;
      if (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') return send(res, 200, { ok: true, ...VERSION, pid: process.pid, uptime: Math.round(process.uptime()) });
    }

    // Hook bridge: loopback + secret, never via tailscale serve.
    if (url.pathname === '/hook' && req.method === 'POST') {
      if (!auth.hook(req)) return send(res, 403, 'forbidden');
      const ev = await readBody(req);
      send(res, 204, '');
      handleHook(ev).catch((e) => console.error('[hook]', e));
      return;
    }

    // Desk admin (scripts/devices.mjs): loopback + hook secret, never via tailscale serve.
    if (url.pathname.startsWith('/admin/')) {
      if (!auth.hook(req)) return send(res, 403, 'forbidden');
      return await adminRoute(url, req, res);
    }

    const who = auth.phone(req, res);
    if (!who) return send(res, 403, 'Open this through tailscale serve on the tailnet, signed in with an allowed login.');

    // A pending device gets the app shell (which shows its pair code) and nothing else.
    if (url.pathname.startsWith('/api/')) {
      if (!who.device) return send(res, 401, { error: 'not paired: open the app page first' });
      if (who.pending) return send(res, 403, { error: 'pending', code: pairCode(who.device), device: uaLabel(who.device.ua) });
    } else if (req.method === 'GET') {
      return serveStatic(req, res);
    }

    if (url.pathname === '/api/devices' && req.method === 'GET') {
      return send(res, 200, auth.list(who.device.id).map((d) => ({ ...d, label: uaLabel(d.ua) })));
    }
    const dm = url.pathname === '/api/devices/prune' ? null : url.pathname.match(/^\/api\/devices\/([A-Za-z0-9-]{1,64})(\/approve)?$/);
    if (dm && req.method === 'POST' && dm[2]) {
      const id = auth.approve(dm[1], who.device.id);
      return id ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such device' });
    }
    if (dm && req.method === 'DELETE' && !dm[2]) {
      const id = auth.revoke(dm[1]);
      return id ? send(res, 200, { ok: true, self: id === who.device.id }) : send(res, 404, { error: 'no such device' });
    }
    if (url.pathname === '/api/devices/prune' && req.method === 'POST') {
      return send(res, 200, { removed: auth.pruneUnused(7, who.device.id).length });
    }

    if (url.pathname === '/api/state' && req.method === 'GET') {
      return send(res, 200, { ...VERSION, login: who.login, device: who.device.id, vapidKey: push.publicKey, subscriptions: push.count(), sessions: sessions.list() });
    }
    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 2000\nevent: sessions\ndata: ${JSON.stringify(sessions.list())}\n\n`);
      res.write(`event: workspaces\ndata: ${JSON.stringify(sessions.workspaces())}\n\n`);
      res.write(`event: pl-links\ndata: ${JSON.stringify(links.infos())}\n\n`);
      for (const i of links.infos()) res.write(`event: pl-status\ndata: ${JSON.stringify(i)}\n\n`);
      res.deviceId = who.device.id;
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/subscribe' && req.method === 'POST') {
      const sub = await readBody(req);
      if (!sub?.endpoint) return send(res, 400, { error: 'bad subscription' });
      push.subscribe(who.device.id, sub);
      return send(res, 200, { ok: true });
    }
    // The key pair the phone's alerts are signed with, for the phone to hand to machines it pairs itself (each
    // machine's peerlink then pushes to the same subscription). Paired devices only, like everything under /api.
    if (url.pathname === '/api/push/vapid' && req.method === 'GET') {
      return send(res, 200, { publicKey: cfg.vapid.publicKey, privateKey: cfg.vapid.privateKey, subject: cfg.vapid.subject });
    }
    if (url.pathname === '/api/notify-prefs') {
      if (req.method === 'POST') return send(res, 200, push.setPrefs(await readBody(req)));
      return send(res, 200, push.prefs());
    }
    if (url.pathname === '/api/test-push' && req.method === 'POST') {
      const r = await push.send({ type: 'alert', title: 'phone-companion', body: 'Push works. ✓', tag: 'test' });
      return send(res, 200, r);
    }
    if (url.pathname === '/api/approve' && req.method === 'POST') {
      const { id, decision } = await readBody(req);
      if (!['allow', 'deny'].includes(decision)) return send(res, 400, { error: 'decision must be allow|deny' });
      const r = await answerApproval(id, decision);
      return send(res, r.status, r.body);
    }
    if (url.pathname === '/api/answer' && req.method === 'POST') {
      const { id, answers } = await readBody(req);
      const r = await answerQuestion(id, answers);
      return send(res, r.status, r.body);
    }
    const up = url.pathname.match(/^\/api\/uploads\/([^/]+)$/);
    if (up && req.method === 'GET') {
      if (!UPLOAD_NAME.test(up[1])) return send(res, 404, { error: 'not found' });
      return fs.readFile(path.join(UPLOADS, up[1]), (err, data) => {
        if (err) return send(res, 404, { error: 'not found' });
        send(res, 200, data, { 'Content-Type': Object.keys(IMAGE_EXT).find((t) => IMAGE_EXT[t] === up[1].split('.').pop()), 'Cache-Control': 'private, max-age=2592000, immutable' });
      });
    }
    if (url.pathname.startsWith('/api/pl/')) {
      // /api/pl/... is this PC's peerlink; /api/pl/@<machine>/... another machine's.
      let p = url.pathname.slice(8);
      if (p === 'links' && req.method === 'GET') return send(res, 200, { links: links.infos() });
      if (p === 'links' && req.method === 'POST') {
        try { return send(res, 200, await links.add(await readBody(req))); } catch (e) { return send(res, e.status || 500, { error: e.message }); }
      }
      const lb = p.match(/^links\/([\w-]{1,40})\/label$/);
      if (lb && req.method === 'POST') {
        try { return send(res, 200, links.setLabel(lb[1], (await readBody(req)).label)); } catch (e) { return send(res, e.status || 500, { error: e.message }); }
      }
      const sp = p.match(/^links\/([\w-]{1,40})\/selfpush$/);
      if (sp && req.method === 'POST') {
        try { return send(res, 200, links.setSelfPush(sp[1], !!(await readBody(req)).on)); } catch (e) { return send(res, e.status || 500, { error: e.message }); }
      }
      const mv = p.match(/^links\/([\w-]{1,40})\/url$/);
      if (mv && req.method === 'POST') {
        try { return send(res, 200, links.setUrl(mv[1], (await readBody(req)).url)); } catch (e) { return send(res, e.status || 500, { error: e.message }); }
      }
      const rm = p.match(/^links\/([\w-]{1,40})\/remove$/);
      if (rm && req.method === 'POST') {
        try { links.remove(rm[1]); return send(res, 200, { ok: true }); } catch (e) { return send(res, e.status || 500, { error: e.message }); }
      }
      let client = pl;
      const at = p.match(/^@([\w-]{1,40})\/(.*)$/);
      if (at) {
        client = links.get(at[1]);
        if (!client) return send(res, 404, { error: 'no such machine' });
        p = at[2];
      }
      return await plRoute(p, req, res, url, client);
    }
    // Read-only files: ?path=<absolute or relative>&base=<terminal> (relative paths resolve
    // against that session's folder).
    if ((url.pathname === '/api/files/view' || url.pathname === '/api/files/raw') && req.method === 'GET') {
      const t = url.searchParams.get('base');
      const term = t ? sessions.terminal(t) : null;
      const base = term ? sessions.cwdOf(term) : undefined;
      try {
        if (url.pathname.endsWith('/raw')) return files.raw(url.searchParams.get('path'), base, res);
        return send(res, 200, files.view(url.searchParams.get('path'), base));
      } catch (e) {
        return send(res, e.status || 500, { error: e.status ? e.message : 'could not read file' });
      }
    }
    if (url.pathname === '/api/usage' && req.method === 'GET') {
      const [u, snap] = await Promise.all([usage.summary(), pl.info().status === 'active' ? pl.call('GET', 'snapshot') : null]);
      // peerlink holds all agents when a turn dies on the usage limit; it knows the reset time.
      return send(res, 200, { ...u, limit: snap?.status === 200 ? snap.body.status?.limit ?? null : undefined });
    }
    if (url.pathname === '/api/workspaces' && req.method === 'GET') { rosterSoon(); return send(res, 200, sessions.workspaces()); }
    // Agents through the herdr window: start, end, show; its spaces/tabs for the desk.
    if (url.pathname === '/api/herdr' && req.method === 'GET') return send(res, 200, { herdr: await herdr.ls() });
    if (url.pathname === '/api/agents/folders' && req.method === 'GET') {
      return send(res, 200, herdr.folders((sessions.all || []).map((t) => sessions.cwdOf(t))));
    }
    if (url.pathname.startsWith('/api/agents/') && req.method === 'POST') {
      const what = url.pathname.slice('/api/agents/'.length);
      const body = await readBody(req);
      try {
        if (what === 'start') {
          const r = await herdr.start(body);
          console.log(`[agents] started ${body.kind || 'claude'} in ${body.folder} via ${r.via}: ${r.terminal || '?'}`);
          return send(res, 200, r);
        }
        if (what === 'stop' || what === 'focus') {
          const t = String(body.terminal || '');
          if (!sessions.isLive(t)) return send(res, 404, { error: 'no such terminal' });
          if (what === 'focus') return send(res, 200, await herdr.focus(t));
          console.log(`[agents] ending ${t}`);
          return send(res, 200, await herdr.stop(t));
        }
      } catch (e) {
        return send(res, e.status || 502, { error: e.message });
      }
      return send(res, 404, { error: 'not found' });
    }
    // Repo names to GitHub repos, so "api PR #79" and Jira keys in messages become links.
    if (url.pathname === '/api/repos' && req.method === 'GET') {
      const jira = String(cfg.jiraBaseUrl || '').replace(/\/+$/, '');
      return send(res, 200, { ...repoMap(cfg.repoAliases || {}), jira, jiraKeys: cfg.jiraKeys || [] });
    }
    // Slash commands for the terminal's picker: recent (with arguments) and available.
    if (url.pathname === '/api/commands' && req.method === 'GET') {
      const t = url.searchParams.get('t');
      const term = t ? sessions.terminal(t) : null;
      const cwd = term ? sessions.cwdOf(term) : undefined;
      return send(res, 200, { recent: commands.recent(cwd), available: commands.available(cwd) });
    }

    const m = url.pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]{1,40})\/(chat|stream|send|interrupt|upload|diff)$/);
    if (m) return await sessionRoute(m[1], m[2], req, res, url);

    send(res, 404, { error: 'not found' });
  } catch (e) {
    // The phone dropping the connection mid-request (e.g. an upload on a weak signal) is normal.
    if (e?.code === 'ECONNRESET' || e?.message === 'aborted') { console.warn(`[http] ${req.method} ${url.pathname}: client went away`); return; }
    console.error('[http]', e);
    if (!res.headersSent && !res.destroyed) send(res, 500, { error: 'internal' });
  }
});

// Last line of defence: log a stray rejection instead of taking every phone offline.
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
sessions.start();
usage.scan().catch((e) => console.warn('[usage] scan failed', e.message));
attachTerminals(server, { auth, sessions, links });
server.listen(cfg.port, '127.0.0.1', () => {
  console.log(`phone-companion on http://127.0.0.1:${cfg.port}  (state: ${STATE_DIR})`);
});
