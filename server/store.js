// Config, secrets and state live outside the repo: %APPDATA%\phone-companion\
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as webpush from 'web-push';

const base = process.env.APPDATA || path.join(process.env.HOME || '.', '.config');
export const STATE_DIR = process.env.PHONE_COMPANION_DIR || path.join(base, 'phone-companion');
fs.mkdirSync(STATE_DIR, { recursive: true });

function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(STATE_DIR, name), 'utf8')); }
  catch { return fallback; }
}

function writeJson(name, value) {
  const file = path.join(STATE_DIR, name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

// config.json: created on first run, edited by hand.
export function loadConfig() {
  const cfg = readJson('config.json', null) || {};
  let changed = false;
  const def = (key, value) => { if (cfg[key] === undefined) { cfg[key] = value; changed = true; } };
  def('port', 8787);
  // Tailscale logins allowed to pair a phone. Empty = any login on the tailnet
  // (serve is tailnet-only, never Funnel); fill it in to lock it down.
  def('allowedLogins', []);
  def('hookSecret', crypto.randomBytes(24).toString('base64url'));
  if (!cfg.vapid) {
    const keys = webpush.generateVAPIDKeys();
    cfg.vapid = { ...keys, subject: 'mailto:phone-companion@localhost' };
    changed = true;
  }
  if (changed) writeJson('config.json', cfg);
  return cfg;
}

// A small JSON-backed settings object (notification levels): defaults filled in, saved on set.
export function settings(name, defaults) {
  let v = { ...defaults, ...readJson(name, {}) };
  return {
    get: () => v,
    set(patch) { v = { ...v, ...patch }; writeJson(name, v); return v; },
  };
}

// Small JSON-backed collections (devices, push subscriptions).
export function collection(name) {
  let items = readJson(name, []);
  return {
    all: () => items,
    find: (pred) => items.find(pred),
    upsert(item, key) {
      items = items.filter((x) => x[key] !== item[key]).concat(item);
      writeJson(name, items);
    },
    remove(pred) {
      const before = items.length;
      items = items.filter((x) => !pred(x));
      if (items.length !== before) writeJson(name, items);
    },
  };
}
