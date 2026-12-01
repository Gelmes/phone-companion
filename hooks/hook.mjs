#!/usr/bin/env node
// Claude Code hook -> phone-companion bridge.
// Reads the hook JSON from stdin, tags it with the hc terminal it runs in, POSTs it to the
// local server and exits 0 with no output. It never blocks or decides anything: if the server
// is down or slow (2 s), Claude carries on exactly as if this hook didn't exist.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.PHONE_COMPANION_DIR || path.join(process.env.APPDATA || '', 'phone-companion');

async function main() {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { return; }
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  let ev;
  try { ev = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; }
  ev.hc_terminal = process.env.HC_TERMINAL_ID || null;
  await fetch(`http://127.0.0.1:${cfg.port || 8787}/hook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hook-Secret': cfg.hookSecret },
    body: JSON.stringify(ev),
    signal: AbortSignal.timeout(2000),
  });
}

main().catch(() => {}).finally(() => process.exit(0));
