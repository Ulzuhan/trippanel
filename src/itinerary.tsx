import { Fragment } from "react";
import { currentTrip, workspace, nameOf, me } from "./workspace";
import * as TripAtlas from "./atlas";
import { tr, trn, locale } from "./i18n";
import { resetMap, stopShortcut } from "./map";
import { type AgendaRow, type Booking } from "./model";
import { longDate, bookingActionName, titleOf, shortDate, hourOf, types } from "./format";
import { connectionInfo, dayLabel, dayDistance } from "./timing";
import { connectionTitle } from "./ConnectionPanel";
import { TicketShortcut, serviceNumber, point } from "./Travel";
import { localStamp } from "./departures";
import { activateAction } from "./actions";
import { Icon } from "./ui";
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
// Keep the booking ID even for parallel reservations on the same service.
// An authorized shortcut always points at the file for this exact booking.
export function planRows(rows: AgendaRow[]) {
  const trip = currentTrip(),
    today = localStamp().slice(0, 10);
  const byBooking = new Map();
  for (const stop of workspace.visibleStops) {
    if (stop.number !== null && (!byBooking.has(stop.booking) || stop.key === workspace.selectedStop))
      byBooking.set(stop.booking, stop);
  }
  const waiting = new Map(
    trip.changes.filter((c) => c.kind === "proposal" && c.status === "pending").map((c) => [c.booking, c]),
  );
  const links = new Map(trip.connections.map((c) => [c.departing, c]));
  const pendingDays = new Set<string>();
  return (
    <div className="plan tp-plan">
      {rows.map((r, index) => {
        const { b } = r;
        const fresh = !index || rows[index - 1].day !== r.day;
        const c = links.get(b.id);
        const info =
          c && !r.arrival && !r.ongoing && (!workspace.planDay || c.day === r.day)
            ? connectionInfo(trip, c)
            : null;
        const change = waiting.get(b.id);
        const cutoff = b.bagDropDate === r.day && b.date !== r.day;
        const untimed = !r.time && !r.ongoing;
        const divider = untimed && !pendingDays.has(r.day);
        if (divider) pendingDays.add(r.day);
        const overnight = b.arriveDate && b.arriveDate !== b.date ? dayDistance(b.date, b.arriveDate) : 0;
        const full =
          r.ongoing || cutoff || r.arrival || b.kind === "car" || b.kind === "cruise" || b.multiLeg;
        const summary = full
          ? [...r.before, r.arriveNote].filter(Boolean).join(" · ")
          : [
              serviceNumber(b) ||
                (b.kind === "stay" && b.provider ? b.location : b.provider) ||
                types[b.kind],
              point(b),
              b.kind === "stay" &&
                b.checkOutDate &&
                tr("Hasta el {date}", { date: shortDate(b.checkOutDate) }),
              !cutoff &&
                b.bagDropDate &&
                tr("Cierre de equipaje el {date} a las {time}.", {
                  date: shortDate(b.bagDropDate),
                  time: b.bagDropCloses,
                }),
            ]
              .filter(Boolean)
              .join(" · ");
        return (
          <Fragment key={b.id}>
            {fresh && (
              <div className="tp-day-header">
                <h3>{dayLabel(r.day)}</h3>
                {today === r.day && <span>{tr("Hoy")}</span>}
              </div>
            )}
            {divider && <div className="tp-loose">{tr("Hora pendiente")}</div>}
            {info && (
              <div className="plan-gap tp-plan-connection">
                <button type="button" data-id={b.id} data-action="connection" onClick={activateAction}>
                  <Icon name="car" />
                  <span>
                    <strong>{connectionTitle(info)}</strong>
                    <small className={"tp-" + info.tone}>{info.text}</small>
                    {!!c?.impact && c.gross < 0 && <small className="tp-late">{c.impact}</small>}
                  </span>
                  <Icon name="chevron" />
                </button>
              </div>
            )}
            <div className="row tp-booking" data-agenda-key={b.id}>
              <div className="tp-at">
                <time>{r.time || "—"}</time>
                {b.arrive && !r.arrival && !r.ongoing && !cutoff && (
                  <small>
                    {b.arrive}
                    {overnight > 0 && <sup>+{overnight}</sup>}
                  </small>
                )}
              </div>
              <span className="tp-mark" data-kind={b.kind}>
                <Icon name={b.kind} />
                {stopShortcut(byBooking.get(b.id))}
              </span>
              <div className="row-body">
                <h3 aria-label={b.kind === "stay" && b.provider ? b.provider : r.title}>
                  <button
                    type="button"
                    className="tp-row-title"
                    data-action="detail"
                    data-id={b.id}
                    onClick={activateAction}
                    aria-label={bookingActionName(
                      b.kind === "stay" && b.provider ? b.provider : r.title,
                      r.day,
                    )}
                    dir="auto"
                  >
                    {b.kind === "stay" && b.provider ? b.provider : r.title}
                  </button>
                </h3>
                <small>
                  {summary}
                  {untimed && b.kind === "stay" && " · " + tr("Hora pendiente")}
                </small>
                {!workspace.mine && (
                  <small className="tp-group-names">
                    <Icon name="users" />
                    {r.travelers}
                  </small>
                )}
                {change && (
                  <button
                    type="button"
                    data-action="review-schedule"
                    data-id={change.id}
                    onClick={activateAction}
                    className="tp-flag"
                  >
                    <Icon name="info" />
                    {change.patch.depart
                      ? tr("Cambio por revisar: {label} a las {time}", {
                          label:
                            locale() === "de-DE"
                              ? TripAtlas.timeLabels(b.kind).depart
                              : TripAtlas.timeLabels(b.kind).depart.toLowerCase(),
                          time: change.patch.depart,
                        })
                      : tr("Cambio por revisar")}
                  </button>
                )}
              </div>
              {untimed &&
              !change &&
              b.canPropose &&
              (b.kind === "activity" || b.kind === "restaurant") &&
              !b.arrive ? (
                button("quick-time", tr("Añadir hora"), "tp-shortcut tp-untimed", b.id, {
                  symbol: "calendar",
                  name: tr("Añadir hora") + " · " + r.title,
                })
              ) : (
                <TicketShortcut booking={b} />
              )}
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
