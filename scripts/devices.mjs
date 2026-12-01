// Desk-side device management for the running server (loopback + hook secret).
//   node scripts/devices.mjs                  list devices
//   node scripts/devices.mjs approve <code>   approve a pending device (4-letter code or id)
//   node scripts/devices.mjs revoke <code>    revoke a device (its cookie stops working)
//   node scripts/devices.mjs prune [days]     revoke devices unused for N days (default 7)
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../server/store.js';

const cfg = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'config.json'), 'utf8'));
const base = `http://127.0.0.1:${cfg.port || 8787}/admin/devices`;
const headers = { 'X-Hook-Secret': cfg.hookSecret };
const [cmd = 'list', arg] = process.argv.slice(2);

async function call(method, url) {
  const r = await fetch(url, { method, headers });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { console.error(body.error || `HTTP ${r.status}`); process.exit(1); }
  return body;
}

const when = (iso) => (iso ? iso.replace('T', ' ').slice(0, 16) : 'never');

if (cmd === 'list') {
  const list = await call('GET', base);
  if (!list.length) console.log('No devices.');
  for (const d of list) {
    console.log(`${d.approved ? '  ok   ' : 'PENDING'}  ${d.code}  ${d.label.padEnd(18)} paired ${when(d.created)}  last seen ${when(d.lastSeen)}  ${d.login}`);
  }
} else if (cmd === 'approve' || cmd === 'revoke') {
  if (!arg) { console.error(`usage: devices.mjs ${cmd} <code|id>`); process.exit(2); }
  const r = await call('POST', `${base}/${encodeURIComponent(arg)}/${cmd}`);
  console.log(`${cmd === 'approve' ? 'Approved' : 'Revoked'} ${r.id}`);
} else if (cmd === 'prune') {
  const r = await call('POST', `${base}/prune?days=${Number(arg ?? 7)}`);
  console.log(`Revoked ${r.removed.length} unused device(s).`);
} else {
  console.error('usage: devices.mjs [list | approve <code> | revoke <code> | prune [days]]');
  process.exit(2);
}
