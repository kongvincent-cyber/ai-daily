// Retire the December 1 startup worker and release its existing app windows.
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const base = new URL("./", self.location.href);
    const pages = await self.clients.matchAll({type:"window",includeUncontrolled:true});
    await self.registration.unregister();
    const home = new URL("index.html?restore=f26578f", base);
    await Promise.allSettled(pages.filter(client => {
      const url = new URL(client.url);
      return url.origin === base.origin && [base.pathname,home.pathname].includes(url.pathname);
    }).map(client => client.navigate(home.href)));
  })());
});
