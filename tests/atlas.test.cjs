const { test } = require("node:test");
const assert = require("node:assert/strict");
const atlas = require("../src/atlas.ts");
test("Asigna una llegada nocturna a su día y conserva coordenadas cero", () => {
  const booking = {
    id: "boat",
    kind: "ferry",
    from: "Puerto",
    to: "Isla",
    date: "2027-02-06",
    depart: "23:50",
    arrive: "00:30",
    arriveDate: "2027-02-07",
  };
  const stops = atlas.bookingStops([booking], {
    boat: { from: { lat: 0, lon: 0 } },
  });
  assert.equal(stops[0].day, "2027-02-06");
  assert.equal(stops[1].day, "2027-02-07");
  assert.equal(stops[0].lat, 0);
  assert.equal(stops[1].lat, null);
  assert.equal(atlas.markers(stops)[1].number, null);
});
test("El cierre de la víspera comparte el punto de salida en el mapa", () => {
  const flight = { id: "red-eye", kind: "flight", from: "Madrid", to: "Roma", date: "2027-02-07",
    depart: "00:15", bagDropCloses: "23:25", bagDropDate: "2027-02-06" };
  const stops = atlas.bookingStops([flight], { "red-eye": { from: { lat: 40, lon: -3 } } });
  const [cutoff] = atlas.stopsOnDay(stops, "2027-02-06");
  assert.equal(cutoff.type, "Cierre de equipaje");
  assert.equal(cutoff.editKey, "red-eye/from");
  assert.equal(cutoff.hour, "23:25");
  assert.equal(cutoff.lat, stops[1].lat);
  assert.equal(cutoff.lon, stops[1].lon);
});
test("Una actividad nocturna termina en el mismo punto al día siguiente", () => {
  const activity = { id: "tour", kind: "activity", location: "Observatorio", date: "2027-02-08", depart: "23:00",
    arriveDate: "2027-02-09", arrive: "01:15", private: { address: "Puerta 4" } };
  const stops = atlas.bookingStops([activity], { tour: { location: { lat: 10, lon: 124 } } });
  assert.deepEqual(Array.from(stops, s => [s.type, s.day, s.hour]), [
    ["Actividad", "2027-02-08", "23:00"], ["Fin", "2027-02-09", "01:15"] ]);
  assert.equal(stops[0].address, "Puerta 4");
  assert.equal(stops[1].editable, false);
  assert.equal(atlas.markers(stops)[1].number, atlas.markers(stops)[0].number);
});
test("El alquiler tiene dos oficinas con fecha y coordenadas independientes", () => {
  const car = { id: "vale", kind: "car", from: "Terminal", to: "Muelle", date: "2027-02-07",
    depart: "09:00", arrive: "17:30", arriveDate: "2027-02-10", private: { returnInstructions: "Puerta privada" } };
  const stops = atlas.bookingStops([car], { vale: { from: { lat: 10, lon: 123 }, to: { lat: 11, lon: 124 } } });
  assert.deepEqual(Array.from(stops, s => [s.type, s.day, s.name, s.hour, s.lon]), [
    ["Recogida", "2027-02-07", "Terminal", "09:00", 123], ["Devolución", "2027-02-10", "Muelle", "17:30", 124] ]);
  assert.equal(JSON.stringify(stops).includes("Puerta privada"), false);
});
test("Agrupa marcadores y encuadra un viaje que cruza el antimeridiano", () => {
  const plotted = [];
  const lines = [];
  const context = new Proxy({
    arc(x, y) {
      plotted.push([x, y]);
    },
    lineTo(x, y) {
      lines.push([x, y]);
    },
  }, {
    get(obj, prop) {
      return obj[prop] || (() => {});
    },
  });
  const canvas = {
    dataset: {},
    getBoundingClientRect() {
      return { width: 340 };
    },
    getContext() {
      return context;
    },
  };
  const positions = [{ lat: 10, lon: 179.6, booking: "a", slot: "from" }, {
    lat: 10,
    lon: -179.5,
    booking: "a",
    slot: "to",
  }, { lat: 10, lon: 179.6, booking: "b", slot: "to" }];
  const markers = atlas.markers(positions);
  assert.equal(markers[2].number, markers[0].number);
  atlas.draw(canvas, markers, []);
  assert.equal(plotted.length, 2);
  assert.equal(canvas.dataset.status, "ready");
  for (const [x, y] of plotted) {
    assert.ok(x >= 15 && x <= 325);
    assert.ok(y >= 15 && y <= 225);
  }
  assert.ok(Math.abs(plotted[0][0] - plotted[1][0]) > 200);
  assert.ok(
    lines.some(([x, y]) =>
      Math.abs(x - plotted[1][0]) < .01 && Math.abs(y - plotted[1][1]) < .01
    ),
  );
});
test("El fondo de distribución contiene las islas de la demo", () => {
  const land = atlas.prepare(
    require("../web/land.json"),
  );
  assert.ok(land.length > 1000);
  const islands = land.filter((p) =>
    p.east > 123.8 && p.west < 124.1 && p.south < 10.4 && p.north > 10.1
  );
  assert.ok(islands.length > 0);
});

