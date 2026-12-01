// Three gates for phone requests:
//  1. Tailscale identity: `tailscale serve` sets Tailscale-User-Login on every proxied request
//     (and strips any copy a client sends). No header = not via serve = rejected.
//     config.allowedLogins limits which logins may use the app at all.
//  2. Device token: an httpOnly cookie issued the first time an allowed login opens the app.
//  3. Device approval: a new device stays `pending` until an approved device (or the desk CLI,
//     scripts/devices.mjs) approves it. The very first device is approved automatically.
// The hook and /admin endpoints are separate: loopback only, with the shared hook secret.
import crypto from 'node:crypto';
import { collection } from './store.js';

const devices = collection('devices.json');
const COOKIE = 'pc_device';
const PENDING_TTL = 60 * 60 * 1000;       // unapproved devices are dropped after an hour
const MINT_DEDUPE = 30 * 1000;            // one browser's first-load burst shares one token
const SEEN_PERSIST = 5 * 60 * 1000;       // write lastSeen to disk at most this often

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
// Short code shown on the pending device and in the approve list, to match them up.
export const pairCode = (device) => device.tokenHash.slice(0, 4).toUpperCase();

// Why a browser was treated as new: which request, and whether it sent a cookie (never its value).
function logMint(req) {
  const h = req.headers;
  const cookie = parseCookies(h.cookie)[COOKIE];
  console.log(`[auth] new device token: ${req.method} ${String(req.url).slice(0, 80)} ` +
    `mode=${h['sec-fetch-mode'] || '-'} site=${h['sec-fetch-site'] || '-'} dest=${h['sec-fetch-dest'] || '-'} ` +
    `cookie=${cookie ? 'unknown/revoked' : h.cookie ? 'other cookies only' : 'none'}`);
}

