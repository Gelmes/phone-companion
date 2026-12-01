// Self-hosted Web Push (VAPID). Subscriptions are stored per device.
import * as webpush from 'web-push';
import { collection } from './store.js';

const subs = collection('subscriptions.json');

export function makePush(cfg) {
  webpush.setVapidDetails(cfg.vapid.subject, cfg.vapid.publicKey, cfg.vapid.privateKey);

  return {
    publicKey: cfg.vapid.publicKey,

    subscribe(deviceId, subscription) {
      subs.upsert({ deviceId, endpoint: subscription.endpoint, subscription }, 'endpoint');
    },

    // payload: { title, body, tag, data, actions, urgency }
    async send(payload, { urgency = 'high', ttl = 600 } = {}) {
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
