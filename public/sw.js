// Service worker: app-shell cache, push display, Allow/Deny straight from the notification.
// The server replaces this with the running build's version, so a release refreshes the cache.
const SHELL = 'pc-shell-dev';
const ASSETS = ['/', '/index.html', '/styles.css', '/chat.css', '/app.js', '/chat.js', '/md.js', '/approval.js', '/pl.js', '/pl-agents.js', '/diff.js', '/usage.js', '/files.js', '/diff.css', '/vendor/hljs/core.mjs', '/vendor/hljs/github-dark.css', '/term.js', '/term.css', '/vendor/xterm.mjs', '/vendor/xterm.css', '/vendor/addon-fit.mjs', '/agents.js', '/sound.js', '/refs.js', '/cmds.js', '/qr.js', '/direct.js', '/crewcore.js', '/fold.js', '/vendor/jsqr.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Shell: stale-while-revalidate, so launch is instant. API: always network.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // /v1/ is a Crewbell hub's API when the hub serves this app (same origin): never cached, like /api/.
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/') || e.request.headers.get('x-pc-pair')) return;
  e.respondWith(caches.open(SHELL).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});

self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data.json(); } catch { p = { title: 'phone-companion', body: e.data?.text() }; }

  // From a Crewbell hub (PHONE-DIRECT): {kind, id, title, body, options?, agent, tag}, or {kind: 'close', tag}.
  if (!p.type && p.kind === 'close' && p.tag) {
    e.waitUntil(self.registration.getNotifications({ tag: p.tag }).then((ns) => ns.forEach((n) => n.close())));
    return;
  }
  if (!p.type && !p.data && p.kind && p.id) { e.waitUntil(crewAlert(p)); return; }
  if (p.type === 'close') {
    e.waitUntil(self.registration.getNotifications({ tag: p.tag }).then((ns) => ns.forEach((n) => n.close())));
    return;
  }
  // A permission prompt from a machine's own peerlink (its alert names host, agent and prompt): Allow / Deny here,
  // answered straight to that machine (notificationclick), as this PC's server's alerts have.
  const d = p.data || {};
  if (!p.actions?.length && d.host && d.agent && d.prompt && d.kind === 'permission') {
    p.actions = [{ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' }];
  }
  // An alert from a machine's own peerlink: this phone's Buzz / Quiet / Off for its kind (the Notifications sheet).
  // Off still has to show something (a push must), so it shows silently and closes at once.
  if (d.host) {
    const kind = d.prompt ? 'needs' : d.kind === 'your_turn' ? 'idle' : d.kind === 'done' ? 'done' : 'inbox';
    e.waitUntil(notifyPrefs().then(async (prefs) => {
      const level = prefs[kind] || 'buzz';
      if (level === 'off') {
        await self.registration.showNotification(p.title || 'phone-companion', { tag: `off-${p.tag || ''}`, silent: true });
        (await self.registration.getNotifications({ tag: `off-${p.tag || ''}` })).forEach((n) => n.close());
        return;
      }
      if (level === 'quiet') p.quiet = true;
      return show(p);
    }));
    return;
  }
  e.waitUntil(show(p));
});

