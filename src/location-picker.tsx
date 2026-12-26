import * as L from "leaflet";
import { useEffect, useRef, useState } from "react";
import { currentTrip, dialog, workspace } from "./workspace";
import { tr } from "./i18n";
import { landData } from "./map";
import { paintLand, type Land } from "./atlas";
import { providerCredit } from "./street-map";
import { Icon } from "./ui";
import { CatalogCredits, PlaceSearch, PlaceChoices, exactPlaces, places, type LocalPlace } from "./places";
import type { Position } from "./model";

const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
const round = (v: number) => String(Number(v.toFixed(6)));
const at = ({ lat, lon }: Position): L.LatLngTuple => [lat, lon];

// Leaflet handles drag, pinch and zoom. The default layer only uses local data.
class LandTiles extends L.GridLayer {
  constructor(private land: Land) {
    super({
      noWrap: false,
      bounds: [
        [-90, -180],
        [90, 180],
      ],
      keepBuffer: 1,
    });
  }
  createTile(coords: L.Coords) {
    const tile = document.createElement("canvas");
    const size = this.getTileSize().x;
    const degrees = 180 / 2 ** coords.z;
    paintLand(
      tile,
      this.land,
      {
        lat: 90 - (coords.y + 0.5) * degrees,
        lon: (coords.x + 0.5) * degrees - 180,
        scale: size / degrees,
        aspect: 1,
      },
      size,
      size,
      true,
      document.documentElement.dataset.theme === "dark"
    );
    return tile;
  }
}

function localLabels(map: L.Map, list: LocalPlace[], onPick: (point: LocalPlace) => void) {
  const group = L.layerGroup().addTo(map);
  const update = () => {
    group.clearLayers();
    const bounds = map.getBounds();
    const center = map.getCenter().lng;
    const occupied: L.Bounds[] = [];
    for (const p of list) {
      if ((p.kind !== "city" && map.getZoom() < 6) || p.lat < bounds.getSouth() || p.lat > bounds.getNorth()) continue;
      const pos: L.LatLngTuple = [p.lat, p.lon + 360 * Math.round((center - p.lon) / 360)];
      if (!bounds.contains(pos)) continue;
      const point = map.latLngToContainerPoint(pos);
      const text = p.kind === "airport" ? p.code : p.name;
      const area = L.bounds(point.subtract([6, 12]), point.add([Math.min(text.length * 7 + 22, 135), 12]));
      if (occupied.some((other) => other.intersects(area))) continue;
      const label = document.createElement("span");
      label.textContent = text;
      L.marker(pos, {
        icon: L.divIcon({ html: label, className: "land-label " + p.kind, iconSize: [1, 1] }),
        interactive: true,
        keyboard: false,
        bubblingMouseEvents: false,
      })
        .on("click", () => onPick(p))
        .addTo(group);
      occupied.push(area);
      if (occupied.length > 45) break;
    }
  };
  map.on("moveend", update);
  update();
}

