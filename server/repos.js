// Which GitHub repo a name in a message means ("api PR #79", "web #101"), so the app can link
// PR and issue numbers. Built from the git remotes of the Projects folders, plus a few short names
// agents use, plus config.json "repoAliases" ({ "alias": "owner/repo" }) to add or override.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROJECTS = path.join(os.homedir(), 'Documents', 'Projects');
// Short names agents use that can't be worked out from folder names.
const DEFAULTS = {};

// "git@github.com:o/r.git" or "https://github.com/o/r(.git)" -> "o/r"
function slugOf(url) {
  const m = String(url).trim().match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

// The origin URL from .git/config (a worktree's .git is a file pointing at the main one).
function originOf(dir) {
  try {
    let git = path.join(dir, '.git');
    if (fs.statSync(git).isFile()) {
      const m = fs.readFileSync(git, 'utf8').match(/gitdir:\s*(.+)/);
      if (!m) return null;
      git = path.resolve(dir, m[1].trim());
      const common = path.join(git, 'commondir');
      if (fs.existsSync(common)) git = path.resolve(git, fs.readFileSync(common, 'utf8').trim());
    }
    const cfg = fs.readFileSync(path.join(git, 'config'), 'utf8');
    const m = cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
    return m ? slugOf(m[1]) : null;
  } catch { return null; }
}

let cache = null;
let at = 0;
export function repoMap(extra = {}) {
  if (cache && Date.now() - at < 10 * 60_000) return cache;
  const aliases = {};
  const folders = {};
  const prefixes = new Map(); // shortened name -> set of repos (kept only when unique)
  const add = (k, slug) => { if (k && !(k in aliases)) aliases[k] = slug; };
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch {}
  for (const d of dirs) {
    const slug = originOf(path.join(PROJECTS, d.name));
    if (!slug) continue;
    const repo = slug.split('/')[1].toLowerCase();
    folders[d.name.toLowerCase()] = slug;
    add(slug.toLowerCase(), slug);
    add(repo, slug);
    add(d.name.toLowerCase(), slug);
    // my_repo_v2 -> my_repo; my-repo-live -> my-repo (if no other repo shares it)
    for (const name of new Set([repo, d.name.toLowerCase()])) {
      const parts = name.split(/([_-])/);
      for (let n = 3; n < parts.length; n += 2) {
        const p = parts.slice(0, n).join('');
        if (!prefixes.has(p)) prefixes.set(p, new Set());
        prefixes.get(p).add(slug);
      }
    }
  }
  for (const [p, set] of prefixes) if (set.size === 1) add(p, [...set][0]);
  for (const [k, v] of Object.entries({ ...DEFAULTS, ...extra })) if (/^[\w.-]+\/[\w.-]+$/.test(v)) aliases[k.toLowerCase()] = v;
  cache = { aliases, folders };
  at = Date.now();
  return cache;
}
