"use strict";
{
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
        p.number === null ? "Sin coordenadas" : String(p.number),
        p.day,
        p.hour,
        p.type === "Escala" ? p.type : "",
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
