// FirstRole service worker. It only shows notifications: no caching, no
// background sync. Clicking a notification opens FirstRole itself, never an
// outside link.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const url = typeof data.url === "string" && /^\/(#[a-z]+)?$/.test(data.url) ? data.url : "/";
  event.waitUntil(
    self.registration.showNotification(String(data.title || "FirstRole").slice(0, 90), {
      body: String(data.body || "").slice(0, 300),
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      tag: typeof data.tag === "string" ? data.tag.slice(0, 64) : undefined,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) return open.focus().then((client) => client.navigate(url));
      return self.clients.openWindow(url);
    }),
  );
});
