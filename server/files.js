// Read-only files for the phone: open a file an agent attached or mentioned, or browse a repo.
// Limited to the user's home folder (which includes the temp/scratchpad folders), with a
// deny-list for secrets. Paths are resolved through symlinks before the checks.
// (The web terminal can already read anything; this keeps the obvious secrets out of reach.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATE_DIR } from './store.js';

const HOME = fs.realpathSync.native(os.homedir());
const TEXT_MAX = 1 << 20;            // text shown inline: first 1 MB
const RAW_MAX = 50 << 20;            // raw download limit
const LIST_MAX = 2000;
// Where a relative path is looked for after the agent's own folder (config.json "fileRoots" adds more).
let ROOTS = [path.join(HOME, 'Documents', 'Projects'), path.join(HOME, 'Documents', 'Notes')];
export function addRoots(list) { if (Array.isArray(list)) ROOTS = [...list.filter((x) => typeof x === 'string'), ...ROOTS]; }

const DENY_DIRS = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.peerlink', '.config/gh'];
const DENY_FILES = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|kdbx|ppk)$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.credentials\.json$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^\.npmrc$/i, /^\.pypirc$/i];
const DENY_ABS = [STATE_DIR, path.join(HOME, '.claude', '.credentials.json'), path.join(HOME, 'AppData', 'Roaming', 'Microsoft', 'Credentials')]
  .map((p) => p.toLowerCase());

const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp' };
const OTHER = { '.pdf': 'application/pdf', '.json': 'application/json', '.html': 'text/plain; charset=utf-8', '.htm': 'text/plain; charset=utf-8' };

class FileError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function denied(abs) {
  const low = abs.toLowerCase();
  if (DENY_ABS.some((d) => low === d || low.startsWith(d + path.sep))) return true;
  const rel = path.relative(HOME, abs).split(path.sep);
  const relLow = rel.map((s) => s.toLowerCase()).join('/');
  if (DENY_DIRS.some((d) => relLow === d || relLow.startsWith(d + '/') || relLow.includes('/' + d + '/'))) return true;
  return DENY_FILES.some((re) => re.test(path.basename(abs)));
}

// path (absolute, or relative to base) -> real absolute path inside HOME, or throws.
export function resolve(p, base) {
  if (typeof p !== 'string' || !p.trim()) throw new FileError(400, 'no path');
  let q = p.trim().replace(/^["'`]|["'`]$/g, '').replace(/^~(?=[\\/]|$)/, HOME);
  if (/^\/[a-z]\//i.test(q)) q = `${q[1]}:${q.slice(2)}`;           // /c/Users/... (Git Bash style)
  // A relative path not in the agent's folder may be one of the usual places: agents name vault
  // notes as "Daily\2026-11-25 x.md" and other repos as "other-repo\x.py".
  const tries = path.isAbsolute(q) ? [path.normalize(q)]
    : [...new Set([base || HOME, ...ROOTS].map((r) => path.resolve(r, q)))];
  let real;
  for (const abs of tries) { try { real = fs.realpathSync.native(abs); break; } catch {} }
  if (!real) throw new FileError(404, 'not found');
  if (real !== HOME && !real.toLowerCase().startsWith(HOME.toLowerCase() + path.sep)) throw new FileError(403, 'outside your home folder');
  if (denied(real)) throw new FileError(403, 'this file is on the deny-list (secrets)');
  return real;
}

const kindOf = (abs, buf) => {
  const ext = path.extname(abs).toLowerCase();
  if (IMAGE[ext]) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (buf && buf.subarray(0, 8000).includes(0)) return 'binary';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  return 'text';
};

// What the viewer needs: a folder listing, or the file's kind and (for text) its content.
export function view(p, base) {
  const abs = resolve(p, base);
  const st = fs.statSync(abs);
  const parent = path.dirname(abs);
  const up = abs !== HOME && parent !== abs ? parent : null;
  if (st.isDirectory()) {
    let ents = fs.readdirSync(abs, { withFileTypes: true });
    const total = ents.length;
    ents = ents.filter((e) => !denied(path.join(abs, e.name))).slice(0, LIST_MAX);
    const entries = ents.map((e) => {
      let size = null, mtime = null;
      try { const s = fs.statSync(path.join(abs, e.name)); size = s.isFile() ? s.size : null; mtime = s.mtimeMs; } catch {}
      return { name: e.name, dir: e.isDirectory(), size, mtime };
    }).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return { path: abs, kind: 'dir', up, entries, more: Math.max(0, total - LIST_MAX) };
  }
  const head = Buffer.alloc(Math.min(st.size, TEXT_MAX));
  const fd = fs.openSync(abs, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  const kind = kindOf(abs, head);
  const out = { path: abs, kind, up, size: st.size, mtime: st.mtimeMs };
  if (kind === 'text' || kind === 'markdown') {
    out.text = head.toString('utf8').replace(/\r\n/g, '\n');
    out.truncated = st.size > TEXT_MAX;
  }
  return out;
}

// Stream the file itself (images, downloads).
export function raw(p, base, res) {
  const abs = resolve(p, base);
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new FileError(400, 'not a file');
  if (st.size > RAW_MAX) throw new FileError(413, 'file too large');
  const ext = path.extname(abs).toLowerCase();
  const type = IMAGE[ext] || OTHER[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'private, no-cache',
    // Never let an SVG or HTML file run as a page on our origin.
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${IMAGE[ext] || ext === '.pdf' ? 'inline' : 'attachment'}; filename="${path.basename(abs).replace(/["\\\r\n]/g, '_')}"`,
  });
  fs.createReadStream(abs).pipe(res);
}

export { FileError };
