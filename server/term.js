// Web terminal bridge: one `hc attach` inside a ConPTY per phone connection, over a WebSocket.
//
// Interactive attach resizes the hc terminal to the phone's size while attached; hc restores the
// desk size on detach. `mode=observe` watches only (no typing, no resize).
// Scrollback comes from hc itself (`--history`), never from a phone-side buffer, so a reconnect
// always shows the true history.
//
// Wire format: server -> phone: binary frames = terminal output; text frames = JSON control.
//              phone -> server: text JSON {t:'in', d} | {t:'resize', cols, rows}.
import { execFileSync } from 'node:child_process';
import { WebSocketServer, WebSocket } from 'ws';
import pty from '@lydell/node-pty';
// Without the HC_* variables of whatever terminal started the server: hc reads them as "the
// terminal you are in" and refuses to attach that terminal to itself.
const HC_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HC_/i.test(k)));

const HISTORY = 3000;

function findHc() {
  try { return execFileSync('where', ['hc.exe'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim(); }
  catch { return 'hc'; }
}
const HC = findHc();

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Number(n) || lo));

export function attachTerminals(server, { auth, sessions, links }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  // A revoked device loses its open terminals at once.
  auth.onRevoke((id) => { for (const ws of wss.clients) if (ws.deviceId === id) ws.close(4003, 'revoked'); });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    const m = url.pathname.match(/^\/api\/term\/([A-Za-z0-9_-]{1,40})$/);
    const reject = (code) => { socket.write(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    // /api/plterm/<machine>/(sessions|terminals)/<id>: a terminal on another machine, through its peerlink.
    const r = url.pathname.match(/^\/api\/plterm\/([\w-]{1,40})\/(sessions|terminals)\/([\w:.@-]{1,80})$/);
    if (r) {
      const device = auth.phoneExisting(req);
      if (!device) return reject('403 Forbidden');
      const target = links?.get(r[1])?.wsTarget(`${r[2]}/${r[3]}/term`);
      if (!target) return reject('404 Not Found');
      return wss.handleUpgrade(req, socket, head, (ws) => { ws.deviceId = device.id; relay(ws, target, url.searchParams); });
    }
    if (!m) return reject('404 Not Found');
    const device = auth.phoneExisting(req);
    if (!device) return reject('403 Forbidden');
    if (!sessions.isLive(m[1])) return reject('404 Not Found');
    wss.handleUpgrade(req, socket, head, (ws) => { ws.deviceId = device.id; bridge(ws, m[1], url.searchParams); });
  });

  // Frames both ways, as they are; a refusal from the daemon (setting off, gone, no scope) becomes an error frame.
  function relay(ws, target, params) {
    const q = new URLSearchParams({ mode: params.get('mode') === 'observe' ? 'observe' : 'drive', cols: String(clamp(params.get('cols'), 20, 400)), rows: String(clamp(params.get('rows'), 5, 200)) });
    const up = new WebSocket(`${target.url}?${q}`, { headers: target.headers, maxPayload: 1 << 22 });
    const early = [];
    up.on('open', () => { for (const d of early.splice(0)) up.send(d); });
    up.on('message', (d, isBinary) => { if (ws.readyState === ws.OPEN) ws.send(d, { binary: isBinary }); });
    up.on('unexpected-response', (_req, res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let msg = `that machine refused (${res.statusCode})`;
        try { const j = JSON.parse(b); msg = j.setting ? `Live terminals are off on that machine: turn on "Live terminals for apps" in its peerlink Settings` : j.error || msg; } catch {}
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'error', message: msg, fatal: true }));
        ws.close();
      });
    });
    up.on('error', (e) => { if (ws.readyState === ws.OPEN) { ws.send(JSON.stringify({ t: 'error', message: `can’t reach that machine: ${e.message}` })); ws.close(); } });
    up.on('close', () => { if (ws.readyState === ws.OPEN) ws.close(); });
    ws.on('message', (d, isBinary) => { if (isBinary) return; if (up.readyState === up.OPEN) up.send(d.toString()); else early.push(d.toString()); });
    ws.on('close', () => { try { up.close(); } catch {} });
  }

  function bridge(ws, address, params) {
    const cols = clamp(params.get('cols'), 20, 400);
    const rows = clamp(params.get('rows'), 5, 200);
    const observe = params.get('mode') === 'observe';
    const args = ['attach', '--history', String(HISTORY), ...(observe ? ['--observe'] : []), address];

    let p;
    try {
      p = pty.spawn(HC, args, { name: 'xterm-256color', cols, rows, cwd: process.env.USERPROFILE, env: HC_ENV });
    } catch (e) {
      ws.send(JSON.stringify({ t: 'error', message: String(e.message) }));
      return ws.close();
    }

    // Batch output per tick: fewer, larger frames are much smoother on the phone.
    let buf = [];
    let flushScheduled = false;
    p.onData((d) => {
      buf.push(d);
      if (!flushScheduled) {
        flushScheduled = true;
        setImmediate(() => {
          flushScheduled = false;
          if (ws.readyState === ws.OPEN && buf.length) ws.send(Buffer.from(buf.join(''), 'utf8'));
          buf = [];
        });
      }
    });
    p.onExit(({ exitCode }) => {
      if (ws.readyState === ws.OPEN) { ws.send(JSON.stringify({ t: 'exit', code: exitCode })); ws.close(); }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg; try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.t === 'in' && typeof msg.d === 'string' && !observe) p.write(msg.d);
      else if (msg.t === 'resize') { try { p.resize(clamp(msg.cols, 20, 400), clamp(msg.rows, 5, 200)); } catch {} }
    });

    // Detach as soon as the phone goes away, so the desk gets its size back.
    const end = () => { try { p.kill(); } catch {} };
    ws.on('close', end);
    ws.on('error', end);

    // Keepalive so tailscale serve / mobile networks don't silently drop an idle socket.
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const ka = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false; ws.ping();
    }, 20_000);
    ws.on('close', () => clearInterval(ka));

    ws.send(JSON.stringify({ t: 'ready', address, cols, rows, observe }));
  }
}
