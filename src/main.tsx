import { renderInto } from "./dom";
import {
  accountChannel,
  workspace,
  darkMap,
  narrowMap,
  currentTrip,
  dialog,
  app,
  compactHeader,
} from "./workspace";
import { leaveAccount } from "./account";
import { resetMap, drawMap } from "./map";
import {
  renderKeepingFocus,
  syncVisibleTrip,
  syncAccess,
  tabFromUrl,
  restoreAgenda,
  refreshCachedToday,
  currentViewControl,
  forgetDialog,
  start,
} from "./navigation";
import { deviceChannel, deviceURL, supported } from "./device/vault";
import { matchingLocker } from "./device/pack";
import { copyKey, refreshCopySummary } from "./downloads";
import { tr } from "./i18n";
import { showError, ensure } from "./client";
import { validateBooking } from "./booking-form";
import { type Editor } from "./forms";
import { submitForm } from "./submit";
import { connectionWarning } from "./assistants";
import { keepReviewForm } from "./dialog";
import * as TripUI from "./App";

accountChannel?.addEventListener("message", ({ data }) => {
  if (workspace.viewSession && data?.logout === workspace.viewSession) leaveAccount();
});
function devicePreferences() {
  try {
    localStorage.setItem("trippanel.device.lang", document.documentElement.lang);
    localStorage.setItem("trippanel.device.theme", document.documentElement.dataset.theme || "");
  } catch {
    /* Optional preferences only. */
  }
}
try {
  // Relay an explicit offline toggle to the shared header when coming back
  // to a private trip. It normally ignores theme hints on private links.
  const mode = sessionStorage.getItem("trippanel.device.choice");
  sessionStorage.removeItem("trippanel.device.choice");
  if ((mode === "light" || mode === "dark") && mode === new URLSearchParams(location.search).get("kc_theme"))
    document.dispatchEvent(new CustomEvent("kc:set-theme", { detail: mode }));
} catch {
  /* Optional preferences only. */
}
devicePreferences();
deviceChannel?.addEventListener("message", () => window.dispatchEvent(new Event("trippanel:device")));
document.addEventListener("kc:appearance", () => {
  devicePreferences();
  if (workspace.tab === "Viaje" && !workspace.streetMode) void drawMap();
});
darkMap.addEventListener("change", () => {
  if (workspace.tab === "Viaje" && !workspace.streetMode) void drawMap();
});
narrowMap.addEventListener("change", () => {
  if (workspace.trip && workspace.tab === "Viaje") renderKeepingFocus();
});
let resizeTimer: number;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(drawMap, 100);
});
window.addEventListener("storage", (event) => {
  if (
    workspace.trip?.offlineCopy &&
    (event.key === null || event.key === copyKey(currentTrip().offlineCopy!.owner))
  )
    refreshCopySummary();
});
document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  if (!navigator.onLine && event.target.closest<HTMLAnchorElement>('a[href*="/documents/"]')) {
    event.preventDefault();
    const hint = () =>
      showError(new Error(tr("Sin conexión. Abre el billete de tu copia descargada en Archivos.")));
    const owner = workspace.trip?.offlineCopy?.owner;
    if (supported() && owner)
      void matchingLocker(workspace.deviceProfile).then(({ records }) => {
        if (records.some((r) => r.owner === owner && r.files && r.needsReview == null))
          location.assign(deviceURL(owner, true));
        else hint();
      }, hint);
    else hint();
    return;
  }
});
// Los borradores conservan sus inputs de archivo al desplazarse entre ventanas.
// La escucha en el diálogo sigue activa cuando se restaura el formulario.
dialog.addEventListener("submit", async (event) => {
  if (!(event.target instanceof HTMLFormElement)) return;
  const el = event.target;
  if (!navigator.onLine && el.matches(".offline-form, .offline-pdf")) {
    event.preventDefault();
    showError(
      new Error(tr("Abre la copia que descargaste en Archivos. Para guardar una copia nueva necesitas conexión."))
    );
    return;
  }
  if (!el.dataset.form) return;
  event.preventDefault();
  if (el.dataset.form === "booking" && !validateBooking(el as Editor)) return;
  const submit = ensure(el.querySelector<HTMLButtonElement>('button:not([type="button"])'));
  submit.disabled = true;
  const caption = submit.textContent;
  if (el.dataset.form === "booking-import") submit.textContent = tr("Preparando archivos");
  try {
    await submitForm(el as Editor);
  } catch (error) {
    showError(error);
  } finally {
    submit.disabled = false;
    submit.textContent = caption;
  }
});
window.addEventListener("popstate", ({ state }) => {
  const query = new URLSearchParams(location.search);
  if (workspace.trip?.id !== query.get("viaje")) {
    location.reload();
    return;
  }
  const wasAirport = workspace.airportMode;
  workspace.airportMode = query.get("vista") === "aeropuerto";
  workspace.tab = tabFromUrl(query.get("vista"));
  restoreAgenda(state);
  resetMap();
  renderKeepingFocus();
  if (wasAirport !== workspace.airportMode)
    app.querySelector<HTMLButtonElement>('[data-action="airport"]')?.focus({ preventScroll: true });
});
window.setInterval(syncVisibleTrip, 60000);
window.setInterval(syncAccess, 15000);
window.addEventListener("focus", syncAccess);
compactHeader.addEventListener("change", () => renderKeepingFocus());
window.addEventListener("online", () => {
  if (workspace.trip && workspace.tab === "Viaje") renderKeepingFocus();
  void syncVisibleTrip(true);
});
window.addEventListener("offline", () => {
  workspace.streetMode = false;
  if (workspace.trip && workspace.tab === "Viaje") renderKeepingFocus();
  connectionWarning(tr("Sin conexión. El estado de los asistentes puede haber cambiado."));
  refreshCachedToday();
});
dialog.addEventListener("cancel", (event) => {
  const back = dialog.querySelector<HTMLButtonElement>("[data-dialog-back]");
  if (
    back &&
    dialog.querySelector(
      ".tp-ticket-view,.tp-booking-top,.tp-link-sheet,[data-form=booker],[data-form=quick-time],[data-form=estimate]",
    )
  ) {
    event.preventDefault();
    back.click();
  }
});
dialog.addEventListener("close", () => {
  if (dialog.open) return;
  workspace.notesDay = "";
  keepReviewForm();
  // Do not retain a private itinerary or a document preview in a closed dialog.
  if (
    dialog.querySelector(
      ".tp-transfer,.tp-ticket-view,.tp-booking-top,.tp-link-sheet,.tp-decision,[data-form=booker],[data-form=quick-time],.tp-inbox,.tp-receipt-top,.assistant-center,.tp-notice-center,[data-form=imap-connect],[data-form=mail-rule],[data-assistant-secret],.tp-save,.tp-device-offer",
    )
  )
    forgetDialog();
  refreshCachedToday();
  const target = workspace.dialogOrigin?.isConnected ? workspace.dialogOrigin : currentViewControl();
  const nativeOrigin = workspace.nativeDialogOrigin;
  workspace.dialogOrigin = null;
  workspace.nativeDialogOrigin = null;
  // Prefer the actual trigger over a stale native return point, but respect
  // any other control focused deliberately after the dialog closed.
  const active = document.activeElement;
  if (active === nativeOrigin || active === document.body || !app.contains(active))
    target?.focus({ preventScroll: true });
  // Keep the exact scroll position unless editing the time reordered the
  // row or the native keyboard left it behind the fixed navigation.
  if (target && document.activeElement === target && app.contains(target)) {
    const bounds = target.getBoundingClientRect();
    const bottom = narrowMap.matches
      ? document.querySelector("nav.tabs")?.getBoundingClientRect().top
      : undefined;
    const top = document.querySelector("#suite .kn-bar")?.getBoundingClientRect().bottom || 0;
    const center = (bounds.top + bounds.bottom) / 2;
    if (center < Math.max(0, top) || center > (bottom || window.innerHeight)) {
      target.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }
});
document.addEventListener("visibilitychange", () => syncVisibleTrip(true));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) syncVisibleTrip(true);
});
document.documentElement.dataset.tripStarted = "";
start().catch((error) => {
  TripUI.unmount();
  renderInto(
    app,
    <>
      <p role="alert">{error.message}</p>
      {supported() && <a href={deviceURL()}>{tr("Viajes sin conexión")}</a>}
      <button onClick={() => location.reload()}>{tr("Volver a intentar")}</button>
    </>,
  );
});
