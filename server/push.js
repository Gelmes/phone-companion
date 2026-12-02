// Self-hosted Web Push (VAPID). Subscriptions are stored per device.
import * as webpush from 'web-push';
import { collection, settings } from './store.js';

const subs = collection('subscriptions.json');

// What each kind of alert does on the phone: 'buzz' (sound and vibration), 'quiet' (shows, no buzz) or 'off'.
// needs: an agent waits on a permission, question or plan. inbox: peerlink Inbox items (questions, tasks,
// approvals). idle: an agent finished and has sat idle waiting for you. done: every finished turn.
export const NOTIFY_KINDS = ['needs', 'inbox', 'idle', 'done'];
const LEVELS = ['buzz', 'quiet', 'off'];
const prefs = settings('notify.json', { needs: 'buzz', inbox: 'buzz', idle: 'off', done: 'off' });

export function makePush(cfg) {
  webpush.setVapidDetails(cfg.vapid.subject, cfg.vapid.publicKey, cfg.vapid.privateKey);

  return {
    publicKey: cfg.vapid.publicKey,

    subscribe(deviceId, subscription) {
      subs.upsert({ deviceId, endpoint: subscription.endpoint, subscription }, 'endpoint');
    },

    prefs: () => prefs.get(),
    setPrefs(p) {
      const ok = Object.fromEntries(Object.entries(p || {}).filter(([k, v]) => NOTIFY_KINDS.includes(k) && LEVELS.includes(v)));
      return prefs.set(ok);
    },

    // payload: { title, body, tag, data, actions, urgency }; kind: one of NOTIFY_KINDS (none: always buzz).
    async send(payload, { urgency = 'high', ttl = 600, kind = null } = {}) {
      const level = kind ? prefs.get()[kind] : 'buzz';
      if (level === 'off') return { sent: 0, failed: 0, off: true };
      if (level === 'quiet') { payload = { ...payload, quiet: true }; urgency = 'normal'; }
      const body = JSON.stringify(payload);
      const results = await Promise.allSettled(subs.all().map((s) =>
        webpush.sendNotification(s.subscription, body, { urgency, TTL: ttl })
          .catch((err) => {
            // 404/410: the browser dropped this subscription.
            if (err.statusCode === 404 || err.statusCode === 410) {
              subs.remove((x) => x.endpoint === s.endpoint);
            }
            throw err;
          })));
      const failed = results.filter((r) => r.status === 'rejected');
      for (const f of failed) console.warn('[push] failed:', f.reason?.statusCode ?? '', f.reason?.body ?? f.reason?.message);
      return { sent: results.length - failed.length, failed: failed.length };
    },

    // Revoked device: stop pushing to it.
    removeDevice(deviceId) { subs.remove((x) => x.deviceId === deviceId); },

    count: () => subs.all().length,
  };
}