// A Crewbell hub's alert: its options as buttons (Android shows two), answered straight to the hub (notificationclick).
async function crewAlert(p) {
  const m = (await pairings()).find((x) => x.kind === 'crewbell');
  const kind = p.kind === 'permission' ? 'needs' : 'inbox';
  const level = (await notifyPrefs())[kind] || 'buzz';
  const opts = (p.options || []).slice(0, 2);
  const n = {
    title: `[${m?.label || 'Crewbell'}] ${p.title || 'Needs you'}`,
    body: p.agent ? `${p.agent}: ${p.body || ''}` : p.body || '',
    tag: p.tag || p.id, quiet: level === 'quiet', type: p.kind === 'permission' ? 'approval' : 'alert',
    actions: opts.map((o, i) => ({ action: `opt${i}`, title: String(o).slice(0, 30) })),
    data: { crewItem: p.id, crewOptions: opts, crewLink: m?.id, hash: m ? `#/pl/${encodeURIComponent(m.id)}` : '' },
  };
  if (level === 'off') {
    await self.registration.showNotification(n.title, { tag: `off-${n.tag}`, silent: true });
    (await self.registration.getNotifications({ tag: `off-${n.tag}` })).forEach((x) => x.close());
    return;
  }
  return show(n);
}
async function answerCrew(d, resolution) {
  const all = await pairings();
  const m = all.find((x) => x.id === d.crewLink) || all.find((x) => x.kind === 'crewbell');
  const say = (body) => self.registration.showNotification('phone-companion', { body, tag: 'approval-result', icon: '/icons/icon-192.png' });
  if (!m) return say('Open the app to answer: this phone isn’t paired with that hub');
  try {
    const r = await fetch(`${m.url.replace(/\/+$/, '')}/v1/client/inbox/${encodeURIComponent(d.crewItem)}/resolve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${m.token}` },
      body: JSON.stringify({ resolution }),
    });
    if (r.ok) return notifyClients(`Answered: ${resolution}`);
    return say(r.status === 409 ? 'Already answered' : r.status === 401 ? 'This phone’s pairing with the hub ended: pair again from the app' : `Not sent (${r.status}): open the app`);
  } catch { return say('Offline — answer not sent'); }
}

function show(p) {
  const opts = {
    body: p.body || '',
    tag: p.tag,
    renotify: !p.quiet,
    silent: !!p.quiet,   // "Quiet" in Notifications: shows, without sound or vibration
    data: p.data || {},
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    actions: p.actions || [],
    requireInteraction: p.type === 'approval',
    ...(p.quiet ? {} : { vibrate: p.type === 'approval' ? [40, 60, 40] : [30] }),
  };
  return self.registration.showNotification(p.title || 'phone-companion', opts);
}
// Buzz / Quiet / Off per kind, set in the app (IndexedDB "pc" › "kv" › "notify").
function notifyPrefs() {
  const def = { needs: 'buzz', inbox: 'buzz', idle: 'off', done: 'off' };
  return new Promise((resolve) => {
    const req = indexedDB.open('pc', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onerror = () => resolve(def);
    req.onsuccess = () => {
      const db = req.result;
      const get = db.transaction('kv').objectStore('kv').get('notify');
      get.onsuccess = () => { resolve({ ...def, ...(get.result || {}) }); db.close(); };
      get.onerror = () => { resolve(def); db.close(); };
    };
  });
}

// This phone's own pairings, mirrored by direct.js: IndexedDB "pc" › "kv" › "direct".
function pairings() {
  return new Promise((resolve) => {
    const req = indexedDB.open('pc', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      const get = db.transaction('kv').objectStore('kv').get('direct');
      get.onsuccess = () => { resolve(get.result || []); db.close(); };
      get.onerror = () => { resolve([]); db.close(); };
    };
  });
}
// The machine an alert came from: by host name (first label of its address), else by its name.
const hostOf = (u) => { try { const h = new URL(u).hostname.toLowerCase(); return /^[\d.]+$/.test(h) ? h : h.split('.')[0]; } catch { return ''; } };
async function answerDirect(d, decision) {
  const host = String(d.host).toLowerCase();
  const m = (await pairings()).find((x) => hostOf(x.url) === host || String(x.label || '').toLowerCase() === host);
  const say = (body) => self.registration.showNotification('phone-companion', { body, tag: 'approval-result', icon: '/icons/icon-192.png' });
  if (!m) return say('Open the app to answer: this phone isn’t paired with that machine itself');
  try {
    const r = await fetch(`${m.url.replace(/\/+$/, '')}/api/client/sessions/${encodeURIComponent(d.agent)}/prompt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${m.token}` },
      body: JSON.stringify({ prompt_id: d.prompt, decision }),
    });
    if (r.ok) return notifyClients(decision === 'allow' ? 'Allowed' : 'Denied');
    const b = await r.json().catch(() => ({}));
    return say(r.status === 409 ? 'Already answered on that machine' : r.status === 403 ? 'Answering needs the “drive” permission: pair again from the app' : `Not sent: ${b.error || r.status}. Open the app`);
  } catch { return say('Offline — answer not sent'); }
}

