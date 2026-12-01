// Keeps the phone-companion server alive, with no console window.
//
//   node scripts/supervise.mjs start     start in the background (no-op if already running)
//   node scripts/supervise.mjs stop      stop the supervisor and the server
//   node scripts/supervise.mjs restart   stop, then start (use after pulling new code)
//   node scripts/supervise.mjs status    show pid, uptime and recent restarts
//   node scripts/supervise.mjs run       run in the foreground (what `start` launches)
//
// Restarts the server when it exits, with backoff (1 s doubling to 60 s; reset after 5 min up).
// Also restarts it when /healthz stops answering (hung event loop).
// Crash loop (5 exits within 5 min): pauses 10 min and sends one push alert, instead of spinning.
// Output goes to %APPDATA%\phone-companion\server.log (rotated at 5 MB, one old copy kept).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STATE_DIR } from '../server/store.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PID_FILE = path.join(STATE_DIR, 'supervisor.json');
const LOG = path.join(STATE_DIR, 'server.log');
const LOG_MAX = 5 * 1024 * 1024;
const cfg = () => JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'config.json'), 'utf8'));
const PORT = (() => { try { return cfg().port || 8787; } catch { return 8787; } })();

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readPid = () => { try { return JSON.parse(fs.readFileSync(PID_FILE, 'utf8')); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function health(timeout = 3000) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(timeout) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

function log(line) {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > LOG_MAX) fs.renameSync(LOG, LOG + '.1');
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] [supervisor] ${line}\n`);
  } catch {}
}

// ---------- commands ----------
async function start() {
  const cur = readPid();
  if (cur && alive(cur.pid)) return console.log(`Already running (supervisor pid ${cur.pid}).`);
  const h = await health();
  if (h) {
    console.error(`Something else already serves port ${PORT} (server pid ${h.pid}); stop it first ` +
      `(e.g. the old hc terminal: hc kill phone-companion-server).`);
    process.exit(1);
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run'], {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 20; i++) { await sleep(500); if (await health()) return console.log(`Started (supervisor pid ${child.pid}).`); }
  console.error(`Supervisor started (pid ${child.pid}) but the server is not answering yet; see ${LOG}`);
}

function stop() {
  const cur = readPid();
  if (!cur || !alive(cur.pid)) { try { fs.unlinkSync(PID_FILE); } catch {} return console.log('Not running.'); }
  // /T takes the server child with it.
  try { execFileSync('taskkill', ['/PID', String(cur.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  try { fs.unlinkSync(PID_FILE); } catch {}
  console.log(`Stopped (supervisor pid ${cur.pid}).`);
}

async function status() {
  const cur = readPid();
  const h = await health();
  if (!cur || !alive(cur.pid)) console.log('Supervisor: not running.');
  else console.log(`Supervisor: pid ${cur.pid}, since ${cur.started}, server restarts: ${cur.restarts ?? 0}` +
    (cur.paused ? `, PAUSED until ${cur.paused} (crash loop)` : ''));
  console.log(h ? `Server: up, v${h.version} ${h.commit}, pid ${h.pid}, uptime ${h.uptime}s` : "Server: not answering");
  console.log(`Log: ${LOG}`);
}

// ---------- the supervisor itself ----------
async function run() {
  const cur = readPid();
  if (cur && cur.pid !== process.pid && alive(cur.pid)) { log(`another supervisor (pid ${cur.pid}) is running; exiting`); return; }
  const state = { pid: process.pid, started: new Date().toISOString(), restarts: 0, paused: null };
  const save = () => fs.writeFileSync(PID_FILE, JSON.stringify(state, null, 2));
  save();
  log(`supervisor up (pid ${process.pid})`);

  let backoff = 1000;
  const exits = [];
  let alerted = false;
  for (;;) {
    const out = fs.openSync(LOG, 'a');
    const startedAt = Date.now();
    const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: ['ignore', out, out], windowsHide: true, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HC_/i.test(k))) });
    fs.closeSync(out);
    log(`server started (pid ${child.pid})`);

    // Hung-server watchdog: 3 failed health checks in a row (after a 20 s grace) -> kill it.
    let misses = 0;
    const watchdog = setInterval(async () => {
      if (Date.now() - startedAt < 20_000) return;
      if (await health(5000)) { misses = 0; return; }
      if (++misses >= 3) { log('server not answering /healthz; killing it'); child.kill(); }
    }, 15_000);

    const code = await new Promise((r) => child.on('exit', (c, sig) => r(sig || c)));
    clearInterval(watchdog);
    const upMs = Date.now() - startedAt;
    log(`server exited (${code}) after ${Math.round(upMs / 1000)}s`);
    state.restarts++;

    const now = Date.now();
    exits.push(now);
    while (exits.length && now - exits[0] > 5 * 60_000) exits.shift();
    if (upMs > 5 * 60_000) { backoff = 1000; alerted = false; }

    if (exits.length >= 5) {
      const pauseMs = 10 * 60_000;
      state.paused = new Date(now + pauseMs).toISOString(); save();
      log(`crash loop (${exits.length} exits in 5 min); pausing 10 min`);
      if (!alerted) { alerted = true; await alert(`Server crashed ${exits.length} times in 5 min. Paused 10 min; see server.log at the desk.`); }
      await sleep(pauseMs);
      exits.length = 0; state.paused = null;
    } else {
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60_000);
    }
    save();
  }
}

// Push straight from the supervisor: the server is the thing that's down.
async function alert(body) {
  try {
    const { makePush } = await import('../server/push.js');
    await makePush(cfg()).send({ type: 'alert', title: 'phone-companion is down', body, tag: 'supervisor' });
  } catch (e) { log(`alert push failed: ${e.message}`); }
}

const cmd = process.argv[2] || 'status';
const fn = { start, stop, status, run, restart: async () => { stop(); await sleep(1000); await start(); } }[cmd];
if (!fn) { console.error('usage: supervise.mjs start|stop|restart|status|run'); process.exit(2); }
await fn();
