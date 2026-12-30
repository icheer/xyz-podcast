const CACHE_PREFIX = "xyz-podcast-shell-";
const CACHE_NAME = CACHE_PREFIX + "v38";
const SHELL_ASSETS = [
  "/",
  "/vendor/vue-3.5.45.min.js",
  "/vendor/vue-router-4.6.5.min.js",
  "/vendor/lucide-1.74.0-a7a6294f23d2.js",
  "/css/app.css",
  "/js/app.js",
  "/js/api.js",
  "/js/storage.js",
  "/js/utils.js",
  "/js/xyzParser.js",
  "/js/freshness.js",
  "/js/overlayHistory.js",
  "/js/components/AppIcon.js",
  "/js/components/AboutDialog.js",
  "/js/components/EpisodeView.js",
  "/js/components/LibraryDrawer.js",
  "/js/components/PlayerBar.js",
  "/js/components/PlaylistDrawer.js",
  "/js/components/PodcastView.js",
  "/js/components/RankBoard.js",
  "/site.webmanifest",
  "/icon.svg",
  "/icon.png",
  "/icon-192.png",
  "/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Only handle same-origin static assets; never cache /api/*, /__scheduled, or external origins
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/__scheduled"
  ) {
    return;
  }

  event.respondWith(serveAsset(event, url));
});

async function serveAsset(event, url) {
  const req = event.request;

  // Only versioned vendor scripts are immutable. Lazy libraries enter on first use.
  const vendor = url.pathname.startsWith("/vendor/") && url.pathname.endsWith(".js");
  if (vendor) {
    const cached = await caches.match(req, { cacheName: CACHE_NAME }).catch(() => null);
    if (cached) return cached;
  }

  let response;
  try {
    response = await fetch(req);
  } catch (error) {
    if (vendor) throw error;
    const shell = await caches.open(CACHE_NAME);
    const cached = await shell.match(req) || (req.mode === "navigate"
      ? await shell.match("/")
      : await shell.match(url.pathname, { ignoreSearch: true }));
    if (cached) return cached;
    throw error;
  }

  if (response.status === 200 && response.type === "basic" &&
      (!vendor || /javascript/i.test(response.headers.get("content-type")))) {
    const copy = response.clone();
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(req, copy)).catch(() => {}));
  }
  return response;
}
