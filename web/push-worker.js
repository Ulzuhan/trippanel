"use strict";

self.addEventListener("push", event => {
  let message = {};
  try { message = event.data?.json() || {}; } catch { /* Mensaje de una versión anterior. */ }
  const change = message.kind === "change";
  const path = /^[\w-]{1,100}$/.test(message.trip || "")
    ? "/?viaje=" + encodeURIComponent(message.trip) + (change ? "&vista=cambios" : "")
    : "/";
  event.waitUntil(self.registration.showNotification(change ? "Cambio confirmado en TripPanel" : "Recordatorio de TripPanel", {
    body: change ? "Abre Cambios para consultar tu reserva." : "Abre Hoy para consultar tu próximo horario.",
    icon: "/app-icon.png", tag: /^[a-f0-9]{32}$/.test(message.id || "") ? message.id : undefined, data: { path },
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const path = event.notification.data?.path;
  const target = new URL(typeof path === "string" ? path : "/", self.location.origin);
  event.waitUntil(self.clients.openWindow(target.origin === self.location.origin && target.pathname === "/" ? target.href : "/"));
});
