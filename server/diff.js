// Read-only view of a session's git repo: uncommitted changes (staged, unstaged, new files) and
// recent commits, as per-file patches for the phone. Only fixed, read-only git commands run.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_FILE_LINES = 4000;      // per file; the rest is cut with a note
const MAX_UNTRACKED = 30;         // new files shown with content
const MAX_UNTRACKED_BYTES = 256 * 1024;

function git(cwd, args, { maxBuffer = 16 << 20 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args],
      { windowsHide: true, maxBuffer, timeout: 15000, encoding: 'utf8' },
      (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout)));
  });
}

// Split `git diff` / `git show` output into one entry per file.
export function parsePatch(text, source) {
  const files = [];
  const chunks = String(text).replace(/\r/g, '').split(/^(?=diff --git )/m).filter((c) => c.startsWith('diff --git '));
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(lines[0]) || [];
    let from = head[1], to = head[2], status = 'M', binary = false;
    let i = 1;
    for (; i < lines.length && !lines[i].startsWith('@@'); i++) {
      const l = lines[i];
      if (l.startsWith('new file')) status = 'A';
      else if (l.startsWith('deleted file')) status = 'D';
      else if (l.startsWith('rename from ')) { from = l.slice(12); status = 'R'; }
      else if (l.startsWith('rename to ')) to = l.slice(10);
      else if (l.startsWith('Binary files')) binary = true;
      else if (l.startsWith('--- a/')) from = l.slice(6);
      else if (l.startsWith('+++ b/')) to = l.slice(6);
    }
    const body = lines.slice(i);
    let add = 0, del = 0;
    for (const l of body) { if (l[0] === '+') add++; else if (l[0] === '-') del++; }
    const truncated = body.length > MAX_FILE_LINES;
    files.push({
      path: status === 'D' ? from : to, from: status === 'R' ? from : undefined, status, source, binary,
      add, del, lines: truncated ? body.slice(0, MAX_FILE_LINES) : body, truncated: truncated ? body.length : 0,
    });
  }
  return files;
}

// A new (untracked) file as an all-added patch.
function untrackedFile(root, rel) {
  const abs = path.join(root, rel);
  let st;
  try { st = fs.statSync(abs); } catch { return null; }
  if (!st.isFile()) return null;
  if (st.size > MAX_UNTRACKED_BYTES) return { path: rel, status: 'A', source: 'new', binary: false, add: 0, del: 0, lines: [], tooBig: st.size };
  const buf = fs.readFileSync(abs);
  if (buf.includes(0)) return { path: rel, status: 'A', source: 'new', binary: true, add: 0, del: 0, lines: [] };
  const text = buf.toString('utf8').replace(/\r/g, '').replace(/\n$/, '');
  const body = text === '' ? [] : text.split('\n').map((l) => `+${l}`);
  const truncated = body.length > MAX_FILE_LINES;
  return {
    path: rel, status: 'A', source: 'new', binary: false, add: body.length, del: 0,
    lines: [`@@ -0,0 +1,${body.length} @@`, ...(truncated ? body.slice(0, MAX_FILE_LINES) : body)], truncated: truncated ? body.length : 0,
  };
}

async function repoInfo(cwd) {
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
  const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
  return { root, branch };
}

export async function workingTree(cwd) {
  const { root, branch } = await repoInfo(cwd);
  const [staged, unstaged, status] = await Promise.all([
    git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', '-M', '-U3']),
    git(root, ['diff', '--no-color', '--no-ext-diff', '-M', '-U3']),
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
  ]);
  const untracked = status.split('\0').filter((e) => e.startsWith('?? ')).map((e) => e.slice(3));
  const files = [...parsePatch(staged, 'staged'), ...parsePatch(unstaged, 'unstaged')];
  for (const rel of untracked.slice(0, MAX_UNTRACKED)) { const f = untrackedFile(root, rel); if (f) files.push(f); }
  return { root, branch, files, moreUntracked: Math.max(0, untracked.length - MAX_UNTRACKED) };
}

export async function commits(cwd, n = 15) {
  const { root, branch } = await repoInfo(cwd);
  const out = await git(root, ['log', `-${n}`, '--format=%h%x1f%H%x1f%s%x1f%an%x1f%ct', '--shortstat']).catch(() => '');
  const list = [];
  for (const line of out.replace(/\r/g, '').split('\n')) {
    if (line.includes('\x1f')) {
      const [sha, full, subject, author, ct] = line.split('\x1f');
      list.push({ sha, full, subject, author, ts: Number(ct), add: 0, del: 0, files: 0 });
    } else if (line.trim() && list.length) {
      const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(line);
      if (m) Object.assign(list[list.length - 1], { files: +m[1], add: +(m[2] || 0), del: +(m[3] || 0) });
    }
  }
  return { root, branch, commits: list };
}

export async function commit(cwd, sha) {
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) throw Object.assign(new Error('bad commit id'), { status: 400 });
  const { root, branch } = await repoInfo(cwd);
  const meta = (await git(root, ['show', '-s', '--format=%h%x1f%s%x1f%an%x1f%ct%x1f%b', sha])).split('\x1f');
  const patch = await git(root, ['show', '--no-color', '--no-ext-diff', '-M', '-U3', '--format=', sha]);
  return {
    root, branch,
    commit: { sha: meta[0], subject: meta[1], author: meta[2], ts: Number(meta[3]), body: (meta[4] || '').trim() },
    files: parsePatch(patch, 'commit'),
  };
}
