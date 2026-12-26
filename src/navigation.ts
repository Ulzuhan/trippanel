import {
  workspace,
  currentTrip,
  reviewForms,
  me,
  tripsUrl,
  app,
  narrowMap,
  compactHeader,
  route,
  dialog,
} from "./workspace";
import { offlineDialog } from "./downloads";
import { bindProfile } from "./device/vault";
import { verify } from "./device/pack";
import { dialogState } from "./dialog";
import { forgetDrafts } from "./share-cost-draft";
import { type Session, type Navigation, type Tab, type Trip } from "./model";
import { api, showError, ensure, asError, feedback } from "./client";
import { resetPlanner, drawMap } from "./map";
import * as TripStreets from "./street-map";
import { tr } from "./i18n";
import * as TripUI from "./App";
import { todayAirport, localStamp, todayStatus } from "./departures";
import { enterAccount, leaveAccount } from "./account";
import { newTrip } from "./trip-settings";
import { collectAssistant, connectionWarning, type Center, updateConnections } from "./assistants";
import { clockSeconds, countdown } from "./format";
export function tripUrl(id: string, view: string) {
  const query = new URLSearchParams({ viaje: id });
  if (view === "Hoy" && workspace.airportMode) query.set("vista", "aeropuerto");
  if (view === "Viaje" || view === "Cambios" || view === "Billetes") query.set("vista", view.toLowerCase());
  return "/?" + query;
}
export function restoreAgenda(state: Navigation | null) {
  if (state?.trip !== currentTrip().id) return;
  workspace.airportMode = workspace.tab === "Hoy" && state.airport === true;
  workspace.mine = state.mine !== false;
  workspace.planDay = typeof state.day === "string" ? state.day : "";
  workspace.planMode =
    state.mode && ["bookings", "ideas", "planned", "checklist"].includes(state.mode)
      ? state.mode
      : "bookings";
}
export async function loadTrip(id: string, newTab: Tab = "Hoy", state: Navigation | null = null) {
  const generation = ++workspace.loadGeneration;
  const nextTrip = await api<Trip>(`/api/trips/${id}?drafts=first`).catch((error) => {
    if (generation === workspace.loadGeneration && asError(error).status === 404) leaveTrip(id);
    throw error;
  });
  if (generation !== workspace.loadGeneration) return;
  workspace.lastSync = new Date();
  workspace.syncFailed = false;
  if (workspace.trip?.id !== id) {
    workspace.airportMode = false;
    reviewForms.clear();
    resetPlanner();
    workspace.mine = true;
  }
  const arrived = workspace.trip?.id !== id;
  workspace.trip = nextTrip;
  if (arrived && state?.trip !== id) {
    const day = localStamp().slice(0, 10);
    if (
      nextTrip.bookings.some(
        (b) =>
          b.date !== day ||
          (b.arriveDate && b.arriveDate !== day) ||
          (b.checkOutDate && b.checkOutDate !== day),
      ) &&
      nextTrip.bookings.some(
        (b) =>
          b.travelers.includes(nextTrip.me) &&
          (b.date === day || b.arriveDate === day || b.bagDropDate === day),
      )
    )
      workspace.planDay = day;
  }
  const details = {
    id,
    title: currentTrip().title,
    date: currentTrip().date,
    timezone: currentTrip().timezone,
    owner: currentTrip().owner,
    role: me().role,
  };
  const entry = workspace.trips.find((t) => t.id === id);
  if (entry) Object.assign(entry, details);
  else workspace.trips.unshift(details);
  workspace.tab = newTab;
  restoreAgenda(state);
  render();
}
export async function refresh() {
  const origin = workspace.dialogOrigin;
  const trip = currentTrip().id,
    tab = workspace.tab;
  const scope = [".today-journey", ".today-ticket", ".tp-link-card", ".tp-tickets", ".journey"].find(
    (selector) => origin?.closest(selector),
  );
  const top = window.scrollY;
  const open = dialog.open;
  const expanded = open
    ? [...app.querySelectorAll<HTMLElement>("details[open] > summary[id]")].map((el) => el.id)
    : [];
  await loadTrip(trip, tab);
  if (
    !open ||
    !dialog.open ||
    workspace.trip?.id !== trip ||
    workspace.tab !== tab ||
    workspace.dialogOrigin !== origin ||
    !origin
  )
    return;
  for (const id of expanded) {
    const element = document.getElementById(id)?.closest("details");
    if (element && app.contains(element)) element.open = true;
  }
  const root = (scope && app.querySelector(scope)) || app;
  const replacement = origin.id
    ? document.getElementById(origin.id)
    : [...root.querySelectorAll<HTMLElement>("[data-action]")].find(
        (el) => el.dataset.action === origin.dataset.action && el.dataset.id === origin.dataset.id,
      );
  if (replacement && app.contains(replacement)) workspace.dialogOrigin = replacement;
  else if (!origin.isConnected && origin.dataset.id) {
    const row = [...root.querySelectorAll<HTMLElement>("[data-agenda-key]")].find(
      (el) => el.dataset.agendaKey === origin.dataset.id,
    );
    workspace.dialogOrigin = row?.querySelector<HTMLButtonElement>('[data-action="detail"]') || null;
  }
  if (window.scrollY !== top) window.scrollTo(window.scrollX, top);
}
// Selector de idioma: la vista actual con ?lang=, que el servidor guarda en la cookie
// tp_lang. La barra mantiene el día y la vista en history.state.
export function languageUrl(lang: string) {
  const url = new URL(location.href);
  url.searchParams.set("lang", lang);
  return url.pathname + url.search + url.hash;
}
async function selectTrip(id: string) {
  try {
    if (!id) location.assign(tripsUrl);
    else if (!workspace.trip) location.assign(tripUrl(id, "Hoy"));
    else await loadTrip(id);
  } catch (error) {
    showError(error);
  }
}
export function render() {
  const previousLocations = app.querySelector<HTMLDetailsElement>(".map-unlocated");
  if (previousLocations && previousLocations.dataset.trip === workspace.trip?.id) {
    workspace.mapLocationsOpen = previousLocations.open;
  }
  if (!workspace.trip || workspace.tab !== "Viaje" || (narrowMap.matches && !workspace.mapOpen)) {
    workspace.streetMode = false;
    TripStreets.close();
  }
  const list =
    (!workspace.accountMode || workspace.signedIn) &&
    new URLSearchParams(location.search).get("vista") === "mis-viajes";
  const account = {
    trips: workspace.trips,
    selected: workspace.trip?.id,
    list,
    accountMode: workspace.accountMode,
    accountUrl: workspace.accountUrl,
    signedIn: workspace.signedIn,
    compact: compactHeader.matches,
    selectTrip,
  };
  if (!workspace.trip) {
    document.title = list ? tr("Mis viajes") + " · TripPanel" : "TripPanel · " + tr("Agenda de viaje");
    const invited =
      workspace.accountMode && !workspace.signedIn && new URLSearchParams(location.hash.slice(1)).has("invite");
    TripUI.render(app, list ? { view: "trips", items: workspace.trips } : { view: "welcome", invited }, account);
    return;
  }
  document.title = `${currentTrip().title} · TripPanel`;
  if (workspace.tab !== "Hoy") workspace.airportMode = false;
  const url = tripUrl(currentTrip().id, workspace.tab);
  TripUI.render(
    app,
    workspace.airportMode
      ? { view: "airport", content: todayAirport() }
      : { view: "trip", tab: workspace.tab, trip: workspace.trip, role: me().role },
    account
  );
  const state: Navigation = {
    trip: currentTrip().id,
    mode: workspace.planMode,
    day: workspace.planDay,
    mine: workspace.mine,
    airport: workspace.airportMode,
  };
  if (workspace.airportMode && history.state?.fromToday) state.fromToday = true;
  if (
    location.pathname + location.search + location.hash !== url ||
    JSON.stringify(history.state) !== JSON.stringify(state)
  ) {
    history.replaceState(state, "", url);
  }
  if (workspace.tab === "Viaje") void drawMap();
}
export function tabFromUrl(view: string | null) {
  return view === "billetes"
    ? "Billetes"
    : view === "cambios"
      ? "Cambios"
      : view === "viaje"
        ? "Viaje"
        : "Hoy";
}
export async function start() {
  const bootstrap = await api<Session>("/api/session", {});
  workspace.trips = bootstrap.trips;
  workspace.accountMode = bootstrap.mode === "account";
  workspace.signedIn = bootstrap.authenticated;
  workspace.viewSession = bootstrap.viewSession || null;
  forgetDrafts(workspace.viewSession);
  workspace.accountUrl = bootstrap.accountUrl;
  workspace.deviceProfile = bootstrap.deviceProfile || "";
  await bindProfile(workspace.deviceProfile, undefined, false, bootstrap.deviceTrips).catch(() => {});
  const landing = new URL(location.href);
  const create = landing.searchParams.get("crear") === "1";
  const sso = landing.searchParams.get("sso") === "1";
  if (sso) {
    landing.searchParams.delete("sso");
    history.replaceState(null, "", landing.pathname + landing.search + landing.hash);
  }
  if (workspace.accountMode && !workspace.signedIn) {
    render();
    if (create || sso) {
      try {
        await enterAccount(create);
      } catch (error) {
        showError(error);
      }
    }
    return;
  }
  if (create && !new URLSearchParams(location.hash.slice(1)).has("invite")) {
    history.replaceState(null, "", "/");
    render();
    newTrip();
    return;
  }
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  const requested = new URLSearchParams(location.search);
  const assistant = requested.get("asistente");
  if (assistant && !requested.has("viaje") && !invite) {
    // A credential for every trip returns to the start screen, where it was created.
    history.replaceState(null, "", "/");
    render();
    if (/^[\w-]+$/.test(assistant)) await collectAssistant("/api/credentials/" + assistant + "/token");
    return;
  }
  const list = requested.get("vista") === "mis-viajes";
  let id = requested.get("viaje") || (!list ? workspace.trips[0]?.id : null);
  if (invite) {
    try {
      id = (await api<{ id: string }>("/api/join", { token: invite })).id;
    } catch (cause) {
      const error = asError(cause);
      feedback(error.message);
    }
    history.replaceState(null, "", "/");
  }
  if (id && /^[\w-]+$/.test(id)) {
    try {
      const view = invite ? null : requested.get("vista");
      const state = view === "aeropuerto" ? { ...history.state, trip: id, airport: true } : history.state;
      await loadTrip(id, tabFromUrl(view), invite ? null : state);
      if (
        !invite &&
        !assistant &&
        view === "billetes" &&
        landing.hash === "#update-copy" &&
        workspace.trip?.id === id
      ) {
        offlineDialog();
      }
      if (assistant && /^[\w-]+$/.test(assistant)) {
        await collectAssistant(route("/credentials/" + assistant + "/token"));
      }
      return;
    } catch (cause) {
      const error = asError(cause);
      feedback(error.message);
    }
  }
  render();
}
export function refreshCachedToday() {
  if (!workspace.trip || workspace.tab !== "Hoy" || document.hidden || dialog.open) return;
  const clock = app.querySelector<HTMLElement>("[data-today-clock]");
  if (!clock) return;
  const stamp = localStamp();
  const previous = ensure(clock.dataset.todayClock);
  const count = app.querySelector<HTMLElement>("[data-countdown]");
  const instant = count?.dataset.instant ? Number(count.dataset.instant) : null;
  const now = clockSeconds();
  const completed = count && (instant === null ? count.dataset.countdown! < stamp : instant < now);
  if (stamp < previous || stamp.slice(0, 10) !== previous.slice(0, 10) || completed) {
    renderKeepingFocus();
    return;
  }
  clock.dataset.todayClock = stamp;
  const localClock = app.querySelector<HTMLElement>("[data-trip-clock]");
  if (localClock) localClock.textContent = stamp.slice(11);
  clock.textContent = todayStatus(stamp);
  if (count) count.textContent = countdown(stamp, count.dataset.countdown!, instant, now);
  const progress = app.querySelector<HTMLProgressElement>("progress[data-start][data-end]");
  if (progress && !currentTrip().demo) {
    const start = Number(progress.dataset.start);
    progress.value = Math.min(1, Math.max(0, (now - start) / (Number(progress.dataset.end) - start)));
  }
  const mark = app.querySelector<HTMLElement>("[data-now]");
  if (mark) mark.textContent = stamp.slice(11);
}
export function currentViewControl() {
  return document.querySelector<HTMLButtonElement>('.tabs [aria-current], .airport [data-action="airport"]');
}
export async function refreshDecision(id: string) {
  await refresh();
  if (workspace.tab !== "Cambios" || dialog.open) return;
  const source = document.getElementById("change-source-" + id);
  (source?.getClientRects().length ? source : currentViewControl())?.focus();
}
export function renderKeepingFocus(active = document.activeElement) {
  const summaries = [...app.querySelectorAll<HTMLDetailsElement>("details[open] > summary[id]")].map(
    (el) => el.id
  );
  const redraw = () => {
    render();
    for (const key of summaries) {
      const details = document.getElementById(key)?.closest<HTMLDetailsElement>("details");
      if (details && app.contains(details)) details.open = true;
    }
  };
  if (!(active instanceof HTMLElement) || !app.contains(active)) {
    redraw();
    return;
  }
  const { id, tagName } = active;
  const { action, id: actionId } = active.dataset;
  const href = active.getAttribute("href");
  const region = active.closest<HTMLElement>(".today-ticket") ? ".today-ticket" : null;
  const matches = () =>
    Array.from(app.querySelectorAll<HTMLElement>("a[href], button, input, select, summary")).filter(
      (el) =>
        el.tagName === tagName &&
        (region === null || el.closest<HTMLElement>(region)) &&
        (id
          ? el.id === id
          : action
            ? el.dataset.action === action && el.dataset.id === actionId
            : href
              ? el.getAttribute("href") === href
              : false)
    );
  const position = matches().indexOf(active);
  const x = window.scrollX,
    y = window.scrollY;
  redraw();
  const replacement = matches()[position] || currentViewControl();
  // Conserva la apertura de los ancestros, sin desplegar el propio resumen al enfocarlo.
  let parent: HTMLElement | undefined | null =
    replacement?.tagName === "SUMMARY" ? replacement.parentElement : replacement;
  while (parent) {
    const details: HTMLDetailsElement | null | undefined = parent.parentElement?.closest("details");
    if (!details) break;
    details.open = true;
    parent = details;
  }
  replacement?.focus({ preventScroll: true });
  if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
}
// Discard the dialog and its entire back stack. Keep an empty host for
// session cleanup and the next dialog, without retaining the previous step.
export function forgetDialog() {
  if (dialog.open) dialog.close();
  const body = document.createElement("div");
  body.id = "dialog-body";
  dialog.replaceChildren(body);
}
function leaveTrip(id: string) {
  if (workspace.trip?.id !== id) return;
  if (workspace.deviceProfile) void verify(workspace.deviceProfile).catch(() => {});
  workspace.loadGeneration++;
  workspace.trip = null;
  workspace.trips = workspace.trips.filter((t) => t.id !== id);
  workspace.dialogOrigin = null;
  reviewForms.clear();
  resetPlanner();
  forgetDialog();
  history.replaceState(null, "", tripsUrl);
  render();
  feedback(tr("Ya no tienes acceso a este viaje."));
}

