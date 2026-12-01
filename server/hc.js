// Thin wrapper over the `hc` CLI (herdr-core). Terminals stay alive in hc; we are one more client.
import { execFile, spawn } from 'node:child_process';
import readline from 'node:readline';

// Never pass on our own hc terminal (when the server was started from one): hc would then
// tag text we type as coming from that terminal ("<hc from=...>").
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HC_/i.test(k)));

function run(args, { timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('hc', args, { timeout, windowsHide: true, maxBuffer: 8 << 20, env }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr, stdout }));
      else resolve(stdout);
    });
  });
}

export const hc = {
  async ls() {
    const out = await run(['ls']);
    return JSON.parse(out).terminals || [];
  },
  read: (t) => run(['read', t]),
  keys: (t, ...keys) => run(['keys', t, ...keys]),
  send: (t, text) => run(['send', t, text]),
  // Types into an open dialog (send refuses while one is up) and presses Enter.
  // send waits for the turn to start, which can be slow after a dialog; a timeout isn't a
  // failure (the caller checks the screen next), only an error hc reports is.
  type: (t, text) => run(['send', '--force', t, text], { timeout: 15000 }).catch((e) => {
    if (e.killed) return '';
    let out = null;
    try { out = JSON.parse(String(e.stdout || '').trim().split('\n').pop()); } catch { /* not JSON */ }
    if (out && !out.error) return e.stdout;
    throw e;
  }),
  // Starts a program in the background in a folder, with no parent (it must outlive us).
  // For Claude, a first message rides along as its initial prompt.
  runBg: async (argv, cwd, task) => {
    const a = [...argv];
    if (task && argv[0] === 'claude') a.push(task);
    return JSON.parse(await run(['run', '--bg', '--json', '--no-parent', '--cwd', cwd, '--', ...a], { timeout: 20000 }));
  },
  kill: (t) => run(['kill', t], { timeout: 10000 }),
  // Copies a local file beside the terminal (on its machine); resolves to where it landed.
  put: async (t, file) => JSON.parse(await run(['put', '--json', t, file], { timeout: 30000 })).path,

  // Live change stream; calls onEvent(obj) per JSON line, restarts if hc exits.
  follow(onEvent) {
    let stopped = false;
    let child;
    const start = () => {
      child = spawn('hc', ['events', '--json'], { windowsHide: true });
      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        try { onEvent(JSON.parse(line)); } catch { /* ignore non-JSON */ }
      });
      child.on('exit', () => { if (!stopped) setTimeout(start, 2000); });
      child.on('error', () => {});
    };
    start();
    return () => { stopped = true; child?.kill(); };
  },
};
