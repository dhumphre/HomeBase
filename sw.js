// Home Base service worker: keeps the app files so Home Base opens with no signal. The data has its own offline cache in
// Firestore (persistentLocalCache in app.js), so Firebase traffic is never touched here. Every path is relative to this file,
// because the live site is served under /HomeBase/.
const CACHE = 'hb-shell-v2'; // bump when SHELL changes; activate drops every other hb- cache (v2: drops v1's no-cors copies of the CDN scripts)
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'favicon.svg', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
// Versioned CDN scripts (marked, DOMPurify) and Google Fonts: answered from the cache at once and refreshed behind it.
const CDN = /^https:\/\/(cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); // past the HTTP cache, so the copy is the deployed one
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hb-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || (r.cache === 'only-if-cached' && r.mode !== 'same-origin')) return;
  if (r.url.startsWith(self.registration.scope)) e.respondWith(networkFirst(e));
  else if (CDN.test(r.url)) e.respondWith(staleWhileRevalidate(e));
  // Anything else (Firestore, sign-in, the Firebase SDK on gstatic) goes to the network as if this file did not exist.
});

// The app's own files: the network first, revalidated past the browser's HTTP cache so a deploy shows on the next load; the
// cached copy when there is no signal. A page is kept without its query string, and with no copy of that address
// the app page answers, since routes live in the hash.
async function networkFirst(e) {
  const r = e.request, nav = r.mode === 'navigate';
  try {
    const res = await fetch(nav ? r.url : r, { cache: 'no-cache' }); // a navigate Request cannot take options, so its URL goes instead
    if (nav && res.redirected) return Response.redirect(res.url, 302); // a navigation may not be answered with a redirect already followed
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(nav ? r.url.split('?')[0] : r, copy))); }
    return res;
  } catch {
    const c = await caches.open(CACHE);
    return (await c.match(r, { ignoreSearch: nav })) || (nav && await c.match('index.html')) || Response.error();
  }
}

// CDN files: the cached copy now, a fresh one stored for next time. The font CSS comes back opaque (no-cors), so an opaque answer is
// kept too, as there is no status to read. The scripts are fetched with CORS (crossorigin, for their integrity check), and a page
// refuses an opaque answer to a CORS request, so an opaque copy is never handed to one.
async function staleWhileRevalidate(e) {
  const r = e.request, cache = await caches.open(CACHE), cached = await cache.match(r), hit = cached && !(r.mode === 'cors' && cached.type === 'opaque') ? cached : undefined;
  const net = fetch(r).then(res => { if (res.ok || res.type === 'opaque') e.waitUntil(cache.put(r, res.clone())); return res; });
  if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
  return net.catch(() => Response.error());
}
