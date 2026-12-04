"use strict";

let deviceSettings;
const pushBlocked = "Este dispositivo bloquea los avisos de TripPanel. Revisa el permiso de notificaciones en los ajustes.";

function pushDeviceId() {
  let id = localStorage.getItem("trippanel.push.device");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("trippanel.push.device", id);
  }
  return id;
}

async function pushDialog() {
  const title = "Avisos en este dispositivo";
  if (!window.isSecureContext || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    modal(title, "<p>Abre el viaje en un navegador con Web Push. En iPhone y iPad, añade TripPanel a la pantalla de inicio y ábrelo desde allí.</p>");
    return;
  }
  const url = route("/device-push"), device = pushDeviceId();
  const existing = await navigator.serviceWorker.getRegistration("/");
  const subscription = await existing?.pushManager.getSubscription();
  const prefs = await api(url, { action: "status", device, endpoint: subscription?.endpoint });
  if (!trip || route("/device-push") !== url) return;
  const disable = prefs.state === "off" ? "" : button("disable-push", "Desactivar en este viaje");
  deviceSettings = { url, device };
  if (!prefs.key || Notification.permission === "denied") {
    modal(title, "<p>" + (!prefs.key ? "Web Push está desactivado en esta instalación." : pushBlocked) + "</p>" + disable);
    return;
  }
  await navigator.serviceWorker.register("/push-worker.js");
  const registration = await navigator.serviceWorker.ready;
  if (!trip || route("/device-push") !== url) return;
  const currentKey = subscription?.options?.applicationServerKey;
  const key = Uint8Array.from(atob(prefs.key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  const sameKey = currentKey && String(new Uint8Array(currentKey)) === String(key);
  if (subscription && !sameKey) {
    deviceSettings = { url, device, subscription };
    modal(title, "<p>La instalación ha cambiado de clave. Desvincula los avisos anteriores del navegador y vuelve a activarlos en los viajes que elijas.</p>" +
      button("renew-push-key", "Desvincular la clave anterior") + disable);
    return;
  }
  deviceSettings = { url, device, registration, subscription, key, vapid: prefs.key };
  const active = prefs.state === "active";
  modal(title, "<p>" + (active ? "Recibes avisos de este viaje en este navegador." :
    "Elige qué quieres recibir de este viaje. Tu navegador entregará los avisos aunque cierres la web.") +
    " La pantalla de bloqueo muestra un aviso breve. Los detalles se consultan al abrir el viaje.</p>" +
    form("device-push", alertFields(prefs), active ? "Guardar preferencias" : "Activar en este dispositivo") + disable);
}

async function savePush(fields) {
  const { url, device, registration, subscription, key, vapid } = deviceSettings;
  let sub = subscription;
  if (!sub) {
    try {
      sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch (cause) {
      const message = Notification.permission === "denied" ? pushBlocked :
        "El dispositivo no ha confirmado el alta. Comprueba el permiso de notificaciones de TripPanel y vuelve a intentarlo.";
      throw new Error(message, { cause });
    }
  }
  const { endpoint, keys } = sub.toJSON();
  await api(url, { action: "save", device, endpoint, p256dh: keys.p256dh, auth: keys.auth, vapid,
    lead: Number(fields.get("lead")), changes: fields.has("changes"), kinds: fields.getAll("kinds") });
  dialog.close();
  feedback("Preferencias guardadas para este dispositivo.");
}

async function disablePush() {
  const { url, device } = deviceSettings;
  await api(url, { action: "disable", device });
  dialog.close();
  feedback("Avisos desactivados en este dispositivo para este viaje.");
}
