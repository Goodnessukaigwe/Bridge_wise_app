/**
 * OnRecord share target (Android). WhatsApp sends text, photos and voice notes
 * as a POST. The phone keeps them in a short-lived cache on the device and
 * opens the assistant; nothing goes to a server here.
 */
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/share-target") return;

  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const cache = await caches.open("onrecord-share");
        for (const key of await cache.keys()) await cache.delete(key);

        const text = ["title", "text", "url"]
          .map((k) => form.get(k))
          .filter((v) => typeof v === "string" && v.trim())
          .join("\n");
        const files = form.getAll("media").filter((f) => typeof f !== "string").slice(0, 4);

        const token = String(Date.now());
        await cache.put(
          "/__share/meta",
          new Response(JSON.stringify({ token, text, count: files.length })),
        );
        for (let i = 0; i < files.length; i++) {
          await cache.put(
            `/__share/file/${i}`,
            new Response(files[i], {
              headers: {
                "Content-Type": files[i].type || "application/octet-stream",
                "X-File-Name": encodeURIComponent(files[i].name || `shared-${i}`),
              },
            }),
          );
        }
        return Response.redirect(`/?share=${token}`, 303);
      } catch {
        return Response.redirect("/", 303);
      }
    })(),
  );
});

/**
 * Push notifications. The payload is only a title, a short line and a page to
 * open: never a buyer's phone number or note, because it can show on a locked
 * screen.
 */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 80) : "OnRecord";
  const body = typeof data.body === "string" ? data.body.slice(0, 140) : "";
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/?open=orders";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: "onrecord-order",
      renotify: true,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/?open=orders";
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of all) {
        if ("focus" in c) {
          await c.focus();
          if ("navigate" in c) {
            try {
              await c.navigate(url);
            } catch {
              /* the page is already open: it will still be focused */
            }
          }
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
