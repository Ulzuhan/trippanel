import type { Booking, Change, Connection, Trip } from "./model";
import { tr, locale } from "./i18n";

export type Timing = { day: string; clock: string; zone: string; offset: string };
const clocks = new Map<string, Intl.DateTimeFormat>();

// Storage uses the trip's civil clock. Only convert an actual instant and
// an explicit airport zone. Never parse a local wall time in the device zone.
export function atZone(instant: number | null | undefined, zone: string): Timing | null {
  if (instant == null || !Number.isFinite(instant) || !zone) return null;
  try {
    let fmt = clocks.get(zone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "shortOffset",
      });
      clocks.set(zone, fmt);
    }
    const parts = Object.fromEntries(
      fmt.formatToParts(instant * 1000).map(({ type, value }) => [type, value]),
    );
    return {
      day: [parts.year.padStart(4, "0"), parts.month, parts.day].join("-"),
      clock: parts.hour + ":" + parts.minute,
      offset: parts.timeZoneName.replace("GMT", "UTC").replace(/^UTC[+-]0{1,2}(:00)?$/, "UTC"),
      zone,
    };
  } catch {
    return null;
  }
}

export function dayDistance(from: string, to: string) {
  return Math.round((Date.parse(to + "T00:00Z") - Date.parse(from + "T00:00Z")) / 86400000);
}

