const CACHE_PREFIX = "xyz-podcast-shell-";
const ICON_MODULE = "/vendor/lucide-1.74.0-55179bc34935.js";
// Keep the active shell intact while installing a different icon subset.
const CACHE_NAME = CACHE_PREFIX + "v42-" + ICON_MODULE.split("/").pop();
const SHELL_ASSETS = [
  "/",
  "/vendor/vue-3.5.45.min.js",
  "/vendor/vue-router-4.6.5.min.js",
  ICON_MODULE,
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

function isScript(response) {
  return /^(text|application)\/javascript\b/i.test(response?.headers.get("content-type"));
}

async function installShell() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(SHELL_ASSETS);
  // During rollout a missing script can resolve to the SPA fallback with HTTP 200.
  // Do not replace the working shell until all scripts are actually JavaScript.
  await Promise.all(SHELL_ASSETS.filter(path => path.endsWith(".js")).map(async path => {
    if (!isScript(await cache.match(path))) throw new Error(`Invalid script: ${path}`);
  }));
  await self.skipWaiting();
}

self.addEventListener("install", event => event.waitUntil(installShell()));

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
  const script = url.pathname.endsWith(".js");
  const vendor = script && url.pathname.startsWith("/vendor/");
  if (vendor) {
    const cached = await caches.match(req, { cacheName: CACHE_NAME }).catch(() => null);
    if (isScript(cached)) return cached;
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
      (!script || isScript(response))) {
    const copy = response.clone();
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(req, copy)).catch(() => {}));
  }
  return response;
}
