import { Fragment } from "react";
import { currentTrip, workspace, nameOf, me } from "./workspace";
import * as TripAtlas from "./atlas";
import { tr, trn } from "./i18n";
import { resetMap, stopShortcut } from "./map";
import { type AgendaRow, type Booking } from "./model";
import { longDate, bookingActionName, titleOf, shortDate, hourOf, types } from "./format";
import { connectionGap } from "./connections";
import { button } from "./ui";
import { changeDiff } from "./review";
import { inProgress } from "./agenda";
import { legLabel } from "./legs";
export function planFilter() {
  if (!currentTrip().checklist && workspace.planMode === "checklist") workspace.planMode = "bookings";
  if (!currentTrip().planned?.length && workspace.planMode === "planned") workspace.planMode = "bookings";
  const bookings = workspace.mine
    ? currentTrip().bookings.filter((b) => b.travelers.includes(currentTrip().me))
    : currentTrip().bookings;
  const ideas = workspace.mine
    ? currentTrip().ideas.filter((i) => i.owner === currentTrip().me)
    : currentTrip().ideas;
  const preparations = (currentTrip().checklist || []).filter(
    (i) => !workspace.mine || i.assignee === currentTrip().me
  );
  let dates = bookings.flatMap((b) => [b.date, b.arriveDate, b.bagDropDate, b.checkOutDate].filter(Boolean));
  if (workspace.planMode === "ideas") dates = ideas.map((i) => i.day);
  if (workspace.planMode === "checklist") dates = preparations.map((i) => i.day).filter(Boolean);
  if (workspace.planMode === "planned")
    dates = currentTrip().planned.flatMap((b) => [b.date, b.arriveDate, b.checkOutDate].filter(Boolean));
  const intervals =
    workspace.planMode === "bookings" ? bookings : workspace.planMode === "planned" ? currentTrip().planned : [];
  const dayMs = 86400000;
  const intervalCalendar = intervals.some(
    (b) =>
      ((b.kind === "car" || b.kind === "cruise") &&
        (b.arriveDate > b.date || (b.portCall && b.portCall.date > b.date))) ||
      (b.checkOutDate && Date.parse(b.checkOutDate) - Date.parse(b.date) > 31 * dayMs)
  );
  // Una estancia ocupa también los días intermedios, aunque no haya traslados.
  // Trabajamos con fechas UTC y acotamos el selector de estancias largas.
  if (!intervalCalendar)
    for (const booking of intervals) {
      if (!booking.checkOutDate) continue;
      const end = Date.parse(booking.checkOutDate);
      for (let d = Date.parse(booking.date) + dayMs; d < end; d += dayMs) {
        dates.push(new Date(d).toISOString().slice(0, 10));
      }
    }
  const days = Array.from(new Set([currentTrip().date, ...dates])).sort();
  if (
    workspace.planDay &&
    !days.includes(workspace.planDay) &&
    !(intervalCalendar && days[0] <= workspace.planDay && workspace.planDay <= days.at(-1)!)
  )
    workspace.planDay = "";
  const items = ideas.filter((i) => !workspace.planDay || i.day === workspace.planDay);
  const stops =
    workspace.planMode === "bookings"
      ? TripAtlas.bookingStops(bookings, currentTrip().places)
      : workspace.planMode === "ideas"
        ? items.map((i) => ({
            key: i.id,
            name: i.name,
            day: i.day,
            hour: "",
            type: tr("Idea"),
            editable: i.owner === currentTrip().me,
            lat: i.lat,
            lon: i.lon,
          }))
        : [];
  workspace.visibleStops = TripAtlas.markers(TripAtlas.stopsOnDay(stops, workspace.planDay));
  const hasPoint = (key: string) =>
    workspace.visibleStops.some((stop) => stop.key === key && stop.number !== null);
  if (workspace.focusStop && !hasPoint(workspace.focusStop)) resetMap();
  if (!hasPoint(workspace.selectedStop))
    workspace.selectedStop = workspace.visibleStops.find((stop) => stop.number !== null)?.key || "";
  return {
    bookings,
    ideas: items,
    days,
    intervalCalendar,
    preparations: preparations.filter((i) => !workspace.planDay || i.day === workspace.planDay),
  };
}
// Agenda de Viaje. En «Todo el grupo» cada persona es una columna, como en un horario;
// el margen de tu conexión se dibuja entre los dos tramos.
export function planRows(rows: AgendaRow[]) {
  // Conservamos el id de la reserva. Dos billetes para una misma ciudad no
  // comparten acceso ni ficha, aunque coincidan en el mismo punto del mapa.
  const byBooking = new Map();
  for (const stop of workspace.visibleStops) {
    if (stop.number !== null && (!byBooking.has(stop.booking) || stop.key === workspace.selectedStop)) {
      byBooking.set(stop.booking, stop);
    }
  }
  const people =
    !workspace.mine && currentTrip().members.length > 1 && currentTrip().members.length <= 6
      ? currentTrip().members
      : [];
  const waiting = new Map(
    currentTrip()
      .changes.filter((c) => c.kind === "proposal" && c.status === "pending")
      .map((c) => [c.booking, c])
  );
  const head = people.length ? (
    <div className="who-head" aria-hidden="true">
      {people.map((p) => (
        <span key={p.id} title={p.name} className={p.id === currentTrip().me ? "me" : undefined}>
          {p.name}
        </span>
      ))}
    </div>
  ) : (
    ""
  );
  let last = "";
  return (
    <div className={`plan${people.length ? " matrix" : ""}`}>
      {head}
      {rows.map((r) => {
        const day = last !== r.day ? <p className="days">{longDate(r.day)}</p> : "";
        last = r.day;
        const link =
          !r.arrival &&
          !r.ongoing &&
          currentTrip().connections.find((c) => c.departing === r.b.id && (!workspace.planDay || c.day === r.day));
        const gap = link ? (
          <div className="plan-gap">
            <span>{tr("Tu conexión en {place}", { place: r.b.from })}</span>
            {connectionGap(link)}
          </div>
        ) : (
          ""
        );
        const change = waiting.get(r.b.id);
        const flag = change ? (
          <span className="pill amber">
            {change.patch.depart
              ? tr("Cambio por revisar: {label} a las {time}", {
                  label: TripAtlas.timeLabels(r.b.kind).depart.toLowerCase(),
                  time: change.patch.depart,
                })
              : tr("Cambio por revisar")}
          </span>
        ) : (
          ""
        );
        const who = people.length ? (
          <span className="who" aria-hidden="true">
            {people.map((p) => (
              <i key={p.id} className={r.b.travelers.includes(p.id) ? "on" : undefined}></i>
            ))}
          </span>
        ) : (
          ""
        );
        const facts = [...r.before, r.arriveNote].filter(Boolean).join(" · ");
        return (
          <Fragment key={r.b.id}>
            {day}
            {gap}
            <div className="row" data-agenda-key={r.b.id}>
              {stopShortcut(byBooking.get(r.b.id))}
              <time>{r.time || "—"}</time>
              <div className="row-body">
                <h3>{r.title}</h3>
                <small>
                  {facts}
                  <span className="names">
                    {facts && r.travelers ? " · " : ""}
                    {r.travelers}
                  </span>
                </small>
                {flag}
              </div>
              {who}
              {button("detail", tr("Ver"), "text-btn", r.b.id, { name: bookingActionName(r.title, r.day) })}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
export function unresolved() {
  const onDay = (b: Booking) =>
    !workspace.planDay ||
    b.date === workspace.planDay ||
    b.arriveDate === workspace.planDay ||
    b.bagDropDate === workspace.planDay;
  const waiting = currentTrip()
    .changes.map((c) => [c, currentTrip().bookings.find((b) => b.id === c.booking)] as const)
    .filter(
      ([c, b]) =>
        c.kind === "proposal" &&
        c.status === "pending" &&
        b &&
        (!workspace.mine || b.travelers.includes(currentTrip().me)) &&
        onDay(b)
    );
  const gaps = currentTrip().gaps.filter(
    (g) =>
      (!workspace.mine || g.travelers.includes(currentTrip().me)) &&
      (!workspace.planDay ||
        (g.start <= workspace.planDay &&
          (g.kind === "lodging" ? workspace.planDay < g.end : workspace.planDay <= g.end)))
  );
  const items = [];
  if (waiting.length) {
    items.push(
      <li>
        <strong>{trn(waiting.length, "1 cambio por revisar", "{n} cambios por revisar")}</strong>
        {waiting.slice(0, 3).map(([c, b]) => (
          <span key={c.id}>
            {titleOf(b!)}: {changeDiff(c, b)}
          </span>
        ))}
        {button("tab", tr("Ver cambios por revisar"), "text-btn", "Cambios")}
      </li>
    );
  }
  for (const g of gaps) {
    const lodging = g.kind === "lodging";
    items.push(
      <li>
        <strong>{lodging ? tr("Revisar alojamiento") : tr("Revisar traslado")}</strong>
        <span>
          {lodging
            ? tr("Noches del {start} hasta la salida del {end}", {
                start: shortDate(g.start),
                end: shortDate(g.end),
              })
            : g.from + " → " + g.to + " · " + shortDate(g.end)}
        </span>
        <small>
          {g.travelers
            .filter((id) => !workspace.mine || id === currentTrip().me)
            .map(nameOf)
            .join(", ")}
        </small>
        {me().role !== "viewer"
          ? button(
              "fill-gap",
              lodging ? tr("Añadir estancia") : tr("Añadir traslado"),
              "text-btn",
              String(currentTrip().gaps.indexOf(g))
            )
          : ""}
      </li>
    );
  }
  return items.length ? (
    <section className="panel">
      <h2>{tr("Por resolver")}</h2>
      <ul className="todo">{items}</ul>
    </section>
  ) : (
    ""
  );
}
export function plannedList() {
  const visibleIds = new Set(currentTrip().planned.map((b) => b.id));
  const items = currentTrip()
    .planned.filter(
      (b) =>
        !workspace.planDay ||
        b.date === workspace.planDay ||
        b.arriveDate === workspace.planDay ||
        inProgress(b, workspace.planDay, visibleIds)
    )
    .sort((a, b) => a.date.localeCompare(b.date) || hourOf(a).localeCompare(hourOf(b)));
  return (
    items.map((b) => (
      <article key={b.id} className="change">
        <small>{[types[b.kind], legLabel(b), longDate(b.date)].filter(Boolean).join(" · ")}</small>
        <h3>{titleOf(b)}</h3>
        <p>
          {[
            hourOf(b),
            b.flightNumber || b.trainNumber || b.ship,
            b.arrive &&
              TripAtlas.timeLabels(b.kind).arrive +
                " " +
                [b.arriveDate && shortDate(b.arriveDate), b.arrive].filter(Boolean).join(" "),
            b.checkOutDate && tr("Salida {date}", { date: shortDate(b.checkOutDate) }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <div className="actions">
          {me().role !== "viewer" ? button("confirm-planned", tr("Confirmar reserva"), "", b.id) : ""}
          {me().role === "reviewer" ? button("discard-planned", tr("Quitar del plan"), "text-btn", b.id) : ""}
        </div>
      </article>
    )) || <p className="empty">{tr("No hay tramos previstos para este día.")}</p>
  );
}
