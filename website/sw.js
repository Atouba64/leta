/**
 * Leta service worker — /sw.js (registered by /assets/js/site.js on https or localhost).
 *
 *   /assets/**            cache-first (served from cache, refreshed in the background)
 *   HTML navigations      network-first, falls back to the cached page, then /offline.html
 *   everything else       not intercepted
 *
 * Never cached: cross-origin requests (Google Fonts, Firebase, googleapis, Stripe, chat widgets),
 * non-GET requests, /api/*, /.netlify/*, Firebase reserved /__/*, and the staff / ops consoles.
 *
 * VERSION is stamped by scripts/site/build.mjs on deploy builds: a hash of /assets/** plus the other
 * precached files (e.g. /offline.html), so any change to them installs a new worker. Old caches are
 * deleted on activate.
 */
const VERSION = "leta-2026-12-04-1";
const ASSET_CACHE = VERSION + "-assets";
const PAGE_CACHE = VERSION + "-pages";
const OFFLINE_URL = "/offline.html";
const MAX_PAGES = 40;

const PRECACHE = [
  OFFLINE_URL,
  "/assets/css/leta.css",
  "/assets/js/site.js",
  "/assets/img/icons.svg",
  "/assets/img/icon-192.png",
  "/favicon.svg",
  "/logo-icon.svg",
];

const NEVER_CACHE_PATHS = [/^\/api(\/|$)/, /^\/\.netlify\//, /^\/__\//, /^\/staff(\/|$)/, /^\/ops-tracker/];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(ASSET_CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith("leta-") && !key.startsWith(VERSION)).map((key) => caches.delete(key)));
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch (e) {
          /* unsupported */
        }
      }
      await self.clients.claim();
    })()
  );
});

function isHtmlRequest(request) {
  return request.mode === "navigate" || (request.headers.get("accept") || "").includes("text/html");
}

async function trimCache(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i += 1) await cache.delete(keys[i]);
}

async function networkFirstPage(event, url) {
  const { request } = event;
  try {
    const preloaded = await event.preloadResponse;
    const response = preloaded || (await fetch(request));
    if (response && response.ok && response.type === "basic") {
      const copy = response.clone();
      event.waitUntil(
        caches
          .open(PAGE_CACHE)
          .then((cache) => cache.put(request, copy))
          .then(() => trimCache(PAGE_CACHE, MAX_PAGES))
      );
    }
    return response;
  } catch (error) {
    const cached =
      (await caches.match(request)) || (await caches.match(url.pathname, { ignoreSearch: true })) || (await caches.match(OFFLINE_URL));
    return cached || new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}

async function cacheFirstAsset(event) {
  const { request } = event;
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === "basic") cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  const fresh = await refresh;
  return fresh || new Response("", { status: 504 });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // fonts, Firebase, googleapis, Stripe, chat: straight to network
  if (NEVER_CACHE_PATHS.some((pattern) => pattern.test(url.pathname))) return;

  if (isHtmlRequest(request)) {
    event.respondWith(networkFirstPage(event, url));
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirstAsset(event));
  }
});