// Keep the current form in place during a network failure. Only a confirmed
// access change removes data, and an older response cannot close another trip.
let checkingAccess = false;
const viewingDocuments = () =>
  dialog.open && !!dialog.querySelector('a[href*="/documents/"],.offline-form,.document-management,.tp-save');
export async function syncAccess() {
  const trip = workspace.trip;
  if (checkingAccess || !trip || trip.documentVersion === undefined || document.hidden || !navigator.onLine)
    return;
  // The same person can approve a new schedule in another browser.
  if (trip.owner && trip.members.length === 1 && !viewingDocuments()) return;
  const generation = workspace.loadGeneration;
  const active = () => workspace.trip === trip && generation === workspace.loadGeneration;
  checkingAccess = true;
  try {
    const check = await api<Pick<Trip, "me" | "documentVersion">>(route("?check=access"));
    if (!active()) return;
    if (check.me !== trip.me) return leaveTrip(trip.id);
    if (check.documentVersion !== undefined && check.documentVersion !== trip.documentVersion) {
      if (viewingDocuments() && !dialog.querySelector("form[data-form]")) {
        forgetDialog();
        feedback(tr("Los documentos han cambiado. Vuelve a abrir la reserva."));
      }
      if (workspace.deviceProfile) void verify(workspace.deviceProfile).catch(() => {});
      await refresh();
    }
  } catch (error) {
    if (active() && asError(error).status === 404) leaveTrip(trip.id);
  } finally {
    checkingAccess = false;
  }
}

