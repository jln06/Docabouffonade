self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification("DOCA Bouffonade", {
    body: data.message, tag: data.id, icon: "icon-192.png",
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((list) =>
    list.length ? list[0].focus() : clients.openWindow(self.registration.scope)));
});
