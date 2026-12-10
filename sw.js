// Service worker: keeps a copy of the app on the device so it opens with no network.
// Files are served from the saved copy straight away and refreshed in the background,
// so a new version (copied to the web host) is picked up the next time the app opens.
// Change CACHE when files are added or removed, so old copies are cleaned up.
// Files are always checked with the web host (cache "no-cache" / "reload"), not taken from
// the browser's own short-term store: GitHub Pages lets browsers keep files for 10 minutes,
// which after an update gave a mix of new and old files (new screen, old styles).
// The email service is on another site, so its requests aren't touched here (see fetch).
const CACHE = "pallet-scanner-lite-v4";
const FILES = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "gs1.js",
  "defaults.js",
  "config.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const saved = await cache.match(request, { ignoreSearch: true });
      const fresh = fetch(request, { cache: "no-cache" })
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => saved);
      if (saved) {
        event.waitUntil(fresh.catch(() => {}));
        return saved;
      }
      return fresh;
    }),
  );
});