interface PointProps {
  initial?: Partial<Position> & { suggested?: string };
  idea?: boolean;
  lookup?: { name: string; kind: string };
  showMap?: boolean;
  onValidity?: (valid: boolean) => void;
}
export function LocationPicker({ initial, idea = false, showMap = false, onValidity, lookup }: PointProps) {
  const [lat, setLat] = useState(initial?.lat == null ? "" : round(initial.lat));
  const [lon, setLon] = useState(initial?.lon == null ? "" : round(initial.lon));
  const [label, setLabel] = useState(
    initial?.suggested ? tr("Referencia aproximada") + " · " + initial.suggested : "",
  );
  const provider = currentTrip().streetMap;
  const [online, network] = useState(navigator.onLine);
  const [street, setStreet] = useState(navigator.onLine && !!provider && workspace.streetMode);
  const [status, setStatus] = useState("");
  const [enabled, setEnabled] = useState(showMap || !idea || initial?.lat != null);
  const host = useRef<HTMLDivElement>(null);
  const leaflet = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const current = useRef<Position | null>(null);
  const center = useRef<Position | null>(null);
  const zoom = useRef<number | null>(null);
  const valid = lat !== "" && lon !== "" && Math.abs(+lat) <= 90 && Math.abs(+lon) <= 180;
  useEffect(
    () => onValidity?.(valid || (!lat && !lon && initial?.lat != null)),
    [valid, lat, lon, initial?.lat, onValidity]
  );
  current.current = valid ? { lat: +lat, lon: +lon } : null;
  function pick(point: Position, name = "", recenter = false) {
    setLat(round(point.lat));
    setLon(round(wrap(point.lon)));
    setLabel(name);
    if (recenter && leaflet.current) leaflet.current.setView(at(point), street ? 14 : 9);
  }
  function choosePlace(p: LocalPlace) {
    pick(p, p.name, true);
    if (idea) {
      const field = dialog.querySelector<HTMLInputElement>('input[name="name"]');
      if (field && !field.value.trim()) field.value = p.name;
    }
  }
  function updatePin() {
    const map = leaflet.current;
    if (!map) return;
    marker.current?.remove();
    marker.current = null;
    const point = current.current;
    if (!point) return;
    const lng = point.lon + 360 * Math.round((map.getCenter().lng - point.lon) / 360);
    const pin = L.marker([point.lat, lng], {
      draggable: true,
      alt: tr("Punto elegido"),
      keyboard: true,
      title: tr("Punto elegido"),
      icon: L.divIcon({ className: "chosen-pin", html: "<span></span>", iconSize: [32, 40], iconAnchor: [16, 39] }),
    }).addTo(map);
    pin.on("dragend", () => {
      const v = pin.getLatLng();
      pick({ lat: v.lat, lon: v.lng });
    });
    marker.current = pin;
  }
  useEffect(() => {
    updatePin();
  }, [lat, lon]);
  useEffect(() => {
    const el = host.current;
    if (!enabled || !el) return;
    let disposed = false;
    const start = current.current || center.current;
    const nearby = workspace.visibleStops.find((s) => s.lat != null && s.lon != null);
    const fallback: L.LatLngTuple = nearby ? [nearby.lat!, nearby.lon!] : [23, 12];
    const map = L.map(el, {
      crs: street ? L.CRS.EPSG3857 : L.CRS.EPSG4326,
      zoomControl: false,
      scrollWheelZoom: false,
      minZoom: 1,
      maxZoom: street ? 19 : 14,
      zoomAnimation: false,
      attributionControl: street,
      maxBounds: [
        [-90, -100000],
        [90, 100000],
      ],
      trackResize: false,
      worldCopyJump: true,
    });
    leaflet.current = map;
    map.setView(start ? at(start) : fallback, zoom.current ?? (start ? (street ? 15 : 9) : nearby ? 6 : 1));
    L.control.zoom({ zoomInTitle: tr("Acercar"), zoomOutTitle: tr("Alejar") }).addTo(map);
    map.on("click", (event) => {
      const { lat, lng } = event.latlng;
      if (Math.abs(lat) <= 90) pick({ lat, lon: lng });
    });
    map.on("moveend", () => {
      const c = map.getCenter();
      center.current = { lat: c.lat, lon: wrap(c.lng) };
      zoom.current = map.getZoom();
    });
    setStatus("");
    if (street && provider) {
      L.tileLayer(provider.tiles, {
        maxZoom: 19,
        keepBuffer: 0,
        updateWhenIdle: true,
        updateWhenZooming: false,
        referrerPolicy: "strict-origin",
        crossOrigin: "anonymous",
        attribution:
          '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a>' +
          providerCredit(provider),
      })
        .on("tileerror", () => {
          if (!disposed) setStatus(tr("Faltan calles por cargar. Puedes volver al mapa sin conexión."));
        })
        .addTo(map);
    } else {
      landData()
        .then((data) => {
          if (!disposed) new LandTiles(data).addTo(map);
        })
        .catch(() => {
          if (!disposed) setStatus(tr("Fondo cartográfico no disponible. Las paradas conservan su posición."));
        });
      places()
        .then((list) => {
          if (disposed) return;
          // Frame ambiguous local matches without marking any of them as
          // selected. A pin, drag or other deliberate movement always wins.
          if (lookup && !start && !current.current && !center.current) {
            const choices = exactPlaces(list, lookup);
            if (choices.length > 1)
              map.fitBounds(choices.map(at), { padding: [32, 32], maxZoom: 9, animate: false });
          }
          localLabels(map, list, choosePlace);
        })
        .catch(() => {});
    }
    updatePin();
    const size = new ResizeObserver(() => {
      if (!disposed && el.clientWidth) map.invalidateSize({ pan: false });
    });
    size.observe(el);
    function connection() {
      network(navigator.onLine);
      if (!navigator.onLine && street) {
        zoom.current = current.current ? 9 : Math.min(map.getZoom(), 8);
        setStreet(false);
      }
    }
    connection();
    window.addEventListener("online", connection);
    window.addEventListener("offline", connection);
    // TripPanel can replace the whole dialog body without an intermediate React render.
    const replaced = new MutationObserver(() => {
      if (!el.isConnected) dispose();
    });
    replaced.observe(dialog, { childList: true });
    function dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("online", connection);
      window.removeEventListener("offline", connection);
      size.disconnect();
      replaced.disconnect();
      dialog.removeEventListener("close", dispose);
      map.remove();
      leaflet.current = null;
      marker.current = null;
    }
    dialog.addEventListener("close", dispose);
    return dispose;
  }, [enabled, street]);

  const editor = (
    <>
      {enabled && (
        <>
          <PlaceSearch label={tr("Buscar lugar")} onPick={choosePlace} />
          {lookup && !lat && !lon && <PlaceChoices {...lookup} pick={choosePlace} />}
          <div className="pick-area">
            <div
              className="pick-map"
              role="region"
              aria-label={tr("Elegir punto en el mapa")}
              ref={host}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.target === host.current && leaflet.current) {
                  event.preventDefault();
                  const c = leaflet.current.getCenter();
                  pick({ lat: c.lat, lon: c.lng });
                }
              }}
            />
            <button
              type="button"
              className="use-center"
              onClick={() => {
                const c = leaflet.current?.getCenter();
                if (c) pick({ lat: c.lat, lon: c.lng });
              }}
            >
              <Icon name="pin" />
              {tr("Usar el centro")}
            </button>
          </div>
          <div className="point-summary">
            <span role="status">
              {label || (valid ? tr("Punto elegido") : tr("Toca el mapa para marcar el punto."))}
            </span>
            {(lat || lon) && (
              <button
                className="text-btn"
                type="button"
                onClick={() => {
                  setLat("");
                  setLon("");
                  setLabel("");
                }}
              >
                {tr("Quitar punto")}
              </button>
            )}
          </div>
          {status && <small role="status">{status}</small>}
          {provider && !online && (
            <small role="status">{tr("Sin conexión. Se muestra el mapa de referencia.")}</small>
          )}
          {provider && online && (
            <div className="street-opt">
              <button
                className="text-btn"
                type="button"
                onClick={() => {
                  if (current.current) zoom.current = street ? 9 : 15;
                  setStreet(navigator.onLine && !street);
                }}
              >
                {street ? tr("Volver al mapa sin conexión") : tr("Mostrar calles")}
              </button>
              {!street && (
                <small>
                  {tr("Al abrirlo, {host} recibe tu IP y la zona visible del mapa.", { host: provider.host })}
                </small>
              )}
            </div>
          )}
        </>
      )}
      <details className="coords">
        <summary>{tr("Editar coordenadas")}</summary>
        <div className="form-grid">
          <label>
            {tr("Latitud")}
            <input
              name="lat"
              type="number"
              value={lat}
              min="-90"
              max="90"
              step="any"
              onChange={(e) => {
                setLat(e.target.value);
                setLabel("");
              }}
            />
          </label>
          <label>
            {tr("Longitud")}
            <input
              name="lon"
              type="number"
              value={lon}
              min="-180"
              max="180"
              step="any"
              onChange={(e) => {
                setLon(e.target.value);
                setLabel("");
              }}
            />
          </label>
        </div>
        <button
          type="button"
          className="text-btn"
          disabled={!valid}
          onClick={() => {
            if (current.current) pick(current.current, "", true);
          }}
        >
          {tr("Centrar")}
        </button>
      </details>
      <CatalogCredits />
    </>
  );
  return idea ? (
    <details className="full point-editor options" open={enabled} onToggle={(e) => setEnabled(e.currentTarget.open)}>
      <summary>{tr("Añadir ubicación al mapa")}</summary>
      {editor}
    </details>
  ) : (
    <div className="full point-editor">{editor}</div>
  );
}