export async function syncVisibleTrip(checkSession = false) {
  if (document.hidden) return;
  if (!navigator.onLine) {
    connectionWarning(tr("Sin conexión. El estado de los asistentes puede haber cambiado."));
    refreshCachedToday();
    return;
  }
  if (workspace.viewSession && (checkSession || dialog.open || !workspace.trip)) {
    const generation = workspace.loadGeneration;
    try {
      const session = await api<Session>("/api/session");
      if (generation !== workspace.loadGeneration) return;
      if (workspace.deviceProfile)
        void bindProfile(
          session.deviceProfile || "",
          workspace.deviceProfile,
          false,
          session.deviceTrips,
        ).catch(() => {});
      if (session.viewSession !== workspace.viewSession) {
        leaveAccount();
        location.replace("/");
        return;
      }
    } catch {
      if (generation === workspace.loadGeneration)
        connectionWarning(tr("No se ha podido actualizar el estado de las conexiones."));
      if (workspace.trip && generation === workspace.loadGeneration) {
        workspace.syncFailed = true;
        refreshCachedToday();
      }
      return;
    }
  }
  if (dialog.open) await syncAccess();
  const center = dialog.open && dialog.querySelector<Center>(".assistant-center");
  if (center) {
    return updateConnections(center);
  }
  const sheet = dialog.open ? dialogState().onSync : undefined;
  if (!workspace.trip || (dialog.open && !sheet)) return;
  const trip = workspace.trip,
    id = trip.id,
    generation = workspace.loadGeneration;
  try {
    const current = await api<Trip>(`/api/trips/${id}?drafts=first`);
    if (
      generation !== workspace.loadGeneration ||
      workspace.trip !== trip ||
      (sheet ? !dialog.open || dialogState().onSync !== sheet : dialog.open)
    )
      return;
    const changed = JSON.stringify(current) !== JSON.stringify(workspace.trip);
    workspace.trip = current;
    workspace.lastSync = new Date();
    workspace.syncFailed = false;
    if (changed) renderKeepingFocus();
    else refreshCachedToday();
    if (sheet) await sheet();
  } catch (cause) {
    if (generation === workspace.loadGeneration && workspace.trip?.id === id) {
      if (asError(cause).status === 404) return leaveTrip(id);
      workspace.syncFailed = true;
      refreshCachedToday();
    }
  }
}
