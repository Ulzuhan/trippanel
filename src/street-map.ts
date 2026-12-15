import * as L from "leaflet";
import { tr } from "./i18n";
import { longitudeSpan } from "./atlas";
import type { Located, Marker, StreetProvider } from "./model";
type Point = Located & { coords: L.LatLngTuple };
let map: L.Map | null,
  pins: L.LayerGroup | null,
  points: Point[] = [],
  signature = "",
  status = "";
function setStatus(message: string) {
  status = message;
  const label = document.querySelector("#street-status");
  if (label) label.textContent = message;
}
export function close() {
  if (map) map.remove();
  map = pins = null;
  points = [];
  signature = status = "";
}
export function fit() {
  if (map && points.length) {
    map.fitBounds(
      points.map((p) => p.coords),
      {
        padding: [24, 24],
        maxZoom: 15,
        animate: false,
      }
    );
  }
}
export function focus(key: string) {
  const point = points.find((p) => p.key === key);
  if (map && point) {
    map.setView(point.coords, Math.max(15, map.getZoom()), {
      animate: false,
    });
  }
}

export function draw(
  holder: HTMLElement,
  stops: Marker[],
  provider: StreetProvider,
  onSelect: (key: string) => void,
  onPoint: (point: { lat: number; lon: number }) => void
) {
  if (!holder.isConnected) return;
  if (!map) {
    const element = document.createElement("div");
    element.className = "trip-map";
    element.setAttribute("aria-label", tr("Mapa de calles con las paradas de esta vista"));
    element.setAttribute("role", "region");
    holder.append(element);
    map = L.map(element, {
      zoomControl: true,
      scrollWheelZoom: false,
      zoomAnimation: false,
    });
    map.on("click", (e) => onPoint({ lat: e.latlng.lat, lon: e.latlng.wrap().lng }));
    pins = L.layerGroup().addTo(map);
    const credits =
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>';
    const layer = L.tileLayer(provider.tiles, {
      maxZoom: 19,
      keepBuffer: 0,
      updateWhenIdle: true,
      updateWhenZooming: false,
      referrerPolicy: "strict-origin",
      crossOrigin: "anonymous",
      attribution: credits + providerCredit(provider),
    });
    layer.on("loading", () => setStatus(""));
    layer.on("tileerror", () => setStatus(tr("Faltan calles por cargar. Puedes volver al mapa sin conexión.")));
    layer.addTo(map);
  } else {
    if (map.getContainer().parentNode !== holder) {
      holder.replaceChildren(map.getContainer());
    }
    map.invalidateSize({ pan: false, animate: false });
    setStatus(status);
  }

  const located = stops.filter((s) => s.number !== null);
  const next = JSON.stringify(located.map((s) => [s.key, s.number, s.lat, s.lon, s.name]));
  if (signature === next) return;
  signature = next;
  if (!pins) return;
  pins.clearLayers();
  const { west } = longitudeSpan(located);
  points = located.map((s) => ({
    ...s,
    coords: [s.lat, west + ((s.lon - west + 360) % 360)],
  }));
  const groups = new Map<number, { point: Point; names: Set<string> }>();
  for (const point of points) {
    if (!groups.has(point.number)) {
      groups.set(point.number, { point, names: new Set() });
    }
    groups.get(point.number)!.names.add(point.name);
  }
  for (const { point, names } of groups.values()) {
    const label = point.number + ". " + [...names].join(" · ");
    const popup = document.createElement("span");
    popup.textContent = label;
    const icon = L.divIcon({
      className: "street-pin",
      html: String(point.number),
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
    L.marker(point.coords, { icon, title: label, alt: label })
      .on("click", () => onSelect?.(point.key))
      .bindPopup(popup)
      .addTo(pins);
  }
  fit();
}
// Leaflet accepts its attribution as markup. Serialize only a local,
// sanitized anchor, with a text node for the operator's host.
export function providerCredit(provider: StreetProvider) {
  if (provider.host === "tile.openstreetmap.org") return "";
  const link = document.createElement("a");
  const url = new URL(provider.origin);
  if (url.protocol !== "https:") return "";
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = provider.host;
  return " · " + link.outerHTML;
}
