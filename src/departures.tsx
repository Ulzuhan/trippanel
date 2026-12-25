import { type Attachment, type Booking, type Milestone } from "./model";
import { currentTrip, workspace, nameOf, route, me } from "./workspace";
import * as TripAtlas from "./atlas";
import { tr, TripI18n } from "./i18n";
import {
  bookingText,
  invitationRoles,
  sharedWith,
  titleOf,
  listText,
  shortDate,
  boardingPoints,
  hourOf,
  types,
  zoneCity,
  countdown,
  clockSeconds,
} from "./format";
import { icon, button } from "./ui";
import { changeFields, changeReach } from "./review";
import { ensure } from "./client";
import { lastCopy, offlineCard } from "./downloads";
import { directions } from "./map";
export type DisplayDoc = Pick<Attachment, "id" | "previous"> & Partial<Attachment>;
export function localStamp() {
  // The replay advances on its own clock so the same trip can be tried on any date.
  let current;
  if (currentTrip().demo) {
    current = currentTrip().demoClock;
  } else {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: currentTrip().timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts()
        .map((p) => [p.type, p.value])
    );
    current = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }
  return current;
}
function upcoming(mineBookings: Booking[], current: string, now: number) {
  const events = [];
  for (const b of mineBookings) {
    for (const [key, label] of [
      ["depart", TripAtlas.timeLabels(b.kind).depart],
      ["bagDropCloses", tr("Cierre de equipaje")],
      ["arrive", TripAtlas.timeLabels(b.kind).arrive],
      ["checkIn", tr("Entrada")],
    ]) {
      if (!bookingText(b, key)) continue;
      const day =
        key === "arrive" ? b.arriveDate || b.date : key === "bagDropCloses" ? b.bagDropDate || b.date : b.date;
      const stamp = `${day}T${bookingText(b, key)}`;
      // El reloj de la demo y las respuestas de versiones anteriores usan la hora civil.
      const instant = currentTrip().demo ? undefined : currentTrip().bookingInstants?.[b.id]?.[key];
      if (instant === null || (instant === undefined ? stamp < current : instant < now)) continue;
      const slot = b.location ? "location" : key === "arrive" ? "to" : "from";
      events.push({ b, key, label, day, slot, when: bookingText(b, key), stamp, instant: instant ?? null });
    }
  }
  return events.sort((a, b) =>
    a.instant !== null && b.instant !== null ? a.instant - b.instant : a.stamp.localeCompare(b.stamp)
  );
}
export function peopleCard() {
  return (
    <section className="panel travel-party">
      <h2>
        {icon("users")}
        {tr("Grupo de viaje")}
      </h2>
      <div className="group" aria-hidden="true">
        {currentTrip().members.map((p) => (
          <span key={p.id} title={p.name} className="initial">
            {Array.from(p.name)[0]?.toUpperCase()}
          </span>
        ))}
      </div>
      <p className="metadata tall">
        {currentTrip()
          .members.map((p) => p.name)
          .join(", ")}
      </p>
      {
        <>
          <details className="options">
            <summary id="group-permissions">{tr("Permisos del grupo")}</summary>
            <ul>
              {currentTrip().members.map((p) => (
                <li key={p.id}>
                  <strong>{p.name}</strong> · {p.withdrawn ? tr("Acceso retirado") : invitationRoles[p.role]}
                </li>
              ))}
            </ul>
            <p className="metadata">
              {tr(
                "Los billetes personales solo están disponibles para quien los aporta y los viajeros autorizados."
              )}
            </p>
            {currentTrip().owner && button("trip-access", tr("Gestionar accesos"), "text-btn", "", { symbol: "users" })}
          </details>
          {currentTrip().owner ? button("invite", tr("Invitar a una persona")) : ""}
        </>
      }
    </section>
  );
}
export function todayStatus(stamp: string) {
  const sync = workspace.lastSync.toLocaleString(TripI18n.locale(), {
    timeZone: currentTrip().timezone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const clock = currentTrip().demo ? tr("Reloj del ejemplo") : tr("Hora local");
  const offline = !navigator.onLine || workspace.syncFailed ? tr("Sin conexión") + " · " : "";
  return `${clock} ${stamp.slice(11)} · ${offline}${tr("Última sincronización {time}", { time: sync })}`;
}
export function todayNotices(bookings: Booking[]) {
  const personal = new Map(bookings.map((b) => [b.id, b]));
  const noticed = new Set(currentTrip().notices);
  const groups = new Map();
  for (const change of currentTrip().changes) {
    const booking = personal.get(change.booking);
    if (!booking || change.status !== "applied" || !noticed.has(change.id)) continue;
    const group = groups.get(booking.id) || { change, fields: new Map() };
    for (const field of changeFields(change, booking, true)) {
      if (
        !group.fields.has(field.key) &&
        (bookingText(booking, field.key) || "") === (change.patch[field.key] || "")
      ) {
        group.fields.set(field.key, field);
      }
    }
    if (group.fields.size) groups.set(booking.id, group);
  }
  if (!groups.size) return "";
  return (
    <section className="panel">
      <h2>{tr("Cambios que te afectan")}</h2>
      {[...groups].slice(0, 3).map(([id, { change, fields }]) => {
        const b = ensure(personal.get(id));
        return (
          <div key={id} className="today-change">
            <h3>{titleOf(b)}</h3>
            <ul>
              {[...fields.values()].map((f) => (
                <li key={f.label}>
                  {f.label} {f.before} → {f.after}
                </li>
              ))}
            </ul>
            <p className="metadata">{changeReach(change, b, true, false)}</p>
          </div>
        );
      })}
      {button("tab", tr("Revisar historial"), "text-btn", "Cambios")}
    </section>
  );
}
// Las vistas rápidas abren el documento autorizado en el visor del dispositivo.
// La ficha mantiene la descarga explícita y el acceso a la gestión de documentos.
export function boardingDocuments(b: Booking) {
  const docs = b.private?.documents || [];
  const original: DisplayDoc[] = b.private?.attachment
    ? [{ id: b.id, previous: Boolean(b.ticketChanged ?? b.revision), issuedRevision: 0 }]
    : [];
  // Misma prioridad que en la copia. Los permisos describen acceso, no titularidad.
  const rank = (doc: DisplayDoc) => (doc.id === b.id ? 2 : !doc.travelers ? 1 : doc.travelers.length ? 3 : 0);
  return [...original, ...docs].sort((a, b) => Number(a.previous) - Number(b.previous) || rank(a) - rank(b));
}
export function documentAudience(doc: DisplayDoc) {
  if (!doc.name) return "";
  if (!doc.travelers) return tr("Compartido contigo");
  return sharedWith(doc.travelers, true);
}
function boardingLinks(b: Booking, prominent = false) {
  return boardingDocuments(b).map((doc, index) => {
    const label =
      doc.id === b.id
        ? doc.previous
          ? tr("Abrir billete anterior")
          : tr("Abrir billete")
        : doc.previous
          ? tr("Anterior al cambio · {name}", { name: doc.name })
          : doc.name;
    const visibility = documentAudience(doc);
    const description = [label, visibility, titleOf(b), shortDate(b.date, true)].filter(Boolean).join(" · ");
    return (
      <a
        key={doc.id}
        className={`button${prominent && index === 0 && !doc.previous ? " primary" : ""}`}
        href={route("/documents/" + encodeURIComponent(doc.id) + "?open=1")}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={description}
        data-boarding=""
      >
        {prominent ? icon("ticket") : ""}
        {label}
        {visibility ? " · " + visibility : ""}
      </a>
    );
  });
}
function boardingTravelers(b: Booking) {
  const first = b.travelers.includes(currentTrip().me) ? currentTrip().me : b.travelers[0];
  const names =
    b.travelers.length > 3
      ? tr("{name} y {n} personas más", { name: nameOf(first), n: b.travelers.length - 1 })
      : listText(b.travelers.map(nameOf));
  return tr("Viajeros del tramo · {names}", { names });
}
function boardingInfo(b: Booking, arrival: boolean) {
  const point = boardingPoints[b.kind]?.[arrival ? 1 : 0];
  const info = [
    b.flightNumber || b.trainNumber || b.ship,
    point && bookingText(b, point[0]) && [point[1], bookingText(b, point[0])].join(" · "),
    b.platform && tr("Andén {platform}", { platform: b.platform }),
  ].filter(Boolean);
  return info.length ? <p className="boarding-info">{info.join(" · ")}</p> : "";
}
function clockLine(stamp: string) {
  return (
    <p className="metadata today-clock" data-today-clock={stamp}>
      {todayStatus(stamp)}
    </p>
  );
}
function airportView(events: Milestone[], stamp: string, now: number) {
  const copy = lastCopy();
  const next = events.find((event) => ["flight", "ferry", "train", "cruise"].includes(event.b.kind)) || events[0];
  const others = currentTrip()
    .bookings.filter((b) => b.id !== next?.b.id && (b.private?.attachment || b.private?.documents?.length))
    .sort((a, b) => {
      const past = (item: Booking) => (item.arriveDate || item.checkOutDate || item.date) < stamp.slice(0, 10);
      const order = a.date.localeCompare(b.date) || hourOf(a).localeCompare(hourOf(b));
      return Number(past(a)) - Number(past(b)) || (past(a) ? -order : order);
    });
  return (
    <section className="airport stack">
      <div className="section-head">
        <h1>{tr("Modo aeropuerto")}</h1>
        {button("airport", tr("Volver a Hoy"))}
      </div>
      {todayTicket(next, stamp, now)}
      {clockLine(stamp)}
      {copy?.stale ? offlineCard(copy) : ""}
      {others.length ? (
        <section className="panel">
          <h2>{tr("Otros billetes")}</h2>
          {others.map((b) => (
            <div key={b.id} className="boarding-row">
              <strong>{titleOf(b)}</strong>
              <small>
                {[shortDate(b.date, true), hourOf(b), b.flightNumber || b.trainNumber].filter(Boolean).join(" · ")}
              </small>
              <small>{boardingTravelers(b)}</small>
              <div className="actions">{boardingLinks(b)}</div>
            </div>
          ))}
        </section>
      ) : (
        ""
      )}
      {copy?.stale ? "" : offlineCard(copy)}
    </section>
  );
}
export function todayTicket(next: Milestone | undefined, stamp: string, now: number) {
  if (!currentTrip().bookings.length && me().role !== "viewer" && !currentTrip().planned?.length) {
    return (
      <section className="panel stack">
        <h2>{tr("Tu primera reserva")}</h2>
        <p>
          {tr(
            "Usa el correo, PDF o imagen de tu reserva. Revisa el horario y elige quién viaja antes de guardar."
          )}
        </p>
        <div className="actions">
          {button("booking-import", tr("Importar mi primera reserva"), "primary")}
          {button("add", tr("Añadir reserva"))}
        </div>
      </section>
    );
  }
  if (!next)
    return (
      <div className="panel">
        <h2>{tr("Sin tramos próximos")}</h2>
        <p className="empty">{tr("Consulta el itinerario completo en Viaje.")}</p>
      </div>
    );
  const b = next.b;
  const stop = TripAtlas.bookingStops([b], currentTrip().places).find((point) => point.slot === next.slot);
  const labels = TripAtlas.timeLabels(b.kind);
  const times = [
    ["bagDropCloses", tr("Cierre de equipaje"), b.bagDropDate || b.date],
    ["depart", labels.depart, b.date],
    ["arrive", labels.arrive, b.arriveDate || b.date],
    ["checkIn", tr("Entrada"), b.date],
  ].filter(([key]) => bookingText(b, key));
  // El primer hito pendiente conserva la prioridad aunque sea el último de la fila.
  const milestones = times.map(([key, label, day]) => {
    const active = key === next.key;
    const date = day === next.day ? "" : shortDate(day, day.slice(0, 4) !== next.day.slice(0, 4));
    return (
      <div key={key} className={active ? "ticket-milestone" : "ticket-other"}>
        <dt>{label}</dt>
        <dd>
          <time
            dateTime={day + "T" + bookingText(b, key)}
            className={active ? "time" : undefined}
            aria-current={active ? "step" : undefined}
          >
            {bookingText(b, key)}
          </time>
          {date ? <small>{date}</small> : ""}
        </dd>
      </div>
    );
  });
  const ticket = boardingLinks(b, true);
  return (
    <article className="ticket today-ticket" aria-labelledby="today-destination">
      <div className="ticket-heading">
        <p className="kicker">
          <strong>
            {icon(b.kind)}
            {types[b.kind]}
          </strong>
          {[
            shortDate(next.day, next.day.slice(0, 4) !== stamp.slice(0, 4)),
            workspace.airportMode && zoneCity(currentTrip().timezone),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="countdown" data-countdown={next.stamp} data-instant={next.instant ?? ""}>
          {countdown(stamp, next.stamp, next.instant, now)}
        </p>
      </div>
      <h2 id="today-destination">{titleOf(b)}</h2>
      <div className="ticket-route">
        {times.length === 2 && times[0][0] === "depart" && times[1][0] === "arrive" && (
          <span aria-hidden="true" className="route-line">{icon(b.kind)}</span>
        )}
        <dl className="ticket-times">{milestones}</dl>
      </div>
      {boardingInfo(b, next.key === "arrive")}
      {ticket ? <p className="boarding-info passengers">{boardingTravelers(b)}</p> : ""}
      <div className="actions">
        {ticket}
        {button("detail", tr("Ver reserva"), ticket ? "text-btn" : "primary", b.id)}
        {stop && !workspace.airportMode ? directions(stop) : ""}
      </div>
    </article>
  );
}
export function personalSchedule() {
  const personal = currentTrip().bookings.filter((b) => b.travelers.includes(currentTrip().me));
  const stamp = localStamp();
  const now = clockSeconds();
  return { personal, stamp, now, events: upcoming(personal, stamp, now) };
}
export function todayAirport() {
  const { events, stamp, now } = personalSchedule();
  return airportView(events, stamp, now);
}
