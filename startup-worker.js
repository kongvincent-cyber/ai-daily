// Cache the public app shell. Encrypted report persistence is handled after validation by the app.
const shellCache = "ai-daily-shell-v2";
const base = new URL("./", self.location.href);
const entry = new URL("index.html", base).href;
const allowed = new Set([
  "membership_guard.js", "workspace.js", "mobile_update.js", "automation_setup.js",
  "layer_bars_tab.js", "layer_bars_glue.js", "research_indexes.js", "massive_live_core.js",
  "massive_live.js", "workspace.css", "manifest.webmanifest", "icon-180.png"
].map(name => new URL(name, base).pathname));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shellCache);
    const page = await fetch(entry, {cache: "reload"});
    if (!page.ok) throw Error("App shell unavailable");
    const html = await page.clone().text();
    const assets = new Set();
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const url = new URL(match[1], base);
      if (url.origin === base.origin && allowed.has(url.pathname)) assets.add(url.href);
    }
    await cache.addAll([...assets]);
    await cache.put(entry, page);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== base.origin) return;
  const home = request.mode === "navigate" && [base.pathname, new URL(entry).pathname].includes(url.pathname);
  if (!home && !allowed.has(url.pathname)) return;
  const slot = home ? entry : request;
  const cache = caches.open(shellCache);
  const cached = cache.then(c => c.match(slot));
  const update = fetch(request, {cache: "no-cache"}).then(async response => {
    if (!response.ok) throw Error("Shell refresh failed");
    await (await cache).put(slot, response.clone());
    return response;
  });
  event.waitUntil(update.then(() => {}, () => {}));
  if (home) {
    const fallback = cached.then(response => response || update);
    const delay = new Promise(resolve => setTimeout(resolve, 1200)).then(() => fallback);
    event.respondWith(Promise.race([update.catch(() => fallback), delay]));
  } else {
    event.respondWith(cached.then(response => response || update));
  }
});
