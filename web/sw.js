/* service worker: the app shell works offline, everything else is live.
 *
 * Pages and scripts are network-first (a new install shows at once); the
 * cache answers only when the server is unreachable. /ws is never touched.
 */
const CACHE = "phalanx-shell-10";
const SHELL = ["./", "login.html", "app.js", "chat-view.js", "commands.js", "command-form.js", "image-ui.js", "image-lines.js", "style.css", "quips.js", "manifest.webmanifest", "icon-app.svg", "icon-app-192.png", "icon-app-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches
      .keys()
      .then(ks => Promise.all(ks.filter(k => k != CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;

  if(req.method != "GET" || new URL(req.url).origin != location.origin) return;

  e.respondWith(
    fetch(req)
      .then(res => {
        if(res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true })),
  );
});
