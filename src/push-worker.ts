interface Notice {
  kind?: string;
  lang?: string;
  trip?: string;
  id?: string;
}
const worker = globalThis as typeof globalThis & ServiceWorkerGlobalScope;

worker.addEventListener("push", (event: PushEvent) => {
  let message: Notice = {};
  try {
    message = event.data?.json() || {};
  } catch {
    /* Mensaje de una versión anterior. */
  }
  const change = message.kind === "change";
  const words: Record<string, string> =
    message.lang === "en"
      ? {
          "Cambio confirmado en TripPanel": "Change confirmed in TripPanel",
          "Recordatorio de TripPanel": "TripPanel reminder",
          "Abre Cambios para consultar tu reserva.": "Open Changes to check your booking.",
          "Abre Hoy para consultar tu próximo horario.": "Open Today to check your next scheduled time.",
        }
      : {};
  const tr = (text: string) => words[text] || text;
  const path = /^[\w-]{1,100}$/.test(message.trip || "")
    ? "/?viaje=" + encodeURIComponent(message.trip!) + (change ? "&vista=cambios" : "")
    : "/";
  event.waitUntil(
    worker.registration.showNotification(
      change ? tr("Cambio confirmado en TripPanel") : tr("Recordatorio de TripPanel"),
      {
        body: change
          ? tr("Abre Cambios para consultar tu reserva.")
          : tr("Abre Hoy para consultar tu próximo horario."),
        icon: "/app-icon.png",
        tag: /^[a-f0-9]{32}$/.test(message.id || "") ? message.id : undefined,
        data: { path },
      }
    )
  );
});

worker.addEventListener("notificationclick", (event: NotificationEvent) => {
  event.notification.close();
  const path = event.notification.data?.path;
  const target = new URL(typeof path === "string" ? path : "/", worker.location.origin);
  event.waitUntil(
    worker.clients.openWindow(
      target.origin === worker.location.origin && target.pathname === "/" ? target.href : "/"
    )
  );
});
