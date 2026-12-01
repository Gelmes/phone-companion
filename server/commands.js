// Slash commands for the terminal's command picker: what you typed before (Claude Code's own
// prompt history, ~/.claude/history.jsonl, arguments included) and what is available (built-ins,
// personal / project / plugin skills and commands). Read-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLAUDE = path.join(os.homedir(), '.claude');

// Claude Code's built-in commands (2.1.x), with short descriptions.
const BUILTIN = [
  ['clear', 'Start a new conversation (clears context)'],
  ['compact', 'Summarize the conversation to free context'],
  ['context', 'Show what fills the context window'],
  ['resume', 'Resume an earlier conversation'],
  ['rewind', 'Go back to an earlier point'],
  ['model', 'Change the model'],
  ['fast', 'Toggle fast mode'],
  ['usage', 'Plan usage and limits'],
  ['cost', 'Tokens and cost of this session'],
  ['status', 'Version, model, account, connections'],
  ['mcp', 'Manage MCP servers (and log in to them)'],
  ['login', 'Log in (e.g. /login microsoft for an MCP server)'],
  ['logout', 'Log out'],
  ['config', 'Settings'],
  ['permissions', 'Allow / deny rules'],
  ['hooks', 'Manage hooks'],
  ['agents', 'Manage subagents'],
  ['plugin', 'Manage plugins'],
  ['reload-plugins', 'Reload plugins'],
  ['memory', 'Edit memory files'],
  ['init', 'Write a CLAUDE.md for this repo'],
  ['add-dir', 'Add a working folder'],
  ['rename', 'Rename this session'],
  ['export', 'Export the conversation'],
  ['todos', 'Show the todo list'],
  ['tasks', 'Background tasks'],
  ['doctor', 'Check the installation'],
  ['help', 'Help'],
  ['exit', 'Quit Claude Code'],
];

function frontmatter(file) {
  try {
    const head = fs.readFileSync(file, 'utf8').slice(0, 4000);
    const m = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return {};
    const out = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^(name|description):\s*(.*)$/);
      if (kv) out[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '').trim();
    }
    return out;
  } catch { return {}; }
}

const short = (s) => (s && s.length > 110 ? `${s.slice(0, 107)}…` : s || '');

// Skills (<dir>/skills/<name>/SKILL.md) and commands (<dir>/commands/<name>.md) under a .claude dir.
function scan(dir, prefix, source, out) {
  let entries;
  try { entries = fs.readdirSync(path.join(dir, 'skills'), { withFileTypes: true }); } catch { entries = []; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const f = path.join(dir, 'skills', e.name, 'SKILL.md');
    if (!fs.existsSync(f)) continue;
    const fm = frontmatter(f);
    out.push({ name: prefix + (fm.name || e.name), desc: short(fm.description), source });
  }
  try { entries = fs.readdirSync(path.join(dir, 'commands'), { withFileTypes: true }); } catch { entries = []; }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    const fm = frontmatter(path.join(dir, 'commands', e.name));
    out.push({ name: prefix + e.name.slice(0, -3), desc: short(fm.description), source });
  }
}

export function available(cwd) {
  const out = BUILTIN.map(([name, desc]) => ({ name, desc, source: 'built-in' }));
  scan(CLAUDE, '', 'personal', out);
  // Skills synced from claude.ai show as anthropic-skills:<name>.
  try {
    for (const d of fs.readdirSync(path.join(CLAUDE, 'skills', 'synced'))) {
      if (d.startsWith('.')) continue;
      const root = path.join(CLAUDE, 'skills', 'synced', d);
      let names; try { names = fs.readdirSync(root); } catch { continue; }
      for (const s of names) {
        const fm = frontmatter(path.join(root, s, 'SKILL.md'));
        if (fm.name || fs.existsSync(path.join(root, s, 'SKILL.md'))) out.push({ name: `anthropic-skills:${fm.name || s}`, desc: short(fm.description), source: 'claude.ai' });
      }
    }
  } catch {}
  // The project's folder and its parents (Claude Code reads .claude/ up the tree).
  if (cwd) {
    let d = path.resolve(cwd);
    for (let i = 0; i < 6; i++) {
      if (path.resolve(d) !== path.resolve(os.homedir())) scan(path.join(d, '.claude'), '', path.basename(d) || d, out);
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  try {
    const inst = JSON.parse(fs.readFileSync(path.join(CLAUDE, 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const [key, list] of Object.entries(inst.plugins || {})) {
      const plugin = key.split('@')[0];
      for (const p of [].concat(list)) if (p.installPath) scan(p.installPath, `${plugin}:`, `plugin ${plugin}`, out);
    }
  } catch {}
  const seen = new Set();
  return out.filter((c) => !seen.has(c.name) && seen.add(c.name));
}

// Slash commands from Claude Code's prompt history, newest first, one per distinct text.
// Those typed in this project come first.
export function recent(cwd, limit = 20) {
  let lines;
  try {
    const buf = fs.readFileSync(path.join(CLAUDE, 'history.jsonl'), 'utf8');
    lines = buf.slice(-2_000_000).split('\n');
  } catch { return []; }
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const known = new Set(available(cwd).map((c) => c.name));
  const here = norm(cwd);
  const items = new Map();
  for (const line of lines) {
    if (!line.includes('"display":"/')) continue;
    let h; try { h = JSON.parse(line); } catch { continue; }
    const text = String(h.display || '').trim();
    const m = text.match(/^\/([A-Za-z][\w:.-]*)(?: (.*))?$/);
    if (!m || text.length > 200 || text.includes('\n')) continue;
    // A prompt that merely starts with "/" ("/can you …"): unknown name and a sentence after it.
    if (!known.has(m[1]) && (m[2] || '').split(/\s+/).length > 2) continue;
    const prev = items.get(text);
    const it = prev || { text, count: 0, ts: 0, here: false };
    it.count += 1; it.ts = Math.max(it.ts, h.timestamp || 0); it.here ||= !!here && norm(h.project) === here;
    items.set(text, it);
  }
  return [...items.values()]
    .sort((a, b) => (b.here - a.here) || (b.ts - a.ts))
    .slice(0, limit)
    .map(({ text, count, here: h }) => ({ text, count, here: h }));
}
