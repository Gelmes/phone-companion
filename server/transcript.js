// Claude Code transcript (.jsonl) -> chat items, with incremental tailing.
//
// Item shapes sent to the phone:
//   { id, role: 'user'|'assistant', kind: 'text', text, ts, source? }
//   { id, role: 'assistant', kind: 'tool', name, input, summary, ts, result?: { text, isError, truncated } }
// Tool results arrive later (in a user record) and patch the tool item by id.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeTool } from './sessions.js';

const MAX_RESULT = 4000;   // chars of tool output kept per call
const MAX_INPUT = 20000;   // chars of tool input (Edit/Write bodies) kept

const clip = (s, n) => (s.length > n ? { text: s.slice(0, n), truncated: true } : { text: s, truncated: false });

function stripReminders(s) {
  return s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

// Where a user-role text came from, so the phone can style it.
function userSource(rec, text) {
  if (rec.isCompactSummary) return 'compact';
  if (/^<hc from=/.test(text)) return 'peer';
  if (/^<command-(name|message)>/.test(text) || /^<local-command-stdout>/.test(text)) return 'command';
  if (rec.origin?.kind && rec.origin.kind !== 'human') return rec.origin.kind;
  return 'human';
}

function cleanUserText(text) {
  let t = stripReminders(text);
  const hc = t.match(/^<hc from="([^"]+)">([\s\S]*?)<\/hc>$/);
  if (hc) t = hc[2].trim();
  const cmd = t.match(/<command-name>([^<]*)<\/command-name>[\s\S]*?(?:<command-args>([^<]*)<\/command-args>)?/);
  if (cmd) t = `${cmd[1]} ${cmd[2] || ''}`.trim();
  t = t.replace(/<\/?local-command-stdout>/g, '').trim();
  const note = t.match(/^<task-notification>[\s\S]*?<summary>([\s\S]*?)<\/summary>/);
  if (note) t = `⚙ ${note[1].trim()}`;
  // Plugin-delivered messages carry instructions meant for Claude; keep just the message.
  t = t.replace(/\n*\(Reply with send_message[\s\S]*$/, '').replace(/^The peerlink plugin sent a message:\n/, '').trim();
  return t;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[image]' : '')).join('\n');
  return '';
}

// Keep only what the phone renders for a tool's input.
function slimInput(name, input = {}) {
  const pick = (...keys) => Object.fromEntries(keys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
  let out;
  switch (name) {
    case 'Edit': out = pick('file_path', 'old_string', 'new_string', 'replace_all'); break;
    case 'MultiEdit': out = pick('file_path', 'edits'); break;
    case 'Write': out = pick('file_path', 'content'); break;
    case 'Bash': case 'PowerShell': out = pick('command', 'description'); break;
    default: out = input;
  }
  const s = JSON.stringify(out);
  return s.length > MAX_INPUT ? { _truncated: true, ...pick('file_path', 'command', 'description') } : out;
}

// Parses records into items. Stateful so tailing can patch earlier tool items.
export class TranscriptParser {
  constructor() { this.items = []; this.toolIndex = new Map(); }

  // Returns { added: Item[], patched: Item[] }
  push(rec) {
    const added = []; const patched = [];
    if (!rec || rec.isSidechain || rec.isMeta) return { added, patched };
    const ts = rec.timestamp ? Date.parse(rec.timestamp) : null;
    const content = rec.message?.content;

    if (rec.type === 'user') {
      if (typeof content === 'string') {
        const text = cleanUserText(content);
        if (text) added.push({ id: rec.uuid, role: 'user', kind: 'text', text, ts, source: userSource(rec, content) });
      } else if (Array.isArray(content)) {
        content.forEach((c, i) => {
          if (c.type === 'tool_result') {
            const item = this.toolIndex.get(c.tool_use_id);
            if (item) {
              const r = clip(resultText(c.content), MAX_RESULT);
              item.result = { text: r.text, truncated: r.truncated, isError: !!c.is_error };
              patched.push(item);
            }
          } else if (c.type === 'text') {
            const text = cleanUserText(c.text);
            if (text) added.push({ id: `${rec.uuid}:${i}`, role: 'user', kind: 'text', text, ts, source: userSource(rec, c.text) });
          }
        });
      }
    } else if (rec.type === 'assistant' && Array.isArray(content)) {
      content.forEach((c, i) => {
        if (c.type === 'text' && c.text.trim()) {
          added.push({ id: `${rec.uuid}:${i}`, role: 'assistant', kind: 'text', text: c.text.trim(), ts });
        } else if (c.type === 'tool_use') {
          const item = { id: c.id, role: 'assistant', kind: 'tool', name: c.name, summary: describeTool(c.name, c.input), input: slimInput(c.name, c.input), ts };
          this.toolIndex.set(c.id, item);
          added.push(item);
        }
      });
    }
    this.items.push(...added);
    return { added, patched };
  }
}

// One tailer per transcript file, shared by every phone watching it.
const tailers = new Map();

class Tailer {
  constructor(file) {
    this.file = file;
    this.offset = 0;
    this.partial = '';
    this.parser = new TranscriptParser();
    this.listeners = new Set();
    this.readMore();
  }

  readMore() {
    let fd;
    try {
      fd = fs.openSync(this.file, 'r');
      const size = fs.fstatSync(fd).size;
      if (size < this.offset) { this.offset = 0; this.partial = ''; this.parser = new TranscriptParser(); } // rewritten
      if (size === this.offset) return { added: [], patched: [] };
      const buf = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      this.offset = size;
      const text = this.partial + buf.toString('utf8');
      const lines = text.split('\n');
      this.partial = lines.pop();
      const added = []; const patched = new Map();
      for (const line of lines) {
        if (!line.trim()) continue;
        let rec; try { rec = JSON.parse(line); } catch { continue; }
        const r = this.parser.push(rec);
        added.push(...r.added);
        for (const p of r.patched) patched.set(p.id, p);
      }
      // A tool added and finished in the same read only needs the add.
      const addedIds = new Set(added.map((a) => a.id));
      return { added, patched: [...patched.values()].filter((p) => !addedIds.has(p.id)) };
    } catch {
      return { added: [], patched: [] };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    if (!this.watcher) {
      let timer = null;
      const onChange = () => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          const r = this.readMore();
          if (r.added.length || r.patched.length) for (const l of this.listeners) l(r);
        }, 60);
      };
      try { this.watcher = fs.watch(this.file, onChange); } catch { /* fall back to polling */ }
      this.poll = setInterval(onChange, 1500); // fs.watch on Windows can miss appends
    }
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size) { this.watcher?.close(); clearInterval(this.poll); this.watcher = null; }
    };
  }
}

export function tailer(file) {
  let t = tailers.get(file);
  if (!t) { t = new Tailer(file); tailers.set(file, t); }
  else t.readMore();
  return t;
}

// ~/.claude/projects/<mangled cwd>/  e.g. C:\Users\x\proj -> C--Users-x-proj
export function projectDir(cwd) {
  return path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
}

// Best guess when no hook has told us the transcript yet: newest .jsonl for that folder.
export function newestTranscript(cwd) {
  try {
    const dir = projectDir(cwd);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f: path.join(dir, f), m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return files[0]?.f || null;
  } catch { return null; }
}
