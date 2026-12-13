"use strict";
{
  // La copia sin conexión no carga i18n.js en español: allí los textos quedan tal cual.
  // atlas.js etiqueta las escalas con el mismo tr, así que la comparación vale en ambos idiomas.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text, values) => values
    ? text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m)) : text;
  const data = JSON.parse(document.querySelector("#map-data").textContent);
  const land = TripAtlas.prepare(
    JSON.parse(document.querySelector("#map-land").textContent),
  );
  const stops = TripAtlas.bookingStops(data.bookings, data.places);
  const select = document.querySelector("#offline-day");
  const table = document.querySelector("#offline-stops"),
    canvas = document.querySelector("#offline-map");
  function paint() {
    const visible = TripAtlas.markers(
      TripAtlas.stopsOnDay(stops, select.value),
    );
    table.replaceChildren();
    for (const p of visible) {
      const li = document.createElement("li");
      li.textContent = [
        p.number === null ? tr("Sin coordenadas") : String(p.number),
        p.day,
        p.hour,
        p.type === tr("Escala") || p.type === tr("Cierre de equipaje") ? p.type : "",
        p.name,
      ].filter(Boolean).join(" · ");
      table.append(li);
    }
    canvas.hidden = !visible.some((p) => p.number !== null);
    if (!canvas.hidden) TripAtlas.draw(canvas, visible, land);
  }
  select.addEventListener("change", paint);
  globalThis.addEventListener("resize", paint);
  paint();
}
