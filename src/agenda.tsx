import { activateAction } from "./actions";
import { Fragment } from "react";
import { type AgendaRow, type Booking } from "./model";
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
import { button, Icon } from "./ui";

import { atZone, connectionInfo } from "./timing";
import { estimateTime } from "./ConnectionPanel";
import { point, serviceName, serviceNumber } from "./Travel";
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
    (a, b) =>
      dayOf(a).localeCompare(dayOf(b)) ||
      (timeOf(a) || (ongoing(a) ? "" : "99")).localeCompare(timeOf(b) || (ongoing(b) ? "" : "99")),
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
  const now = stamp.slice(11);
  type Item = {
    id: string;
    key: string;
    time: string;
    kind: string;
    title: string;
    subtitle: string;
    ongoing?: boolean;
    pending?: boolean;
    rank: number;
    action: string;
    warning?: string;
  };
  const items: Item[] = [];
  const trip = currentTrip();
  for (const r of rows) {
    const { b } = r,
      arrival = b.arriveDate || b.date;
    const moving =
      !b.location && !!b.arrive && (b.date < day || b.depart <= now) && (arrival > day || b.arrive >= now);
    const cutoff = b.bagDropDate === day && day !== b.date;
    const title = cutoff
      ? tr("Cierre de equipaje")
      : r.arrival
        ? [TripAtlas.timeLabels(b.kind).arrive, b.to || b.location].join(" · ")
        : b.kind === "stay" && b.provider
          ? b.provider
          : r.title;
    const subtitle = cutoff
      ? [serviceNumber(b), shortDate(b.date), b.depart].filter(Boolean).join(" · ")
      : r.arrival
        ? point(b, true) || serviceName(b)
        : b.kind === "stay" && b.provider
          ? b.location + " · " + types.stay
          : [
              serviceName(b),
              r.arriveNote && arrival !== day ? r.arriveNote : "",
              r.ongoing && r.before.join(" · "),
            ]
              .filter(Boolean)
              .join(" · ");
    items.push({
      id: b.id,
      key: b.id,
      kind: cutoff ? "bag" : r.arrival ? "pin" : b.kind,
      time: r.time,
      title,
      subtitle,
      ongoing: moving || r.ongoing,
      pending: !r.time && !r.ongoing,
      rank: 3,
      action: "detail",
    });
    if (b.date === day && !b.bagDropDate && b.bagDropCloses && b.bagDropCloses !== r.time)
      items.push({
        id: b.id,
        key: b.id + "-bag",
        time: b.bagDropCloses,
        kind: "bag",
        title: tr("Cierre de equipaje"),
        subtitle: serviceNumber(b) || b.from,
        rank: 2,
        action: "milestone",
      });
    if (!r.arrival && b.date === day && b.arrive && b.arrive !== r.time && arrival === day)
      items.push({
        id: b.id,
        key: b.id + "-end",
        time: b.arrive,
        kind: "pin",
        title: [TripAtlas.timeLabels(b.kind).arrive, b.to || b.location].join(" · "),
        subtitle: point(b, true) || serviceNumber(b),
        rank: 1,
        action: "milestone",
      });
  }
  for (const c of trip.connections) {
    if (c.day !== day) continue;
    const info = connectionInfo(trip, c);
    if (!info) continue;
    const range = estimateTime(info);
    // Sort estimated milestones on the trip clock, even if the connection
    // itself is in another time zone.
    const t = trip.bookingInstants[c.arriving]?.arrive;
    const first = t != null && c.minimum != null ? atZone(t + c.minimum * 60, trip.timezone) : null;
    items.push({
      id: c.departing,
      key: c.departing + "-link",
      time: first?.day === day ? first.clock : "",
      kind: "car",
      title: point(info.b) || info.b.from,
      subtitle: range
        ? tr("Llegada estimada") +
          " · " +
          range +
          (info.zone !== trip.timezone ? " · " + info.early?.offset : "")
        : info.text,
      rank: 1.5,
      action: "connection",
      warning: c.impact || "",
    });
  }
  items.sort(
    (a, b) =>
      (a.time || (a.ongoing ? "" : "99")).localeCompare(b.time || (b.ongoing ? "" : "99")) || a.rank - b.rank,
  );
  return (
    <div className="tp-rail">
      {items.map((item) => (
        <button
          type="button"
          key={item.key}
          data-id={item.id}
          id={"day-detail-" + item.key}
          className={
            "tp-event" +
            (item.ongoing ? " tp-active" : "") +
            (item.action === "detail" ? " row" : "") +
            (item.action === "connection" ? " rail-gap" : "")
          }
          data-action={item.action}
          onClick={activateAction}
        >
          <time>{item.time || "—"}</time>
          <span className="tp-mark" data-kind={item.kind}>
            <Icon name={item.kind} />
          </span>
          <span className="tp-event-copy">
            <strong dir="auto">{item.title}</strong>
            <small>{item.subtitle}</small>
            {item.pending && <small className="tp-warning">{tr("Hora pendiente")}</small>}
            {item.warning && <small className="tp-warning">{item.warning}</small>}
          </span>
          <Icon name="chevron" />
        </button>
      ))}
    </div>
  );
}