test("Sitúa la escala en puerto solo durante la estancia de los viajeros que continúan", () => {
  const first = { id: "a", kind: "cruise", from: "Cebú", to: "Coron", date: "2027-02-08",
    depart: "18:00", arriveDate: "2027-02-10", arrive: "07:00", portCall: { next: "b", date: "2027-02-12" } };
  const second = { id: "b", kind: "cruise", from: "Coron", to: "Manila", date: "2027-02-12", depart: "17:00" };
  const places = { a: { to: { lat: 12, lon: 120 } } };
  const stops = atlas.bookingStops([first, second], places);
  const [dock] = atlas.stopsOnDay(stops, "2027-02-11");
  assert.deepEqual([dock.name, dock.type, dock.lat, dock.lon, dock.editable], ["Coron", "Escala", 12, 120, false]);
  assert.equal(atlas.stopsOnDay(stops, "2027-02-09").length, 0);
  assert.equal(atlas.stopsOnDay(atlas.bookingStops([first], places), "2027-02-11").length, 0);
});

test("Iguala ±180° y los polos sin convertir valores ausentes o inválidos en puntos", () => {
  const points = [
    [0, -180], [0, 180], [90, -60], [90, 155], [-90, 155], [0, 0],
    [0, null], [null, 0], [91, 0], [0, -181], [NaN, 0], [0, Infinity],
  ].map(([lat, lon]) => ({ lat, lon }));
  assert.deepEqual(Array.from(atlas.markers(points), p => p.number),
    [1, 1, 2, 2, 3, 4, null, null, null, null, null, null]);
});

test("Una noche intermedia mantiene el alojamiento visible una vez y sin hora de entrada", () => {
  const hotel = { id: "hotel", kind: "stay", location: "Granada", date: "2028-02-28",
    checkIn: "15:00", checkOutDate: "2028-03-01" };
  const places = { hotel: { location: { lat: 37.17, lon: -3.59 } } };
  const stops = atlas.bookingStops([hotel], places);
  const middle = atlas.stopsOnDay(stops, "2028-02-29");
  assert.deepEqual(Array.from(middle, p => [p.name, p.day, p.hour, p.lat, p.lon]),
    [["Granada", "2028-02-29", "", 37.17, -3.59]]);
  assert.equal(atlas.stopsOnDay(stops, "2028-03-01").length, 1);
  assert.equal(atlas.stopsOnDay(stops, "2028-03-02").length, 0);
  assert.equal(atlas.bookingStops([], places).length, 0);
});

test("Las zonas táctiles del mapa caben sin pisarse y se prioriza la parada elegida", () => {
  const canvas = {
    dataset: {},
    getBoundingClientRect: () => ({ width: 238, height: 240 }),
    getContext: () => new Proxy({}, { get: () => () => {} }),
  };
  const stops = atlas.markers(Array.from({ length: 100 }, (_, i) =>
    ({ key: "stop" + i, lat: 43.26 + i / 100000, lon: -2.93 })));
  const selected = stops.at(-1);
  const labels = atlas.draw(canvas, stops, [], { interactive: true, selected, focus: selected });
  assert.equal(labels[0].key, selected.key);
  assert.equal(labels[0].cx, 119);
  assert.equal(labels[0].cy, 120);
  assert.ok(labels.length > 1 && labels.length < stops.length);
  labels.forEach(({ cx, cy }, index) => {
    assert.ok(cx >= 22 && cx <= 216 && cy >= 22 && cy <= 218);
    for (const label of labels.slice(0, index)) {
      assert.ok(Math.max(Math.abs(label.cx - cx), Math.abs(label.cy - cy)) >= 44);
    }
  });
});