export function makeAuth(cfg, { onPending } = {}) {
  const loginOk = (login) =>
    !!login && (cfg.allowedLogins.length === 0 || cfg.allowedLogins.includes(login));

  // login|ua -> { token, at }: the first request of a fresh browser mints a token; the parallel
  // requests that race it (page, service worker install, manifest) get the same one.
  const recentMints = new Map();
  const listeners = new Set();
  const seen = new Map(); // device id -> last request (ms); persisted at most every SEEN_PERSIST

  function dropExpiredPending() {
    const cutoff = Date.now() - PENDING_TTL;
    devices.remove((d) => !d.approved && Date.parse(d.created) < cutoff);
  }

  function touch(device) {
    const now = Date.now();
    const last = device.lastSeen ? Date.parse(device.lastSeen) : 0;
    seen.set(device.id, now);
    if (now - last > SEEN_PERSIST) devices.upsert({ ...device, lastSeen: new Date(now).toISOString() }, 'id');
  }

  function lookup(req) {
    const login = req.headers['tailscale-user-login'];
    if (!loginOk(login)) return { login: null };
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const device = token ? devices.find((d) => d.tokenHash === hash(token) && d.login === login) : null;
    return { login, device: device || null };
  }

  // Returns null (login not allowed) or { login, device, pending }.
  // Mints a device token for a browser that has none (or a revoked one).
  function phone(req, res) {
    const { login, device } = lookup(req);
    if (!login) return null;
    if (device) {
      if (device.approved) touch(device);
      return { login, device, pending: !device.approved };
    }

    // Only a page load may start a new device. The manifest, icons and service-worker fetches
    // can arrive without the cookie (manifest fetches never carry credentials), and minting on
    // those made junk devices and could replace a good cookie.
    // The app itself can also ask (X-PC-Pair, which only same-origin script can set), for when
    // the page came from the service-worker cache and no navigation reached us.
    const navigate = req.headers['x-pc-pair'] === '1' || (req.headers['sec-fetch-mode']
      ? req.headers['sec-fetch-mode'] === 'navigate'
      : req.method === 'GET' && /text\/html/.test(req.headers.accept || ''));
    if (!navigate) return { login, device: null, pending: true };
    logMint(req);

    const ua = String(req.headers['user-agent'] || '').slice(0, 160);
    const key = `${login}|${ua}`;
    const now = Date.now();
    for (const [k, v] of recentMints) if (now - v.at > MINT_DEDUPE) recentMints.delete(k);
    let token = recentMints.get(key)?.token;
    // Only a still-pending token is shared; once approved it is never handed out again.
    let fresh = devices.find((d) => token && !d.approved && d.tokenHash === hash(token));
    if (!fresh) {
      dropExpiredPending();
      token = crypto.randomBytes(32).toString('base64url');
      const firstEver = !devices.all().some((d) => d.approved);
      fresh = {
        id: crypto.randomUUID(),
        tokenHash: hash(token),
        login,
        ua,
        created: new Date(now).toISOString(),
        approved: firstEver,
        ...(firstEver ? { approvedAt: new Date(now).toISOString(), approvedBy: 'first device' } : {}),
      };
      devices.upsert(fresh, 'id');
      recentMints.set(key, { token, at: now });
      if (!fresh.approved) onPending?.(fresh);
    }
    res.setHeader('Set-Cookie',
      `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`);
    return { login, device: fresh, pending: !fresh.approved };
  }

  // For WebSocket upgrades: no response to set a cookie on, so only approved devices pass.
  function phoneExisting(req) {
    const { device } = lookup(req);
    if (!device?.approved) return null;
    touch(device);
    return device;
  }

  function hook(req) {
    const addr = req.socket.remoteAddress;
    const local = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
    const secret = req.headers['x-hook-secret'];
    // Requests proxied by tailscale serve also come from loopback; refuse those here.
    return local && !req.headers['tailscale-user-login'] && typeof secret === 'string' &&
      secret.length === cfg.hookSecret.length &&
      crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(cfg.hookSecret));
  }

  // ---------- device management (Devices page + desk CLI) ----------
  const publicDevice = (d, currentId) => ({
    id: d.id, code: pairCode(d), login: d.login, ua: d.ua, created: d.created,
    lastSeen: seen.has(d.id) ? new Date(seen.get(d.id)).toISOString() : d.lastSeen || null,
    approved: !!d.approved, approvedAt: d.approvedAt || null, current: d.id === currentId,
  });

  function list(currentId) {
    dropExpiredPending();
    return devices.all().map((d) => publicDevice(d, currentId))
      .sort((a, b) => (a.approved - b.approved) || (Date.parse(b.lastSeen || b.created) - Date.parse(a.lastSeen || a.created)));
  }

  // `ref` is a device id or its 4-letter pair code.
  const findRef = (ref) => {
    const r = String(ref || '').trim();
    const hits = devices.all().filter((d) => d.id === r || pairCode(d) === r.toUpperCase());
    return hits.length === 1 ? hits[0] : null;
  };

  function approve(ref, by) {
    const d = findRef(ref);
    if (!d) return null;
    if (!d.approved) devices.upsert({ ...d, approved: true, approvedAt: new Date().toISOString(), approvedBy: by }, 'id');
    return d.id;
  }

  function revoke(ref) {
    const d = findRef(ref);
    if (!d) return null;
    devices.remove((x) => x.id === d.id);
    for (const fn of listeners) fn(d.id);
    return d.id;
  }

  // Approved devices not used for `days` (or never seen since lastSeen tracking began).
  function pruneUnused(days, keepId) {
    const cutoff = Date.now() - days * 86400_000;
    const stale = list(keepId).filter((d) => !d.current && Date.parse(d.lastSeen || d.created) < cutoff);
    for (const d of stale) revoke(d.id);
    return stale.map((d) => d.id);
  }

  return { phone, phoneExisting, hook, list, approve, revoke, pruneUnused, onRevoke: (fn) => listeners.add(fn) };
}
