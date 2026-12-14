import { tr } from "./i18n";
import { useState } from "react";
import type { Booking, Position } from "./model";
const airports: Record<
  string,
  { name: string; center: number[]; radiusKm: number; aliases: string[]; guide?: string[] }
> = {
  CEB: {
    name: tr("Mactán-Cebú"),
    center: [10.3145, 123.978],
    radiusKm: 1.2,
    aliases: ["mactan cebu", "mactan cebu international airport", "aeropuerto internacional de mactan cebu"],
    guide: [
      tr("Plano por plantas de Cebú · Living Map"),
      "https://protocxmactancebuairport.lmp.prod.livingmap.com/?floor=0&lang=en-GB#16/10.3151/123.9778/135",
    ],
  },
  USU: {
    name: tr("Busuanga · Corón"),
    center: [12.1199, 120.0987],
    radiusKm: 0.7,
    aliases: ["busuanga airport", "francisco b reyes airport", "aeropuerto francisco b reyes"],
  },
  MNL: {
    name: tr("Manila · Ninoy Aquino"),
    center: [14.512, 121.011],
    radiusKm: 1.8,
    aliases: ["ninoy aquino", "ninoy aquino international airport", "aeropuerto internacional ninoy aquino"],
    guide: [
      tr("Llegadas y salidas de la T3 · ANA"),
      "https://www.ana.co.jp/es/mx/travel-information/airport-and-city-info/manila/",
    ],
  },
};
export function airportFor(place: string, point?: Position) {
  const text = (place || "").trim();
  const explicit =
    text.match(/^([a-z]{3})$/i) ||
    text.match(/\(([a-z]{3})\)$/i) ||
    text.match(/\[([a-z]{3})\]$/i) ||
    text.match(/^([A-Z]{3})\s+[-–—]\s+/) ||
    text.match(/\s+[-–—]\s+([A-Z]{3})$/);
  if (explicit) {
    const code = explicit[1].toUpperCase();
    return Object.hasOwn(airports, code) ? code : null;
  }
  const name = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const named = Object.keys(airports).find((code) => airports[code].aliases.includes(name));
  if (named) return named;
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null;
  return Object.keys(airports).find((code) => {
    const {
      center: [lat, lon],
      radiusKm,
    } = airports[code];
    return 111.2 * Math.hypot(point.lat - lat, (point.lon - lon) * Math.cos((lat * Math.PI) / 180)) <= radiusKm;
  });
}

const services: Record<string, string> = {
  A: tr("Aseo accesible en silla de ruedas"),
  WC: tr("Aseo"),
  i: tr("Información"),
};