export function dayLabel(day: string) {
  const text = new Date(day + "T12:00Z").toLocaleDateString(locale(), {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return text.slice(0, 1).toLocaleUpperCase(locale()) + text.slice(1);
}

export function dayBounds(trip: Trip) {
  let first = trip.date,
    last = trip.date;
  for (const b of trip.bookings) {
    for (const date of [b.date, b.arriveDate, b.bagDropDate, b.checkOutDate]) {
      if (date && date < first) first = date;
      if (date && date > last) last = date;
    }
  }
  return { first, last };
}

export function minuteText(minutes: number, showMinutes = false) {
  const n = Math.round(Math.abs(minutes));
  return n < 60
    ? tr("{n} min", { n })
    : showMinutes || n % 60
      ? tr("{h} h {m}", { h: Math.floor(n / 60), m: String(n % 60).padStart(2, "0") })
      : tr("{h} h", { h: n / 60 });
}
export function duration(trip: Trip, b: Booking) {
  const marks = trip.bookingInstants[b.id];
  if (marks?.arrive == null || marks.depart == null || marks.arrive < marks.depart) return "";
  return minuteText((marks.arrive - marks.depart) / 60);
}
export function rangeText(a: number, b: number) {
  if (a === b) return minuteText(a);
  return b < 60 ? tr("{n} min", { n: a + "–" + b }) : minuteText(a) + " – " + minuteText(b);
}

export function connectionResult(
  gross: number,
  c: Pick<Connection, "minimum" | "maximum">,
  missingCutoff: boolean,
) {
  const { minimum, maximum } = c;
  if (gross < 0 && (minimum == null || maximum == null))
    return { tone: "late", text: tr("Llegada fuera de plazo") };
  if (gross === 0 && minimum == null) return { tone: "tight", text: tr("Sin margen") };
  // A departure is an upper bound. Missing bag-drop information can never
  // imply a positive margin, but already missing the flight is conclusive.
  if (missingCutoff && gross > 0 && (minimum == null || gross >= minimum))
    return { tone: "unknown", text: tr("Cierre de equipaje pendiente") };
  if (minimum == null || maximum == null) return { tone: "unknown", text: tr("Traslado sin estimar") };
  const low = gross - maximum,
    high = gross - minimum;
  if (high < 0) return { tone: "late", text: tr("Faltarían {time}", { time: rangeText(-high, -low) }) };
  if (low === 0 && high === 0) return { tone: "tight", text: tr("Sin margen") };
  if (low < 0)
    return {
      tone: "tight",
      text: tr("De {late} tarde a {early} de margen", { late: minuteText(-low), early: minuteText(high) }),
    };
  return { tone: low === 0 ? "tight" : "ok", text: tr("{time} de margen", { time: rangeText(low, high) }) };
}

// Build the lookup once per response, including when the user shows all
// days of a long itinerary. A refresh supplies a new booking list.
const byTrip = new WeakMap<Booking[], Map<string, Booking>>();
function bookingIndex(trip: Trip) {
  let index = byTrip.get(trip.bookings);
  if (!index) {
    index = new Map(trip.bookings.map((b) => [b.id, b]));
    byTrip.set(trip.bookings, index);
  }
  return index;
}
export type LinkInfo = NonNullable<ReturnType<typeof connectionInfo>>;
export function connectionInfo(trip: Trip, c: Connection, change?: Change) {
  const index = bookingIndex(trip);
  const originalA = index.get(c.arriving);
  const originalB = index.get(c.departing);
  if (!originalA || !originalB) return null;
  const first = change?.booking === originalA.id;
  const second = change?.booking === originalB.id;
  if (change) {
    const source = first ? originalA : originalB;
    if (
      (!first && !second) ||
      change.base !== source.revision ||
      change.status !== "pending" ||
      [
        "cancelled",
        "date",
        "arriveDate",
        "from",
        "to",
        "departureTerminal",
        "arrivalTerminal",
      "departureTimezone",
      "arrivalTimezone",
        "departurePier",
        "arrivalPier",
      ].some((k) => k in change.patch)
    )
      return null;
  }
  const a = first ? { ...originalA, ...change!.patch } : originalA;
  const b = second ? { ...originalB, ...change!.patch } : originalB;
  const arrive = first ? trip.proposalInstants[change!.id]?.arrive : trip.bookingInstants[a.id]?.arrive;
  const marks = second ? trip.proposalInstants[change!.id] : trip.bookingInstants[b.id];
  const end = b.bagDropCloses ? "bagDropCloses" : "depart";
  const until = marks?.[end];
  if (change && (arrive == null || until == null)) return null;
  const gross = change ? Math.floor((until! - arrive!) / 60) : c.gross;
  if (gross > 1440) return null;
  const unknown = b.kind === "flight" && !b.bagDropCloses;
  const zone = b.departureTimezone || a.arrivalTimezone || trip.timezone;
  const expected = (m: number | null) => (m != null && arrive != null ? atZone(arrive + 60 * m, zone) : null);
  const early = expected(c.minimum),
    late = expected(c.maximum);
  const start = atZone(arrive, zone),
    finish = atZone(until, zone);
  return {
    a,
    b,
    c,
    start,
    finish,
    gross,
    unknown,
    zone,
    early,
    late,
    ...connectionResult(gross, c, unknown),
  };
}

// Reconstruct only the schedule of the original document, never its private
// fields. If the audit trail is incomplete we keep the file but omit the times.
export function issuedBooking(b: Booking, issued: number | undefined, changes: Change[]): Booking | null {
  if (issued == null || issued < 0 || issued > b.revision) return null;
  if (issued === b.revision) return b;
  const history = new Map(
    changes.filter((c) => c.booking === b.id && c.status === "applied").map((c) => [c.base, c]),
  );
  if (b.revision - issued > history.size) return null;
  const copy = { ...b };
  delete copy.private;
  delete copy.booker;
  for (let i = b.revision - 1; i >= issued; i--) {
    const c = history.get(i);
    if (!c) return null;
    for (const k of [
      "date",
      "arriveDate",
      "arrive",
      "depart",
      "bagDropCloses",
      "bagDropDate",
      "checkIn",
      "checkOutDate",
      "location",
      "from",
      "to",
      "flightNumber",
      "trainNumber",
      "provider",
      "ship",
      "departureTerminal",
      "arrivalTerminal",
      "departurePier",
      "arrivalPier",
      "platform",
    ] as const) {
      if (k in c.patch) {
        if (!Object.hasOwn(c.previous, k)) return null;
        copy[k] = c.previous[k] ?? "";
      }
    }
  }
  return copy;
}

export const normalized = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s–—-]+/g, "");
