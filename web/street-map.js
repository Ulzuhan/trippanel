"use strict";

const TripStreets = (() => {
  let library, map, pins, points = [], signature = "", status = "";

  function loadLibrary() {
    if (!library) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = "/vendor/leaflet/leaflet.css";
      const styles = new Promise((resolve, reject) => {
        css.onload = resolve;
        css.onerror = reject;
      });
      document.head.append(css);
      library = Promise.all([styles, import("/vendor/leaflet/leaflet.js")])
        .then(() => globalThis.L).catch((error) => {
          css.remove();
          library = null;
          throw error;
        });
    }
    return library;
  }

  function setStatus(message) {
    status = message;
    const label = document.querySelector("#street-status");
    if (label) label.textContent = message;
  }
  function close() {
    if (map) map.remove();
    map = pins = null;
    points = [];
    signature = status = "";
  }
  function fit() {
    if (map && points.length) {
      map.fitBounds(points.map((p) => p.coords), {
        padding: [24, 24],
        maxZoom: 15,
        animate: false,
      });
    }
  }
  function focus(key) {
    const point = points.find((p) => p.key === key);
    if (map && point) {
      map.setView(point.coords, Math.max(15, map.getZoom()), {
        animate: false,
      });
    }
  }

  async function draw(holder, stops, provider) {
    let L;
    try {
      L = await loadLibrary();
    } catch {
      if (holder.isConnected) {
        setStatus(
          tr("No se pudo abrir el mapa de calles. Puedes volver al mapa sin conexión."),
        );
      }
      return;
    }
    if (!holder.isConnected) return;
    if (!map) {
      const element = document.createElement("div");
      element.className = "trip-map";
      element.setAttribute(
        "aria-label",
        tr("Mapa de calles con las paradas de esta vista"),
      );
      element.setAttribute("role", "region");
      holder.append(element);
      map = L.map(element, {
        zoomControl: true,
        scrollWheelZoom: false,
        zoomAnimation: false,
      });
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
        attribution: provider.host === "tile.openstreetmap.org"
          ? credits
          : credits + ' · <a target="_blank" rel="noreferrer" href="' +
            esc(provider.origin) + '">' + esc(provider.host) + "</a>",
      });
      layer.on("loading", () => setStatus(""));
      layer.on(
        "tileerror",
        () =>
          setStatus(
            tr("Faltan calles por cargar. Puedes volver al mapa sin conexión."),
          ),
      );
      layer.addTo(map);
    } else {
      if (map.getContainer().parentNode !== holder) {
        holder.replaceChildren(map.getContainer());
      }
      map.invalidateSize({ pan: false, animate: false });
      setStatus(status);
    }

    const located = stops.filter((s) => s.number !== null);
    const next = JSON.stringify(
      located.map((s) => [s.key, s.number, s.lat, s.lon, s.name]),
    );
    if (signature === next) return;
    signature = next;
    pins.clearLayers();
    const { west } = TripAtlas.longitudeSpan(located);
    points = located.map((s) => ({
      ...s,
      coords: [s.lat, west + (s.lon - west + 360) % 360],
    }));
    const groups = new Map();
    for (const point of points) {
      if (!groups.has(point.number)) {
        groups.set(point.number, { point, names: new Set() });
      }
      groups.get(point.number).names.add(point.name);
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
        .bindPopup(popup).addTo(pins);
    }
    fit();
  }
  return { draw, close, fit, focus };
})();
