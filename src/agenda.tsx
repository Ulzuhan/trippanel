import { activateAction } from "./actions";
import { Fragment } from "react";
import { type AgendaRow, type Booking, type Connection } from "./model";
import * as TripAtlas from "./atlas";
import { type ReactNode } from "react";
import {
  hourOf,
  boardingPoints,
  types,
  shortDate,
  bookingText,
  titleOf,
  longDate,
  bookingActionName,
} from "./format";
import { tr } from "./i18n";
import { legLabel } from "./legs";
import { nameOf, currentTrip } from "./workspace";
import { button, icon } from "./ui";
import { connectionGap } from "./connections";
type RailItem = { time: string; rank: number; opens?: boolean | string; closes?: boolean } & (
  | { type: "booking"; r: AgendaRow; b: Booking }
  | { type: "event"; b: Booking; title: string; place: string }
  | { type: "now"; b?: undefined }
  | { type: "gap"; c: Connection; b?: undefined }
);
function inPort(b: Booking, day: string, visibleIds: Set<string>) {
  return (
    b.portCall &&
    !b.portCall.overlap &&
    visibleIds?.has(b.portCall.next) &&
    (b.arriveDate || b.date) < day &&
    day < b.portCall.date
  );
}
export function inProgress(b: Booking, day: string, visibleIds: Set<string>) {
  return Boolean(
    day &&
    b.date < day &&
    ((b.kind === "stay" && day <= b.checkOutDate) ||
      ((TripAtlas.visits[b.kind] || b.kind === "car" || b.kind === "cruise") && day < b.arriveDate) ||
      inPort(b, day, visibleIds))
  );
}
export function agenda(
  bookings: Booking[],
  selectedDay = "",
  shape: ((rows: AgendaRow[]) => ReactNode) | null = null
) {
  const visibleIds = new Set(bookings.map((b) => b.id));
  const schedule = bookings.filter(
    (b) =>
      !selectedDay ||
      b.date === selectedDay ||
      b.arriveDate === selectedDay ||
      b.bagDropDate === selectedDay ||
      inProgress(b, selectedDay, visibleIds)
  );
  const isArrival = (b: Booking) => Boolean(selectedDay && b.arriveDate === selectedDay && b.date !== selectedDay);
  const cutoff = (b: Booking) => Boolean(selectedDay && b.bagDropDate === selectedDay && b.date !== selectedDay);
  const ongoing = (b: Booking) => inProgress(b, selectedDay, visibleIds);
  const dayOf = (b: Booking) => (ongoing(b) || cutoff(b) ? selectedDay : isArrival(b) ? b.arriveDate : b.date);
  const timeOf = (b: Booking) =>
    cutoff(b) ? b.bagDropCloses : ongoing(b) ? "" : isArrival(b) ? b.arrive : hourOf(b);
  if (!schedule.length) {
    return <p className="empty">{tr("Aún no hay reservas en esta vista.")}</p>;
  }
  const sorted = schedule.sort(
    (a, b) => dayOf(a).localeCompare(dayOf(b)) || (timeOf(a) || "99").localeCompare(timeOf(b) || "99")
  );
  const rows = sorted.map((b) => {
    const point = boardingPoints[b.kind]?.[isArrival(b) ? 1 : 0];
    const before = [
      cutoff(b)
        ? tr("Cierre de equipaje")
        : isArrival(b)
          ? TripAtlas.timeLabels(b.kind).arrive
          : ongoing(b) && b.checkOutDate === selectedDay
            ? tr("Salida del alojamiento")
            : b.kind === "car" && !ongoing(b)
              ? tr("Recogida del coche")
              : types[b.kind],
      b.kind === "stay" && !ongoing(b) && !b.checkIn && tr("Hora pendiente"),
      b.kind === "stay" && b.checkOutDate && tr("Hasta el {date}", { date: shortDate(b.checkOutDate) }),
      cutoff(b) && tr("Salida el {date} a las {time}.", { date: shortDate(b.date), time: b.depart }),
      !cutoff(b) &&
        !isArrival(b) &&
        b.bagDropDate &&
        tr("Cierre de equipaje el {date} a las {time}.", {
          date: shortDate(b.bagDropDate),
          time: b.bagDropCloses,
        }),
      b.flightNumber || b.trainNumber || b.ship,
      b.kind === "cruise" &&
        ongoing(b) &&
        (inPort(b, selectedDay, visibleIds) ? tr("En puerto") : tr("Día de navegación")),
      legLabel(b),
      b.platform && tr("Andén {platform}", { platform: b.platform }),
      point && bookingText(b, point[0]) && point[1] + " " + bookingText(b, point[0]),
    ];
    const arriveVerb =
      b.kind === "car" ? tr("Devolución") : TripAtlas.visits[b.kind] ? tr("Termina") : tr("Llega");
    const arriveNote =
      !cutoff(b) &&
      b.arrive &&
      !inPort(b, selectedDay, visibleIds) &&
      (b.arriveDate && b.arriveDate !== b.date
        ? tr("{verb} {date} a las {time}", { verb: arriveVerb, date: shortDate(b.arriveDate), time: b.arrive })
        : tr("{verb} a las {time}", { verb: arriveVerb, time: b.arrive }));
    return {
      b,
      day: dayOf(b),
      time: timeOf(b),
      arrival: isArrival(b),
      ongoing: ongoing(b),
      title: inPort(b, selectedDay, visibleIds) ? tr("Escala en {place}", { place: b.to }) : titleOf(b),
      before: before.filter(Boolean),
      arriveNote,
      travelers: b.travelers.map(nameOf).join(", "),
    };
  });
  if (shape) return shape(rows);
  let last = "";
  return rows.map((r) => {
    const day = last !== r.day ? <p className="days">{longDate(r.day)}</p> : "";
    last = r.day;
    return (
      <Fragment key={r.b.id}>
        {day}
        <div className="row">
          <time>{r.time || "—"}</time>
          <div className="row-body">
            <h3>{r.title}</h3>
            <small>{[...r.before, r.arriveNote, r.travelers].filter(Boolean).join(" · ")}</small>
          </div>
          {button("detail", tr("Ver"), "text-btn", r.b.id, { name: bookingActionName(r.title, r.day) })}
        </div>
      </Fragment>
    );
  });
}
export function dayRail(rows: AgendaRow[], day: string, stamp: string) {
  // Una línea por hora del día: gruesa mientras se viaja, punteada mientras se espera.
  const isToday = stamp.slice(0, 10) === day,
    now = stamp.slice(11);
  const timed: RailItem[] = [],
    untimed: { r: AgendaRow }[] = [],
    moving = new Set<string>();
  for (const r of rows) {
    const { b } = r;
    if (!r.time) {
      untimed.push({ r });
      continue;
    }
    const arrivesToday =
      !r.arrival && b.kind !== "stay" && b.arrive && b.arrive !== r.time && (b.arriveDate || b.date) === day;
    timed.push({ type: "booking", rank: 3, time: r.time, r, b, opens: arrivesToday, closes: r.arrival });
    if (r.arrival) moving.add(b.id);
    if (!r.arrival && !b.bagDropDate && b.date === day && b.bagDropCloses && b.bagDropCloses !== r.time) {
      timed.push({
        type: "event",
        rank: 2,
        time: b.bagDropCloses,
        b,
        title: tr("Cierre de equipaje"),
        place: b.from,
      });
    }
    if (arrivesToday) {
      timed.push({
        type: "event",
        rank: 1,
        time: b.arrive,
        b,
        closes: true,
        title: TripAtlas.timeLabels(b.kind).arrive,
        place: b.to || b.location,
      });
    }
  }
  // El reloj ya está junto al billete. Ponemos la marca en la agenda cuando
  // separa las actividades pasadas de las próximas o hay un tramo en curso.
  if (isToday && (moving.size || timed.some((item) => item.time <= now))) {
    timed.push({ type: "now", rank: 0, time: now });
  }
  timed.sort((a, b) => a.time.localeCompare(b.time) || a.rank - b.rank);
  for (const c of currentTrip().connections.filter((item) => item.day === day)) {
    const index = timed.findIndex((item) => item.b?.id === c.departing);
    if (index >= 0) timed.splice(index, 0, { type: "gap", c, time: "", rank: 0 });
  }
  const last = timed.length - 1;
  const lines = timed.map((item, index) => {
    if (item.b && item.closes) moving.delete(item.b.id);
    if (item.b && item.opens) moving.add(item.b.id);
    const css = [
      index === last ? "end" : moving.size ? "move" : "wait",
      isToday && item.time && item.type !== "now" && item.time < now ? "past" : "",
    ].join(" ");
    const mark = <i aria-hidden="true"></i>;
    if (item.type === "now") {
      return (
        <div className={`rail-item now ${css}`}>
          <time data-now="">{item.time}</time>
          {mark}
          <div className="row-body">
            <strong>{tr("Ahora")}</strong>
          </div>
        </div>
      );
    }
    if (item.type === "gap") {
      return (
        <div className={`rail-item gap ${css}`}>
          <span></span>
          {mark}
          <div className={`row-body rail-gap${item.c.impact ? " at-risk" : ""}`}>{connectionGap(item.c)}</div>
        </div>
      );
    }
    if (item.type === "event") {
      return (
        <div className={`rail-item minor ${css}`}>
          <time>{item.time}</time>
          {mark}
          <div className="row-body">
            <strong>{item.title}</strong>
            <small>{item.place || ""}</small>
          </div>
        </div>
      );
    }
    const { r } = item;
    return (
      <div key={index} className={`row rail-item ${css}`}>
        <time>{r.time}</time>
        {mark}
        <div className="row-body">
          <h3>{r.title}</h3>
          <small>
            {[...r.before, item.opens || r.arrival ? "" : r.arriveNote, r.travelers].filter(Boolean).join(" · ")}
          </small>
        </div>
        {dayDetail(r)}
      </div>
    );
  });
  const loose = untimed.map(({ r }) => (
    <div key={r.b.id} className="row">
      <time>—</time>
      <div className="row-body">
        <h3>{r.title}</h3>
        <small>{[...r.before, r.arriveNote, r.travelers].filter(Boolean).join(" · ")}</small>
      </div>
      {dayDetail(r)}
    </div>
  ));
  return (
    <>
      {lines.length ? <div className="rail">{lines}</div> : ""}
      {loose}
    </>
  );
}
function dayDetail(row: AgendaRow) {
  return (
    <button
      type="button"
      className="text-btn day-detail"
      id={`day-detail-${row.b.id}`}
      data-action="detail"
      onClick={activateAction}
      data-id={row.b.id}
      aria-label={bookingActionName(row.title, row.day)}
    >
      {icon("chevron")}
    </button>
  );
}