// Cartografía © OpenStreetMap contributors · ODbL 1.0
interface MapFloor {
  terminals: Record<string, { anchor: number[]; polygons: string[] }>;
  metres: number;
  bar: number;
  levels?: Record<string, (number | string)[][]>;
}
interface Airport extends MapFloor {
  floors?: Record<string, MapFloor>;
}
export interface Geometry {
  edition: string;
  airports: Record<string, Airport>;
}
let pending: Promise<Geometry> | undefined;
function geometry() {
  return (pending ??= fetch("/terminal-geometry.json")
    .then(async (response) => {
      if (!response.ok) throw new Error();
      return (await response.json()) as Geometry;
    })
    .catch((error) => {
      pending = undefined;
      throw error;
    }));
}
function Diagram({
  airport,
  code,
  ticket,
  floor,
}: {
  airport: Airport;
  code: string;
  ticket: string;
  floor: string;
}) {
  const [building, level] = floor.split(":");
  const { terminals, metres, bar, levels } = building ? airport.floors![building] : airport;
  const match = /^(?:terminal\s*|t\s*)?(\d+)$/i.exec((ticket || "").trim());
  const selected = match ? "T" + match[1] : "";
  const points = levels?.[level] ?? [];
  const coverage = Object.keys(terminals)
    .map((key) => (key === "T" ? tr("Terminal de pasajeros") : key))
    .join(", ");
  const heading = building ? tr("{building} · planta {level}", { building, level }) : coverage;
  const key = [...new Set(points.map((p) => p[2]))].map((s) => s + " = " + services[s]).join(" · ");
  return (
    <>
      <svg
        viewBox="0 0 360 216"
        role="img"
        aria-label={airports[code].name + " · " + heading}
        style={{
          display: "block",
          width: "100%",
          maxWidth: "32rem",
          height: "auto",
          background: "#f1f4ee",
          borderRadius: ".5rem",
        }}
        fontFamily="system-ui,sans-serif"
      >
        {Object.entries(terminals).map(([label, t]) => (
          <g key={label}>
            {t.polygons.map((p, i) => (
              <polygon key={i} fill={label === selected ? "#a9d5b1" : "#d5ddd4"} stroke="#426358" points={p} />
            ))}
            {!building && (
              <g transform={"translate(" + t.anchor.join(" ") + ")"}>
                <rect x="-13" y="-9" width="26" height="18" rx="4" fill="#234c40" />
                <text y="4" textAnchor="middle" fill="white" fontSize="12">
                  {label}
                </text>
              </g>
            )}
          </g>
        ))}
        {points.map(([x, y, s], i) => (
          <g key={i} transform={"translate(" + x + " " + y + ")"}>
            <circle r="8" fill="#234c40" stroke="white" />
            <text y="3" textAnchor="middle" fill="white" fontSize="9" fontWeight="bold">
              {s}
            </text>
          </g>
        ))}
        <g fill="#234c40" fontSize="12">
          <text x="337" y="19">
            N
          </text>
          <path d="M341 25l-4 9 4-2 4 2z" />
          <path d={"M14 199v4h" + bar + "v-4"} fill="none" stroke="#234c40" />
          <text x="14" y="195">
            {metres} m
          </text>
        </g>
      </svg>
      <p>{building ? heading + ". " + key : tr("En el plano: {terminals}.", { terminals: coverage })}</p>
    </>
  );
}
function Plan({
  code,
  ticket,
  departure,
  offline,
}: {
  code: string;
  ticket: string;
  departure: boolean;
  offline?: Geometry;
}) {
  const [floor, setFloor] = useState("");
  const [map, setMap] = useState(offline);
  const [failed, setFailed] = useState(false);
  const { name, guide } = airports[code];
  const airport = map?.airports[code];
  const summary = departure
    ? tr("Plano de salida · {airport} ({code})", { airport: name, code })
    : tr("Plano de llegada · {airport} ({code})", { airport: name, code });
  return (
    <details
      className="terminal-plan"
      data-airport={code}
      data-ticket={ticket}
      data-ready={map ? "1" : undefined}
      onToggle={(event) => {
        if (event.currentTarget.open && !map) {
          setFailed(false);
          geometry().then(setMap, () => setFailed(true));
        }
      }}
    >
      <summary>{summary}</summary>
      {ticket && <p>{tr("Terminal indicada en la reserva: {terminal}", { terminal: ticket })}</p>}
      <div data-floor-selector="">
        {airport?.floors && (
          <label>
            {tr("Vista del plano")}{" "}
            <select data-terminal-floor="" value={floor} onChange={(e) => setFloor(e.target.value)}>
              <option value="">{tr("Edificios de pasajeros")}</option>
              {Object.entries(airport.floors).flatMap(([building, f]) =>
                Object.keys(f.levels ?? {})
                  .sort((a, b) => Number(a) - Number(b))
                  .map((level) => (
                    <option key={building + level} value={building + ":" + level}>
                      {tr("{building} · planta {level}", { building, level })}
                    </option>
                  ))
              )}
            </select>
          </label>
        )}
      </div>
      <div data-diagram="">
        {airport ? (
          <Diagram {...{ airport, code, ticket, floor }} />
        ) : failed ? (
          tr("No se ha podido cargar el plano. Vuelve a abrirlo para reintentar.")
        ) : (
          tr("Cargando plano…")
        )}
      </div>
      <small>
        {tr("Cartografía {edition}", { edition: map?.edition || "" })} ·{" "}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          © OpenStreetMap contributors
        </a>
      </small>
      {guide && (
        <p>
          <a href={guide[1]} target="_blank" rel="noopener noreferrer">
            {tr("{guide} (en línea)", { guide: guide[0] })}
          </a>
        </p>
      )}
    </details>
  );
}
export function render(booking: Booking, places?: Record<string, Position>, offline?: Geometry) {
  if (booking.kind !== "flight") return null;
  return (["from", "to"] as const).map((slot) => {
    const code = airportFor(booking[slot], places?.[slot]);
    return code ? (
      <Plan
        key={slot}
        departure={slot === "from"}
        code={code}
        offline={offline}
        ticket={slot === "from" ? booking.departureTerminal : booking.arrivalTerminal}
      />
    ) : null;
  });
}