async function notifyClients(text) {
  const all = await self.clients.matchAll({ type: 'window' });
  all.forEach((c) => c.postMessage({ type: 'approval-result', text }));
}

self.addEventListener('notificationclick', (e) => {
  const n = e.notification;
  const { approvalId } = n.data || {};
  if (approvalId && (e.action === 'allow' || e.action === 'deny')) {
    n.close();
    e.waitUntil(fetch('/api/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: approvalId, decision: e.action }),
    }).then(async (r) => {
      if (r.ok) return notifyClients(e.action === 'allow' ? 'Allowed' : 'Denied');
      // Tell the user if their tap didn't land.
      const msg = r.status === 409 ? 'Already answered at the desk' : 'Approval failed — open the app';
      return self.registration.showNotification('phone-companion', { body: msg, tag: 'approval-result', icon: '/icons/icon-192.png' });
    }).catch(() => self.registration.showNotification('phone-companion', { body: 'Offline — approval not sent', tag: 'approval-result' })));
    return;
  }
  // Allow / Deny on a machine's own peerlink alert: answer through that machine's peerlink with this phone's pairing.
  const pd = n.data || {};
  if (!approvalId && pd.host && pd.prompt && (e.action === 'allow' || e.action === 'deny')) {
    n.close();
    e.waitUntil(answerDirect(pd, e.action));
    return;
  }
  // A Crewbell hub's option button: resolve its Inbox item straight from the notification.
  const copt = /^opt(\d)$/.exec(e.action || '');
  if (pd.crewItem && copt && pd.crewOptions?.[copt[1]] != null) {
    n.close();
    e.waitUntil(answerCrew(pd, pd.crewOptions[copt[1]]));
    return;
  }
  // A peerlink question's option button: answer it straight from the notification.
  const { plMessage, plOptions, plLink } = n.data || {};
  const opt = /^opt(\d)$/.exec(e.action || '');
  if (plMessage && opt && plOptions?.[opt[1]] != null) {
    n.close();
    e.waitUntil(fetch(`/api/pl/${plLink && plLink !== 'local' ? `@${encodeURIComponent(plLink)}/` : ''}answer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: plMessage, text: plOptions[opt[1]] }),
    }).then((r) => (r.ok ? notifyClients(`Answered: ${plOptions[opt[1]]}`)
      : self.registration.showNotification('phone-companion', { body: 'Answer failed — open the app', tag: 'approval-result', icon: '/icons/icon-192.png' })))
      .catch(() => self.registration.showNotification('phone-companion', { body: 'Offline — answer not sent', tag: 'approval-result' })));
    return;
  }
  n.close();
  // Tapping the notification opens that session's chat.
  const d = n.data || {};
  const hash = d.hash || (d.terminal ? `#/s/${d.terminal}` : '')
    // "peerlink needs your Allow" (0.9.149): only that machine's web UI answers it.
    || (d.kind === 'step_up' && d.host ? `#/su/${encodeURIComponent(d.host)}` : '')
    // From a machine's own peerlink (0.9.147): the app finds the machine by its host name.
    || (d.host ? `#/at/${encodeURIComponent(d.host)}/${encodeURIComponent(d.prompt ? d.agent || '-' : '-')}` : '');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (all) => {
    const win = all.find((c) => new URL(c.url).origin === self.location.origin);
    if (!win) return self.clients.openWindow('/' + hash);
    await win.focus();
    if (hash) win.postMessage({ type: 'navigate', hash });
  }));
});
