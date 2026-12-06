"use strict";

self.addEventListener("push", event => {
  let message = {};
  try { message = event.data?.json() || {}; } catch { /* Mensaje de una versión anterior. */ }
  const change = message.kind === "change";
  // El servidor añade lang "en" al aviso de quien lo activó en inglés. Las traducciones
  // son las de i18n-en.js (una prueba lo comprueba): el worker no carga el diccionario.
  const words = message.lang === "en" ? {
    "Cambio confirmado en TripPanel": "Change confirmed in TripPanel",
    "Recordatorio de TripPanel": "TripPanel reminder",
    "Abre Cambios para consultar tu reserva.": "Open Changes to check your booking.",
    "Abre Hoy para consultar tu próximo horario.": "Open Today to check your next scheduled time.",
  } : {};
  const tr = text => words[text] || text;
  const path = /^[\w-]{1,100}$/.test(message.trip || "")
    ? "/?viaje=" + encodeURIComponent(message.trip) + (change ? "&vista=cambios" : "")
    : "/";
  event.waitUntil(self.registration.showNotification(change ? tr("Cambio confirmado en TripPanel") : tr("Recordatorio de TripPanel"), {
    body: change ? tr("Abre Cambios para consultar tu reserva.") : tr("Abre Hoy para consultar tu próximo horario."),
    icon: "/app-icon.png", tag: /^[a-f0-9]{32}$/.test(message.id || "") ? message.id : undefined, data: { path },
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const path = event.notification.data?.path;
  const target = new URL(typeof path === "string" ? path : "/", self.location.origin);
  event.waitUntil(self.clients.openWindow(target.origin === self.location.origin && target.pathname === "/" ? target.href : "/"));
});
