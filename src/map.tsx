import { Fragment } from "react";
import * as TripAtlas from "./atlas";
import { workspace, currentTrip, route, me, narrowMap, darkMap } from "./workspace";
import * as TripStreets from "./street-map";
import { type Stop, type Marker, type Pin, type Located } from "./model";
import { tr } from "./i18n";
import { Action } from "./ui";
import { mapClick } from "./ideas";
import { type Driving, type Directions, DayRoute } from "./day-route";
import { api, ensure } from "./client";
import { modal } from "./dialog";
import { shortDate } from "./format";
import { renderInto } from "./dom";
import { render } from "./navigation";
let landLoad: Promise<TripAtlas.Land> | undefined;
let cachedLand: TripAtlas.Land | undefined;
export async function landData() {
  if (cachedLand) return cachedLand;
  landLoad ||= fetch("/land.json")
    .then((r) => {
      if (!r.ok) throw new Error();
      return r.json();
    })
    .then(TripAtlas.prepare);
  try {
    cachedLand = await landLoad;
    return cachedLand;
  } finally {
    landLoad = undefined;
  }
}
export function resetMap() {
  workspace.selectedStop = "";
  workspace.chosenStop = "";
  workspace.focusStop = "";
  workspace.mapZoom = 1;
}
export function resetPlanner() {
  workspace.checklistPatch = null;
  workspace.streetMode = false;
  TripStreets.close();
  workspace.visibleStops = [];
  workspace.planDay = "";
  workspace.planMode = "bookings";
  workspace.mapOpen = false;
  workspace.mapLocationsOpen = false;
  resetMap();
}
export function directions(place: Partial<Stop>, label = tr("Cómo llegar")) {
  const destination =
    place.lat != null && place.lon != null ? place.lat + "," + place.lon : place.address || place.name;
  if (!destination) return "";
  const url = new URL("https://www.google.com/maps/dir/");
  url.search = new URLSearchParams({ api: "1", destination }).toString();
  return (
    <a
      className="button"
      target="_blank"
      rel="noopener noreferrer"
      title={tr("Abrir indicaciones en Google Maps")}
      href={url.href}
    >
      {label}
    </a>
  );
}
function dayRoutePoints() {
  const bookings = workspace.mine
    ? currentTrip().bookings.filter((b) => b.travelers.includes(currentTrip().me))
    : currentTrip().bookings;
  const ideas = (
    workspace.mine ? currentTrip().ideas.filter((i) => i.owner === currentTrip().me) : currentTrip().ideas
  ).map((i) => ({ key: "idea/" + i.id, type: "Idea", name: i.name, day: i.day, lat: i.lat, lon: i.lon }));
  const revisions = new Map(bookings.map((b) => [b.id, b.revision]));
  return [
    ...TripAtlas.bookingStops(bookings, currentTrip().places).map((p) => ({
      ...p,
      revision: revisions.get(p.booking || ""),
    })),
    ...ideas,
  ];
}
export function dayRouteDialog() {
  const endpoint = route("/day-route/driving");
  const driving: Driving | null =
    currentTrip().routingAvailable && me().role !== "viewer"
      ? (day, stops) =>
          api<Directions>(endpoint, {
            day,
            stops: stops.map(({ key, lat, lon, revision }) => ({ key, lat, lon, revision })),
          })
      : null;
  modal(
    tr("Ordenar paradas"),
    <div id="day-route">
      <DayRoute
        initialDay={workspace.planDay}
        points={dayRoutePoints()}
        connections={currentTrip().connections}
        driving={driving}
      />
    </div>
  );
}
export function canOrderStops() {
  const sameDay = new Set<string>();
  return dayRoutePoints().some((p) => {
    if (p.lat == null || p.lon == null || (workspace.planDay && p.day !== workspace.planDay)) return false;
    if (sameDay.has(p.day)) return true;
    sameDay.add(p.day);
    return false;
  });
}
function shortcutLabel(stop: Marker) {
  return tr("En el mapa · {n} · {name}", { n: stop.number, name: stop.name });
}
export function stopShortcut(stop: Marker) {
  if (stop?.number == null) return "";
  const label = shortcutLabel(stop);
  return (
    <button
      type="button"
      className="map-shortcut"
      onClick={(event) => void centerMapStop(event.currentTarget.dataset.stop!, false)}
      data-stop={stop.key}
      id={`jump-stop-${stop.booking || stop.key}`}
      aria-label={label}
      title={label}
    >
      <span>{stop.number}</span>
    </button>
  );
}
// The first pin is previewed automatically. Only an explicit selection
// should take precedence over a missing point when placing a stop.
function chooseMapStop(key:string){
  workspace.chosenStop=key;
  selectMapStop(key);
}
function selectMapStop(key: string) {
  const stop = workspace.visibleStops.find((s) => s.key === key && s.number !== null);
  workspace.selectedStop = stop?.key || "";
  const preview = document.querySelector<HTMLElement>(".map-preview");
  if (preview) preview.hidden = !stop;
  if (preview && stop) {
    const index = preview.querySelector(".tp-step-index");
    if (index) {
      const located = workspace.visibleStops.filter((s) => s.number !== null);
      index.textContent = String(located.findIndex((s) => s.key === stop.key) + 1) + " / " + located.length;
    }
    const facts = [shortDate(stop.day, true), stop.hour, stop.type].filter(Boolean).join(" · ");
    const status = ensure(preview.querySelector<HTMLElement>('[role="status"]'));
    const signature = JSON.stringify([
      stop.key,
      stop.number,
      stop.name,
      facts,
      stop.suggested,
      stop.editable,
      me().role,
    ]);
    if (status.dataset.key !== signature) {
      status.dataset.key = signature;
      renderInto(
        status,
        <>
          <strong>
            {stop.number}. {stop.name}
          </strong>
          <small>{facts}</small>
          {stop.suggested && (
            <small className="suggestion-note">
              {tr("Referencia aproximada")} · {stop.suggested}
            </small>
          )}
          {stop.booking && (
            <Action
              action="detail"
              id={stop.booking}
              symbol="arrow"
              className="text-btn tp-pin-detail"
              label={tr("Ver reserva")}
            />
          )}
          {stop.editable && me().role !== "viewer" && (
            <Action
              action="edit-place"
              id={stop.editKey || stop.key}
              className="text-btn map-edit"
              label={tr("Ajustar en el mapa")}
              symbol="pin"
            />
          )}
        </>
      );
    }
  }
  for (const item of document.querySelectorAll<HTMLButtonElement>(".map-pin")) {
    item.setAttribute("aria-pressed", String(item.dataset.point === String(stop?.number)));
  }
  for (const item of document.querySelectorAll<HTMLElement>("[data-agenda-key]")) {
    const match = item.dataset.agendaKey === (stop?.booking || stop?.key);
    item.classList.toggle("on-map", match);
    if (match && stop) {
      const shortcut = item.querySelector<HTMLButtonElement>(".map-shortcut");
      if (shortcut && shortcut.dataset.stop !== stop.key) {
        shortcut.dataset.stop = stop.key;
        shortcut.setAttribute("aria-label", shortcutLabel(stop));
        shortcut.title = shortcutLabel(stop);
        ensure(shortcut.querySelector<HTMLElement>("span")).textContent = String(stop.number);
      }
    }
  }
  for (const item of document.querySelectorAll<HTMLElement>("[data-stop-key]")) {
    item.classList.toggle("on-map", item.dataset.stopKey === workspace.selectedStop);
  }
}
function positionPinNames(canvas: HTMLCanvasElement, labels: Pin[]) {
  // Medir una sola vez después de insertar los botones. Si no cabe el nombre,
  // la ficha y el índice lo conservan íntegro, también con texto ampliado.
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const captions = ensure(canvas.nextElementSibling).querySelectorAll<HTMLElement>(".map-caption");
  for (const caption of captions) {
    caption.hidden = false;
    caption.style.maxWidth = "";
  }
  const sizes = Array.from(captions, (node) => [node.offsetWidth, node.offsetHeight]);
  const occupied = labels.map(({ cx, cy }) => [cx - 22, cy - 22, cx + 22, cy + 22]);
  // Nearby stops (e.g. a hotel and a pier) can share a place name.
  // Keep both controls, but give a repeated label to the selected stop first.
  const placed = new Map<string, number[][]>();
  const indices = labels.map((_, i) => i);
  indices.sort(
    (a, b) => Number(labels[b].key === workspace.selectedStop) - Number(labels[a].key === workspace.selectedStop)
  );
  indices.forEach((index) => {
    const { cx, cy } = labels[index];
    const [width, height] = sizes[index];
    const node = captions[index];
    const name = node.textContent || "";
    const near = placed.get(name) || [];
    if (near.some(([x, y]) => Math.hypot(x - cx, y - cy) < 130)) {
      node.hidden = true;
      return;
    }
    const positions = [
      [cx + 23, cy - height / 2],
      [cx - width - 23, cy - height / 2],
      [cx - width / 2, cy + 23],
      [cx - width / 2, cy - height - 23],
    ];
    const position = positions.find(
      ([x, y]) =>
        x >= 5 &&
        y >= 5 &&
        x + width <= w - 5 &&
        y + height <= h - 5 &&
        occupied.every(
          ([left, top, right, bottom]) => x >= right || y >= bottom || x + width <= left || y + height <= top
        )
    );
    if (!position) {
      node.hidden = true;
      return;
    }
    near.push([cx, cy]);
    placed.set(name, near);
    const [x, y] = position;
    node.style.left = x + "px";
    node.style.top = y + "px";
    node.style.maxWidth = width + 0.5 + "px";
    occupied.push([x - 2, y - 2, x + width + 2, y + height + 2]);
  });
}
function renderPins(canvas: HTMLCanvasElement, labels: Pin[], stops: Marker[]) {
  const container = ensure(canvas.nextElementSibling);
  const active = container.contains(document.activeElement) && document.activeElement?.id;
  const names = new Map<number, Set<string>>();
  for (const stop of stops) {
    if (stop.number === null) continue;
    if (!names.has(stop.number)) names.set(stop.number, new Set());
    names.get(stop.number)!.add(stop.name);
  }
  // En una vista muy densa, el índice deja accesibles todos los puntos,
  // incluidos los que no caben con una zona táctil de 44 píxeles.
  if (!workspace.focusStop && workspace.mapZoom <= 1 && labels.length < names.size) {
    ensure(document.querySelector<HTMLDetailsElement>(".map-index")).open = true;
  }
  // El orden de tabulación sigue la numeración, aunque el algoritmo de
  // colocación haya reservado primero la zona del punto seleccionado.
  labels.sort((a, b) => a.number - b.number);
  renderInto(
    container,
    labels.map(({ cx, cy, key, number }) => {
      const id = "atlas-" + key;
      const places = [...names.get(number)!];
      const title = number + ". " + places.join(" · ");
      // Si dos tramos comparten punto, preferir la variante que lo concreta
      // (p. ej. la terminal cuando uno solo indica la ciudad).
      const titleName = places.find((name) => name.length > places[0].length && name.includes(places[0])) || places[0];
      return (
        <Fragment key={key}>
          <button
            id={id}
            type="button"
            className="map-pin"
            data-point={number}
            title={title}
            aria-label={title}
            style={{ left: cx, top: cy }}
            onClick={() => chooseMapStop(key)}
          >
            <span>{number}</span>
          </button>
          <label className="map-caption" htmlFor={id}>
            {titleName}
          </label>
        </Fragment>
      );
    })
  );
  positionPinNames(canvas, labels);
  if (active)
    (document.getElementById(active) || document.getElementById("map-index-label"))?.focus({
      preventScroll: true,
    });
}
export async function centerMapStop(key: string, zoom = true) {
  if (!workspace.visibleStops.some((stop) => stop.key === key && stop.number !== null)) return;
  workspace.focusStop = zoom ? key : "";
  workspace.chosenStop = key;
  workspace.selectedStop = key;
  if (!workspace.streetMode) workspace.mapZoom = zoom ? 3 : 1;
  if (narrowMap.matches && !workspace.mapOpen) {
    workspace.mapOpen = true;
    render();
  } else if (workspace.streetMode) {
    TripStreets.focus(key);
    selectMapStop(key);
  } else {
    await drawMap();
  }
  if (zoom && workspace.selectedStop === key && workspace.tab === "Viaje") {
    const panel = document.querySelector<HTMLElement>(".map-panel");
    panel?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: "start" });
  }
}
export function fitMapStops() {
  workspace.focusStop = "";
  workspace.mapZoom = 1;
  if (workspace.streetMode) {
    TripStreets.fit();
  } else return drawMap();
}
export async function drawMap() {
  const holder = document.querySelector<HTMLElement>("#street-holder");
  if (holder && navigator.onLine && workspace.streetMode && workspace.trip?.streetMap) {
    selectMapStop(workspace.selectedStop);
    await TripStreets.draw(holder, workspace.visibleStops, currentTrip().streetMap, chooseMapStop, mapClick);
    return;
  }
  TripStreets.close();
  const canvas = document.querySelector<HTMLCanvasElement>("#trip-map");
  if (!canvas) {
    // The mobile list replaces the map. Restore the selected stop and its
    // shortcut even when the canvas has just been unmounted.
    if (workspace.tab === "Viaje") selectMapStop(workspace.selectedStop);
    return;
  }
  const stops = workspace.visibleStops;
  // Con la cartografía ya en memoria, pinta de forma síncrona para que
  // renderKeepingFocus pueda devolver el foco al marcador seleccionado.
  if (!cachedLand) {
    selectMapStop(workspace.selectedStop);
    await landData().catch(() => undefined);
  }
  if (canvas.isConnected) {
    ensure(document.querySelector<HTMLElement>("#map-status")).textContent = cachedLand
      ? tr("Cartografía de Natural Earth · líneas entre paradas")
      : tr("Fondo cartográfico no disponible. Las paradas conservan su posición.");
    const focus = stops.find((s): s is Located => s.number !== null && s.key === workspace.focusStop);
    const labels = TripAtlas.draw(canvas, stops, cachedLand || [], {
      focus,
      zoom: workspace.mapZoom,
      dark: document.documentElement.dataset.theme
        ? document.documentElement.dataset.theme === "dark"
        : darkMap.matches,
      interactive: true,
      selected: stops.find((s): s is Located => s.number !== null && s.key === workspace.selectedStop),
    });
    renderPins(canvas, labels, stops);
    selectMapStop(workspace.selectedStop);
  }
}
