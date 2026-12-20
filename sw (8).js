/* MHS Tracker service worker: shows notifications (required on Android) and checks reminders in the background when Chrome allows it. */
/* ---- Offline support ----
   Bump CACHE_VERSION whenever you upload a new MHS-Tracker.html, so phones drop the old copy. */
const CACHE_VERSION = 'mhs-v10';
const CDN_HOSTS = ['cdnjs.cloudflare.com'];   // SheetJS (Excel import) and pdf.js (Exam App PDF upload) are kept too, so they also work offline after one online use
const PRECACHE = ['./', 'manifest.webmanifest', 'icon-192-2.png'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE_VERSION);
    await Promise.allSettled(PRECACHE.map(u => c.add(new Request(u, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE_VERSION) await caches.delete(k);
  await self.clients.claim();
})()));

async function store(req, res) {
  if (res && (res.ok || res.type === 'opaque')) { try { await (await caches.open(CACHE_VERSION)).put(req, res.clone()); } catch (_) {} }
  return res;
}
// Page: use the network when it answers quickly (so updates arrive), otherwise the saved copy at once
async function pageFirst(req) {
  const cached = () => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./', { ignoreSearch: true }));
  try {
    const res = await Promise.race([
      fetch(req).then(r => store(req, r)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))
    ]);
    return res;
  } catch (_) {
    const c = await cached();
    if (c) return c;
    return fetch(req);   // nothing saved yet: let the browser show its normal error
  }
}
// Everything else: saved copy first, refreshed quietly in the background
async function cacheFirst(req) {
  const c = await caches.match(req);
  const net = fetch(req).then(r => store(req, r)).catch(() => null);
  return c || (await net) || Response.error();
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (url.pathname.endsWith('/sw.js')) return;
    e.respondWith(req.mode === 'navigate' ? pageFirst(req) : cacheFirst(req));
  } else if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith(cacheFirst(req));
  }
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});

/* Real push from the Cloudflare server. The push has no text; the reminder text is read from this phone's own copy. */
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let n = 0;
    try { if (e.data) { const d = e.data.json(); await self.registration.showNotification(d.title || 'MHS Tracker', { body: d.body || '', tag: d.tag, icon: 'icon-192-2.png', badge: 'icon-192-2.png' }); n++; } } catch (_) {}
    if (!n) { try { n = await checkDue(); } catch (_) {} }
    if (!n) await self.registration.showNotification('MHS Tracker', { body: 'Open the app to see your reminders.', tag: 'mhs-generic', icon: 'icon-192-2.png', badge: 'icon-192-2.png' });
  })());
});

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('mhs-sw', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const get = (db, k) => new Promise(res => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); });
const put = (db, k, v) => new Promise(res => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); });

async function checkDue() {
  const db = await idb();
  const items = (await get(db, 'schedule')) || [];
  const shown = (await get(db, 'shown')) || [];
  const now = Date.now();
  let count = 0;
  for (const it of items) {
    if (it.at <= now && it.at > now - 36 * 3600 * 1000 && !shown.includes(it.key)) {
      await self.registration.showNotification(it.title, { body: it.body, tag: it.tag, icon: 'icon-192-2.png', badge: 'icon-192-2.png' });
      shown.push(it.key);
      count++;
    }
  }
  await put(db, 'shown', shown.slice(-200));
  return count;
}
self.addEventListener('periodicsync', e => { if (e.tag === 'mhs-reminders') e.waitUntil(checkDue()); });
