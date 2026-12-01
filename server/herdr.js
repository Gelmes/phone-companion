// Start, end and show agents through the herdr window's command interface (`herdr-app do`), so a
// new agent gets a real herdr tab (not "Headless") and is where you expect it at the desk.
// When the herdr window isn't running, starting falls back to `hc run --bg` (no pane), and ending
// to `hc kill`.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hc } from './hc.js';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HC_/i.test(k)));
const HOME = os.homedir();
const PROJECTS = path.join(HOME, 'Documents', 'Projects');

function app(args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    execFile('herdr-app', args, { env, timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      let body = null; try { body = JSON.parse(stdout); } catch {}
      if (err || body?.error) {
        const e = new Error(body?.error || String(stderr || err?.message || 'herdr-app failed').trim());
        e.noWindow = !body; // no JSON at all: the window isn't running (or herdr-app is missing)
        return reject(e);
      }
      resolve(body ?? {});
    });
  });
}

// Spaces, tabs and their terminals as the herdr window shows them (null: window not running).
export async function ls() {
  try { return await app(['ls'], 8000); } catch { return null; }
}

// Bring an agent up in the herdr window.
export const focus = (terminal) => app(['do', 'agent.focus', '--terminal', terminal]);

// A folder must exist, be a directory, and sit inside the home folder.
function checkFolder(folder) {
  const abs = path.resolve(String(folder || ''));
  const rel = path.relative(HOME, abs);
  if (!folder || rel.startsWith('..') || path.isAbsolute(rel)) throw Object.assign(new Error('pick a folder inside your home folder'), { status: 400 });
  let st; try { st = fs.statSync(abs); } catch {}
  if (!st?.isDirectory()) throw Object.assign(new Error(`no such folder: ${abs}`), { status: 400 });
  return abs;
}

const ARGV = { claude: ['claude'], shell: ['pwsh', '-NoLogo'] };

// Start Claude Code (or a shell) in a folder: a new herdr tab, or a split of the focused pane.
export async function start({ folder, kind = 'claude', task, place = 'tab', name }) {
  const dir = checkFolder(folder);
  const argv = ARGV[kind];
  if (!argv) throw Object.assign(new Error('kind must be claude or shell'), { status: 400 });
  const msg = typeof task === 'string' && task.trim() ? task.trim().slice(0, 4000) : null;
  const tabName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : path.basename(dir);
  try {
    if (place === 'right' || place === 'down') {
      const r = await app(['do', 'pane.split', '--direction', place, '--argv', JSON.stringify(argv)]);
      return { ...r, via: 'herdr', note: msg ? 'the first message is only sent for a new tab' : undefined };
    }
    const args = ['do', 'tab.new', '--name', tabName, '--folder', dir, '--argv', JSON.stringify(argv), '--focus', 'false'];
    if (msg) args.push('--task', msg);
    return { ...(await app(args)), via: 'herdr' };
  } catch (e) {
    if (!e.noWindow) throw e;
    // No herdr window: start it in hc directly (it shows as Headless until a window gives it a pane).
    const out = await hc.runBg(argv, dir, msg);
    return { terminal: out.address || out.terminal || null, via: 'hc' };
  }
}

// End an agent (and its sub-agents).
export async function stop(terminal) {
  try { return { ...(await app(['do', 'terminal.kill', '--terminal', terminal])), via: 'herdr' }; }
  catch (e) {
    if (!e.noWindow) throw e;
    await hc.kill(terminal);
    return { ok: true, via: 'hc' };
  }
}

// Folders to offer: those of running sessions first, then the Projects folder's children.
export function folders(current = []) {
  const seen = new Set();
  const out = [];
  const add = (p, tag) => { const k = p.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push({ path: p, name: path.basename(p), tag }); } };
  for (const p of current) if (p) add(p, 'running');
  // Then the Projects folder's children, most recently changed first.
  try {
    const kids = fs.readdirSync(PROJECTS, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => { const p = path.join(PROJECTS, d.name); let m = 0; try { m = fs.statSync(p).mtimeMs; } catch {} return { p, m }; })
      .sort((a, b) => b.m - a.m);
    for (const { p } of kids) add(p, '');
  } catch {}
  return out;
}
