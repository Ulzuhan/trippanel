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
  languageUrl,
  syncVisibleTrip,
  tabFromUrl,
  restoreAgenda,
  refreshCachedToday,
  currentViewControl,
  start,
} from "./navigation";
import { copyKey, refreshCopySummary } from "./downloads";
import { TripI18n, tr } from "./i18n";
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
darkMap.addEventListener("change", () => {
  if (workspace.tab === "Viaje" && !workspace.streetMode) void drawMap();
});
narrowMap.addEventListener("change", () => {
  if (workspace.trip && workspace.tab === "Viaje") renderKeepingFocus();
});
let resizeTimer: number;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawMap, 100);
});
window.addEventListener("storage", (event) => {
  if (
    workspace.trip?.offlineCopy &&
    (event.key === null || event.key === copyKey(currentTrip().offlineCopy!.owner))
  )
    refreshCopySummary();
});
document
  .querySelector<HTMLElement>(`.languages a[hreflang="${TripI18n.lang}"]`)
  ?.setAttribute("aria-current", "true");
document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  if (!navigator.onLine && event.target.closest<HTMLAnchorElement>('a[href*="/documents/"]')) {
    event.preventDefault();
    showError(new Error(tr("Sin conexión. Abre el billete de tu copia descargada en Archivos.")));
    return;
  }
  const link = event.target.closest<HTMLAnchorElement>("a.language[hreflang]");
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  location.assign(languageUrl(link.hreflang));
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
compactHeader.addEventListener("change", () => renderKeepingFocus());
window.addEventListener("online", () => syncVisibleTrip());
window.addEventListener("offline", () => {
  connectionWarning(tr("Sin conexión. El estado de los asistentes puede haber cambiado."));
  refreshCachedToday();
});
dialog.addEventListener("close", () => {
  if (dialog.open) return;
  workspace.notesDay = "";
  keepReviewForm();
  refreshCachedToday();
  const target = workspace.dialogOrigin?.isConnected ? workspace.dialogOrigin : currentViewControl();
  workspace.dialogOrigin = null;
  target?.focus({ preventScroll: true });
});
document.addEventListener("visibilitychange", () => syncVisibleTrip(true));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) syncVisibleTrip(true);
});
start().catch((error) => {
  TripUI.unmount();
  renderInto(
    app,
    <>
      <p role="alert">{error.message}</p>
      <button onClick={() => location.reload()}>{tr("Volver a intentar")}</button>
    </>
  );
});
