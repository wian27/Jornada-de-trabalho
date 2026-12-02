self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then((windows) =>
    windows[0]?.focus() ?? self.clients.openWindow("./")));
});
