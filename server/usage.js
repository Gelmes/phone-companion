// Claude Code token usage, from the transcripts in ~/.claude/projects (every assistant line
// carries message.usage). Scanned incrementally: each file is read from where we stopped, into
// hourly buckets kept for 35 days. Offsets and buckets persist in usage-cache.json, so a restart
// doesn't rescan hundreds of MB.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATE_DIR } from './store.js';

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const CACHE = path.join(STATE_DIR, 'usage-cache.json');
const KEEP_MS = 35 * 86400_000;
const CHUNK = 4 << 20;

// cache: { files: { [path]: { off, lastId } }, hours: { [isoHour]: Bucket } }
// Bucket: { in, out, cw, cr, models: { [m]: [in,out,cw,cr] }, projects: { [p]: [in,out,cw,cr] } }
let cache = (() => { try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return { files: {}, hours: {} }; } })();
let scanning = null;
let lastScan = 0;

function save() {
  const tmp = CACHE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cache));
  fs.renameSync(tmp, CACHE);
}

function walk(dir, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

const add4 = (arr, u) => { arr[0] += u[0]; arr[1] += u[1]; arr[2] += u[2]; arr[3] += u[3]; };

function record(rec) {
  const msg = rec.message;
  const u = msg?.usage;
  if (!u || rec.type !== 'assistant') return;
  const ts = Date.parse(rec.timestamp);
  if (!ts || Date.now() - ts > KEEP_MS) return;
  const v = [u.input_tokens || 0, u.output_tokens || 0, u.cache_creation_input_tokens || 0, u.cache_read_input_tokens || 0];
  if (!v[0] && !v[1] && !v[2] && !v[3]) return;
  const hour = new Date(Math.floor(ts / 3600_000) * 3600_000).toISOString();
  const b = (cache.hours[hour] ||= { in: 0, out: 0, cw: 0, cr: 0, models: {}, projects: {} });
  b.in += v[0]; b.out += v[1]; b.cw += v[2]; b.cr += v[3];
  const model = String(msg.model || 'unknown').replace(/^claude-/, '');
  if (model === '<synthetic>') return;
  add4((b.models[model] ||= [0, 0, 0, 0]), v);
  const proj = rec.cwd ? path.win32.basename(rec.cwd) || rec.cwd : 'unknown';
  add4((b.projects[proj] ||= [0, 0, 0, 0]), v);
}

// Read new bytes of one file. Assistant replies are split over several lines that repeat the
// same message id and usage, so count an id once (they are adjacent).
async function scanFile(file) {
  let st;
  try { st = fs.statSync(file); } catch { return; }
  const f = (cache.files[file] ||= { off: 0, lastId: null });
  if (st.size < f.off) { f.off = 0; f.lastId = null; }           // rewritten: start over
  if (st.size === f.off) return;
  if (f.off === 0 && Date.now() - st.mtimeMs > KEEP_MS) { f.off = st.size; return; }   // old file: skip
  const fd = fs.openSync(file, 'r');
  try {
    let pos = f.off, carry = '';
    while (pos < st.size) {
      const buf = Buffer.alloc(Math.min(CHUNK, st.size - pos));
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      pos += n;
      const text = carry + buf.toString('utf8', 0, n);
      const lines = text.split('\n');
      carry = lines.pop();                    // partial last line: next time
      for (const line of lines) {
        if (!line.includes('"usage"')) continue;
        let rec; try { rec = JSON.parse(line); } catch { continue; }
        const id = rec.message?.id;
        if (id && id === f.lastId) continue;
        if (id) f.lastId = id;
        record(rec);
      }
      await new Promise((r) => setImmediate(r));   // stay responsive during the first big scan
    }
    f.off = pos - Buffer.byteLength(carry);
  } finally { fs.closeSync(fd); }
}

export function scan() {
  if (scanning) return scanning;
  scanning = (async () => {
    const files = walk(PROJECTS);
    for (const file of files) await scanFile(file);
    const live = new Set(files);
    for (const k of Object.keys(cache.files)) if (!live.has(k)) delete cache.files[k];
    const cutoff = Date.now() - KEEP_MS;
    for (const h of Object.keys(cache.hours)) if (Date.parse(h) < cutoff) delete cache.hours[h];
    save();
    lastScan = Date.now();
  })().finally(() => { scanning = null; });
  return scanning;
}

// ---------- summaries ----------
const total = (b) => b.in + b.out + b.cw;   // tokens that count toward work; cache reads shown apart

function sum(fromMs, toMs = Infinity) {
  const out = { in: 0, out: 0, cw: 0, cr: 0, models: {}, projects: {} };
  for (const [h, b] of Object.entries(cache.hours)) {
    const t = Date.parse(h);
    if (t < fromMs || t >= toMs) continue;
    out.in += b.in; out.out += b.out; out.cw += b.cw; out.cr += b.cr;
    for (const [m, v] of Object.entries(b.models)) add4((out.models[m] ||= [0, 0, 0, 0]), v);
    for (const [p, v] of Object.entries(b.projects)) add4((out.projects[p] ||= [0, 0, 0, 0]), v);
  }
  const rank = (o) => Object.entries(o).map(([name, v]) => ({ name, in: v[0], out: v[1], cw: v[2], cr: v[3], total: v[0] + v[1] + v[2] }))
    .sort((a, b) => b.total - a.total);
  return { in: out.in, out: out.out, cw: out.cw, cr: out.cr, total: total(out), models: rank(out.models), projects: rank(out.projects) };
}

function localMidnight(d = new Date()) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); }

export async function summary() {
  if (Date.now() - lastScan > 30_000) await scan();
  const now = Date.now();
  const today0 = localMidnight();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const start = today0 - i * 86400_000;                 // (DST shifts by an hour twice a year; fine for bars)
    const s = sum(start, start + 86400_000);
    days.push({ date: new Date(start).toISOString().slice(0, 10), start, total: s.total, out: s.out, cr: s.cr });
  }
  return {
    now,
    last5h: sum(now - 5 * 3600_000),
    today: sum(today0),
    week: sum(today0 - 6 * 86400_000),
    days,
  };
}
