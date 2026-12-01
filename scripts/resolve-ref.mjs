// What a piece of terminal text points at, with the phone's rules, for the herdr mods
// (~/.config/herdr-app/mods/pc-open and pc-menu):
//   node scripts/resolve-ref.mjs find <text> [cwd]   -> {"items":[{label, kind:"url"|"file", url|path, line?}]}
//   node scripts/resolve-ref.mjs open <item json>    -> opens it: URLs in the browser, vault notes
//                                                       in Obsidian, other files in VS Code at the line
// Text can be a path (relative ones are tried from cwd, then config.json fileRoots, Projects and Notes), a
// URL, "api PR #79", "owner/repo#12", "#101" (the repo of cwd) or a Jira key ("ABC-454").
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { STATE_DIR, loadConfig } from '../server/store.js';
import { repoMap } from '../server/repos.js';
import * as files from '../server/files.js';
import { refsIn } from '../public/refs.js';
import { isPathLike } from '../public/md.js';

const CACHE = path.join(STATE_DIR, 'repos-cache.json');
const CACHE_MS = 10 * 60 * 1000;

function repos(cfg) {
  try {
    const c = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (Date.now() - c.at < CACHE_MS) return c.map;
  } catch {}
  const map = repoMap(cfg.repoAliases || {});
  try { fs.writeFileSync(CACHE, JSON.stringify({ at: Date.now(), map })); } catch {}
  return map;
}

function find(text, cwd) {
  const cfg = loadConfig();
  files.addRoots(cfg.fileRoots);
  const t = String(text || '').trim().replace(/^["'`(<\[]+|["'`)>\],.;]+$/g, '');
  const items = [];
  if (!t) return items;
  if (/^https?:\/\/\S+$/.test(t)) items.push({ label: `Open ${t.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}`, kind: 'url', url: t });
  const bare = isPathLike(t);
  if (bare) {
    try {
      const abs = files.resolve(bare, cwd || undefined);
      const m = /:(\d+)(?:[-:]\d+)?$/.exec(t);
      items.push({ label: `Open ${path.basename(abs)}${m ? `:${m[1]}` : ''}`, kind: 'file', path: abs, line: m ? Number(m[1]) : undefined });
    } catch {}
  }
  const map = { ...repos(cfg), jira: String(cfg.jiraBaseUrl || '').replace(/\/+$/, ''), jiraKeys: cfg.jiraKeys || [] };
  const folder = String(cwd || '').split(/[\\/]/).filter(Boolean).pop()?.toLowerCase();
  const state = { last: (folder && (map.folders?.[folder] || map.aliases?.[folder])) || null };
  for (const p of refsIn(t, map, state)) {
    if (typeof p === 'string' || items.some((i) => i.url === p.href)) continue;
    const what = /\/browse\//.test(p.href) ? 'in Jira' : 'on GitHub';
    const label = /\/browse\//.test(p.href) ? p.label : `${p.href.split('/')[4]} #${p.href.split('/').pop()}`;
    items.push({ label: `Open ${label} ${what}`, kind: 'url', url: p.href });
  }
  return items;
}

const detached = (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
const browse = (url) => detached('rundll32', ['url.dll,FileProtocolHandler', url]);

function vscode() {
  try {
    const cmd = execFileSync('where', ['code.cmd'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
    const exe = path.resolve(path.dirname(cmd), '..', 'Code.exe');
    if (fs.existsSync(exe)) return exe;
  } catch {}
  return null;
}

function open(item) {
  if (item.kind === 'url' && /^https?:\/\//.test(item.url)) return browse(item.url);
  if (item.kind !== 'file' || !item.path) throw new Error('nothing to open');
  const abs = files.resolve(item.path);   // re-checked: inside home, not on the deny-list
  const vault = loadConfig().obsidianVault;   // config.json: .md notes under it open in Obsidian
  if (vault && /\.md$/i.test(abs) && abs.toLowerCase().startsWith(path.resolve(vault).toLowerCase() + path.sep)) {
    return browse(`obsidian://open?path=${encodeURIComponent(abs)}`);
  }
  const code = vscode();
  if (code) return detached(code, ['-g', item.line ? `${abs}:${item.line}` : abs]);
  return browse(abs);   // no VS Code: the file's default app
}

const [cmd, arg, cwd] = process.argv.slice(2);
try {
  if (cmd === 'find') console.log(JSON.stringify({ items: find(arg, cwd) }));
  else if (cmd === 'open') { open(JSON.parse(arg)); console.log(JSON.stringify({ ok: true })); }
  else { console.error('usage: resolve-ref.mjs find <text> [cwd] | open <item json>'); process.exit(2); }
} catch (e) {
  console.log(JSON.stringify({ error: e.message }));
  process.exit(1);
}
