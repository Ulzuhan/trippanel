import { tr } from "./i18n";
import { modal } from "./dialog";
import { route, workspace, dialog } from "./workspace";
import { api, ensure, feedback } from "./client";
import { type Preferences } from "./model";
import { button, form } from "./ui";
import { alertFields } from "./notifications";
export let deviceSettings: {
  url: string;
  device: string;
  registration?: ServiceWorkerRegistration;
  subscription?: PushSubscription | null;
  key?: Uint8Array<ArrayBuffer>;
  vapid?: string;
};
const pushBlocked = () =>
  tr("Este dispositivo bloquea los avisos de TripPanel. Revisa el permiso de notificaciones en los ajustes.");
function pushDeviceId() {
  let id = localStorage.getItem("trippanel.push.device");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("trippanel.push.device", id);
  }
  return id;
}
export function supportsPush() {
  return (
    window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  );
}
export async function pushDialog() {
  const title = tr("Avisos en este dispositivo");
  if (!supportsPush()) {
    modal(
      title,
      <p>
        {tr(
          "Abre el viaje en un navegador con Web Push. En iPhone y iPad, añade TripPanel a la pantalla de inicio y ábrelo desde allí."
        )}
      </p>
    );
    return;
  }
  const url = route("/device-push"),
    device = pushDeviceId();
  const existing = await navigator.serviceWorker.getRegistration("/");
  const subscription = await existing?.pushManager.getSubscription();
  const prefs = await api<Preferences>(url, { action: "status", device, endpoint: subscription?.endpoint });
  if (!workspace.trip || route("/device-push") !== url) return;
  const disable = prefs.state === "off" ? "" : button("disable-push", tr("Desactivar en este viaje"));
  deviceSettings = { url, device };
  if (!prefs.key || Notification.permission === "denied") {
    modal(
      title,
      <>
        <p>{!prefs.key ? tr("Web Push está desactivado en esta instalación.") : pushBlocked()}</p>
        {disable}
      </>
    );
    return;
  }
  await navigator.serviceWorker.register("/push-worker.js");
  const registration = await navigator.serviceWorker.ready;
  if (!workspace.trip || route("/device-push") !== url) return;
  const currentKey = subscription?.options?.applicationServerKey;
  const key = Uint8Array.from(atob(prefs.key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const sameKey = currentKey && String(new Uint8Array(currentKey)) === String(key);
  if (subscription && !sameKey) {
    deviceSettings = { url, device, subscription };
    modal(
      title,
      <>
        <p>
          {tr(
            "La instalación ha cambiado de clave. Desvincula los avisos anteriores del navegador y vuelve a activarlos en los viajes que elijas."
          )}
        </p>
        {button("renew-push-key", tr("Desvincular la clave anterior"))}
        {disable}
      </>
    );
    return;
  }
  deviceSettings = { url, device, registration, subscription, key, vapid: prefs.key };
  const active = prefs.state === "active";
  modal(
    title,
    <>
      <p>
        {active
          ? tr("Recibes avisos de este viaje en este navegador.")
          : tr(
              "Elige qué quieres recibir de este viaje. Tu navegador entregará los avisos aunque cierres la web."
            )}{" "}
        {tr("La pantalla de bloqueo muestra un aviso breve. Los detalles se consultan al abrir el viaje.")}
      </p>
      {form(
        "device-push",
        alertFields(prefs),
        active ? tr("Guardar preferencias") : tr("Activar en este dispositivo")
      )}
      {disable}
    </>
  );
}
export async function savePush(fields: FormData) {
  const { url, device, registration, subscription, key, vapid } = deviceSettings;
  let sub = subscription;
  if (!sub) {
    try {
      sub = await ensure(registration).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch (cause) {
      const message =
        Notification.permission === "denied"
          ? pushBlocked()
          : tr(
              "El dispositivo no ha confirmado el alta. Comprueba el permiso de notificaciones de TripPanel y vuelve a intentarlo."
            );
      throw new Error(message, { cause });
    }
  }
  const { endpoint, keys } = sub.toJSON();
  if (!keys) throw new Error(pushBlocked());
  await api(url, {
    action: "save",
    device,
    endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    vapid,
    lead: Number(fields.get("lead")),
    changes: fields.has("changes"),
    kinds: fields.getAll("kinds"),
  });
  dialog.close();
  feedback(tr("Preferencias guardadas para este dispositivo."));
}
export async function disablePush() {
  const { url, device } = deviceSettings;
  await api(url, { action: "disable", device });
  dialog.close();
  feedback(tr("Avisos desactivados en este dispositivo para este viaje."));
}
