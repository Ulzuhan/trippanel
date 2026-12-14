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
  if (view === "Viaje" || view === "Cambios") query.set("vista", view.toLowerCase());
  return "/?" + query;
}
export function restoreAgenda(state: Navigation | null) {
  if (state?.trip !== currentTrip().id) return;
  workspace.airportMode = workspace.tab === "Hoy" && state.airport === true;
  workspace.mine = state.mine !== false;
  workspace.planDay = typeof state.day === "string" ? state.day : "";
  workspace.planMode =
    state.mode && ["bookings", "ideas", "planned", "checklist"].includes(state.mode) ? state.mode : "bookings";
}
export async function loadTrip(id: string, newTab: Tab = "Hoy", state: Navigation | null = null) {
  const generation = ++workspace.loadGeneration;
  const nextTrip: Trip = await api<Trip>(`/api/trips/${id}?drafts=first`);
  if (generation !== workspace.loadGeneration) return;
  workspace.lastSync = new Date();
  workspace.syncFailed = false;
  if (workspace.trip?.id !== id) {
    workspace.airportMode = false;
    reviewForms.clear();
    resetPlanner();
    workspace.mine = true;
  }
  workspace.trip = nextTrip;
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
  await loadTrip(currentTrip().id, workspace.tab);
}
// Selector de idioma: la vista actual con ?lang=, que el servidor guarda en la cookie
// tp_lang. Está al pie (index.html) y, en la bienvenida, el otro idioma junto a las acciones.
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
  const brand = ensure(document.querySelector<HTMLAnchorElement>(".brand"));
  const home = workspace.trip || list || workspace.trips.length;
  brand.href = home ? tripsUrl : "/";
  brand.setAttribute("aria-label", home ? tr("TripPanel, mis viajes") : tr("TripPanel, inicio"));
  // Con la sesión de Account abierta, las otras herramientas de KaiCorp Labs entran sin volver a pedirla.
  for (const link of document.querySelectorAll<HTMLAnchorElement>(
    "#kc-app-switcher .kc-switcher-list a:not([aria-current])"
  )) {
    const url = new URL(link.href);
    url.search = workspace.accountMode && workspace.signedIn ? "?sso=1" : "";
    link.href = url.href;
  }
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
  return view === "cambios" ? "Cambios" : view === "viaje" ? "Viaje" : "Hoy";
}
export async function start() {
  const bootstrap = await api<Session>("/api/session", {});
  workspace.trips = bootstrap.trips;
  workspace.accountMode = bootstrap.mode === "account";
  workspace.signedIn = bootstrap.authenticated;
  workspace.viewSession = bootstrap.viewSession || null;
  workspace.accountUrl = bootstrap.accountUrl;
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
  clock.textContent = todayStatus(stamp);
  if (count) count.textContent = countdown(stamp, count.dataset.countdown!, instant, now);
  const mark = app.querySelector<HTMLElement>("[data-now]");
  if (mark) mark.textContent = stamp.slice(11);
}
export function currentViewControl() {
  return document.querySelector<HTMLButtonElement>('.tabs [aria-current], .airport [data-action="airport"]');
}
export async function refreshDecision(id: string) {
  await refresh();
  if (document.activeElement !== document.body || workspace.tab !== "Cambios") return;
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
  const center = dialog.open && dialog.querySelector<Center>(".assistant-center");
  if (center) {
    return updateConnections(center);
  }
  if (!workspace.trip || dialog.open) return;
  const id = currentTrip().id,
    generation = workspace.loadGeneration;
  try {
    const current = await api<Trip>(`/api/trips/${id}?drafts=first`);
    if (generation !== workspace.loadGeneration || workspace.trip?.id !== id || dialog.open) return;
    const changed = JSON.stringify(current) !== JSON.stringify(workspace.trip);
    workspace.trip = current;
    workspace.lastSync = new Date();
    workspace.syncFailed = false;
    if (changed) renderKeepingFocus();
    else refreshCachedToday();
  } catch {
    if (generation === workspace.loadGeneration && workspace.trip?.id === id) {
      workspace.syncFailed = true;
      refreshCachedToday();
    }
  }
}
