const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  atZone,
  connectionInfo,
  connectionResult,
  dayBounds,
  dayDistance,
  duration,
  issuedBooking,
  normalized,
  minuteText,
  rangeText,
} = require("../src/timing.ts");

const utc = (stamp) => Date.parse(stamp + "Z") / 1000;
test("Un instante no cambia al abrir el itinerario en otro huso", () => {
  assert.equal(atZone(null, "Asia/Tokyo"), null);
  assert.equal(atZone(undefined, "Europe/Madrid"), null);
  assert.equal(atZone(0, "Atlantic/Missing"), null);
  assert.deepEqual(atZone(0, "UTC"), { day: "1970-01-01", clock: "00:00", zone: "UTC", offset: "UTC" });
  const i = utc("2027-02-08T15:00:00");
  assert.equal(atZone(i, "Asia/Manila").day, "2027-02-08");
  assert.equal(atZone(i, "Asia/Tokyo").day, "2027-02-09");
  assert.equal(atZone(i, "Asia/Tokyo").clock, "00:00");
  assert.equal(atZone(i, "Asia/Kathmandu").clock, "20:45");
  const repeated = ["00", "01"].map((h) => atZone(utc("2027-10-31T" + h + ":30:00"), "Europe/Madrid"));
  assert.deepEqual(
    repeated.map((t) => t.clock),
    ["02:30", "02:30"],
  );
  assert.deepEqual(
    repeated.map((t) => t.offset),
    ["UTC+2", "UTC+1"],
  );
});

test("El viaje incluye cierre el día anterior, llegadas, noches y años bisiestos", () => {
  const bounds = dayBounds({
    date: "2028-02-29",
    bookings: [
      { date: "2028-02-29", bagDropDate: "2028-02-28", arriveDate: "2028-03-01" },
      { date: "2028-03-01", checkOutDate: "2028-03-03" },
    ],
  });
  assert.deepEqual(bounds, { first: "2028-02-28", last: "2028-03-03" });
  assert.equal(dayDistance(bounds.first, bounds.last), 4);
  const b = { id: "boat" };
  assert.equal(duration({ bookingInstants: { boat: { depart: 0 } } }, b), "");
  assert.equal(duration({ bookingInstants: { boat: { depart: 0, arrive: 34200 } } }, b), "9 h 30");
  assert.equal(minuteText(60), "1 h");
  assert.equal(rangeText(5, 5), "5 min");
  assert.equal(rangeText(30, 52), "30–52 min");
});

test("Margen neto al cierre, sin confundir la salida con el límite de equipaje", () => {
  const range = { minimum: 45, maximum: 60 },
    empty = { minimum: null, maximum: null };
  const margin = (n, estimate = range, missing = false) => connectionResult(n, estimate, missing);
  assert.deepEqual(margin(185), { tone: "ok", text: "2 h 05 – 2 h 20 de margen" });
  assert.deepEqual(margin(25), { tone: "late", text: "Faltarían 20–35 min" });
  assert.equal(margin(25, { minimum: 20, maximum: 30 }).tone, "tight");
  assert.equal(margin(60).tone, "tight");
  assert.equal(margin(45).tone, "tight");
  assert.equal(margin(60, { minimum: 60, maximum: 60 }).text, "Sin margen");
  assert.equal(margin(100, empty).tone, "unknown");
  assert.equal(margin(0, empty).tone, "tight");
  assert.equal(margin(-1, empty).tone, "late");
  assert.equal(margin(80, range, true).tone, "unknown");
  assert.equal(margin(30, range, true).tone, "late");
  assert.equal(margin(-1, empty, true).tone, "late");
});

test("Una propuesta se calcula aparte y no cambia los instantes confirmados", () => {
  const a = { id: "f", kind: "ferry", revision: 2 };
  const b = { id: "b", kind: "flight", revision: 3, departureTimezone: "Asia/Tokyo", bagDropCloses: "14:55" };
  const trip = {
    timezone: "Asia/Manila",
    bookings: [a, b],
    bookingInstants: {
      f: { arrive: utc("2027-02-06T03:50") },
      b: { bagDropCloses: utc("2027-02-06T06:55") },
    },
    proposalInstants: { m: { bagDropCloses: utc("2027-02-06T04:15") } },
  };
  const change = {
    id: "m",
    booking: b.id,
    base: b.revision,
    status: "pending",
    patch: { bagDropCloses: "12:15" },
  };
  const c = { arriving: "f", departing: "b", minimum: 45, maximum: 60, gross: 185 };
  const snapshot = structuredClone(trip);
  assert.equal(connectionInfo(trip, c).text, "2 h 05 – 2 h 20 de margen");
  const demo = connectionInfo(trip, c, change);
  assert.equal(demo.gross, 25);
  assert.equal(demo.early.clock, "13:35");
  assert.equal(demo.late.clock, "13:50");
  assert.equal(demo.finish.clock, "13:15");
  assert.equal(demo.tone, "late");
  for (const delta of [
    { base: 1 },
    { status: "applied" },
    { booking: "out" },
    { patch: { cancelled: true } },
    { patch: { to: "Nagasaki" } },
    { patch: { date: "2027-03-10" } },
  ]) {
    assert.equal(connectionInfo(trip, c, { ...change, ...delta }), null);
  }
  assert.deepEqual(trip, snapshot);
  assert.equal(connectionInfo({ ...trip, proposalInstants: {} }, c, change), null);
  assert.equal(connectionInfo({ ...trip, bookings: [a] }, c), null);
});

test("El billete anterior solo usa una secuencia completa de cambios aprobados", () => {
  const booking = {
    id: "f1",
    revision: 2,
    depart: "13:00",
    flightNumber: "TPF202",
    private: { locator: "demo" },
    booker: { member: "a" },
  };
  const changes = [
    { booking: "f1", base: 0, status: "applied", patch: { depart: "14:10" }, previous: { depart: "15:40" } },
    {
      booking: "f1",
      base: 1,
      status: "applied",
      patch: { depart: "13:00", flightNumber: "TPF202" },
      previous: { depart: "14:10", flightNumber: "TPF204" },
    },
    { booking: "f2", base: 1, status: "applied", patch: { depart: "13:00" }, previous: { depart: "00:00" } },
    { booking: "f1", base: 1, status: "closed", patch: { depart: "12:00" }, previous: { depart: "11:00" } },
  ];
  const original = issuedBooking(booking, 0, changes);
  assert.equal(original.depart, "15:40");
  assert.equal(original.flightNumber, "TPF204");
  assert.equal(original.private, undefined);
  assert.equal(original.booker, undefined);
  assert.equal(issuedBooking(booking, 1, changes).depart, "14:10");
  assert.equal(issuedBooking(booking, 0, changes.slice(1)), null);
  assert.equal(issuedBooking(booking, 3, changes), null);
  assert.equal(issuedBooking(booking, undefined, changes), null);
  assert.equal(issuedBooking(booking, 1, [{ ...changes[1], previous: { depart: "14:10" } }]), null);
  assert.equal(booking.depart, "13:00");
  assert.equal(booking.private.locator, "demo");
  assert.equal(normalized("CEBÚ · TPF 204"), normalized("cebu · TPF-204"));
});
