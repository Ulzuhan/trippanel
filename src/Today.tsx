import { currentTrip, me, route } from "./workspace";
import { shortDate, titleOf, hourOf, countdown, types } from "./format";
import { agenda, dayRail } from "./agenda";
import {
  boardingDocuments,
  personalSchedule,
  todayTicket,
  todayStatus,
  todayNotices,
  peopleCard,
} from "./departures";
import { lastCopy, offlineCard } from "./downloads";
import { tr, trn } from "./i18n";
import { Action, Icon } from "./ui";
import type { Booking, Milestone } from "./model";
import { Cover } from "./Cover";
import { connectionInfo } from "./timing";
import { LinkPanel, nextProposal, ProposalHint } from "./ConnectionPanel";
import { Endpoints, serviceName } from "./Travel";
import { activateAction } from "./actions";
import * as TripAtlas from "./atlas";
import { directions } from "./map";

function nextConnection(events: Milestone[], day: string) {
  const trip = currentTrip(),
    first = events[0];
  if (!first) return null;
  const due = new Set(
    events.filter((e) => e.key === "bagDropCloses" || e.key === "depart").map((e) => e.b.id),
  );
  const links = trip.connections.filter((c) => {
    if (!due.has(c.departing)) return false;
    const info = connectionInfo(trip, c);
    if (!info) return false;
    // An intervening stay or independent journey is not the airport transfer.
    const start = info.a.arriveDate || info.a.date;
    const end = info.b.bagDropDate || info.b.date;
    if (start === end || c.minimum != null || c.impact) return true;
    return !trip.bookings.some(
      (b) =>
        b.id !== c.arriving &&
        b.id !== c.departing &&
        b.travelers.includes(trip.me) &&
        b.kind === "stay" &&
        b.date >= start &&
        b.date < end,
    );
  });
  const current =
    links.find((c) => c.day === day && c.impact) ||
    links.find((c) => c.arriving === first.b.id || c.departing === first.b.id) ||
    links.find((c) => c.day === day);
  return current && connectionInfo(trip, current);
}

function NextLeg({ next, stamp, now }: { next?: Milestone; stamp: string; now: number }) {
  if (!next) return todayTicket(next, stamp, now);
  const trip = currentTrip(),
    b = next.b;
  const moving = next.key === "arrive" && Boolean(b.depart);
  const future = next.day !== stamp.slice(0, 10);
  const start = trip.bookingInstants[b.id]?.depart;
  const end = trip.bookingInstants[b.id]?.arrive;
  const seconds =
    trip.demo && end != null
      ? end - (Date.parse(next.stamp + ":00Z") - Date.parse(stamp + ":00Z")) / 1000
      : now;
  const progress =
    moving && start != null && end != null && end > start
      ? Math.max(0, Math.min(1, (seconds - start) / (end - start)))
      : null;
  const ticket = boardingDocuments(b)[0];
  const stop = TripAtlas.bookingStops([b], trip.places).find((s) => s.slot === next.slot);
  const cutoff = next.key === "bagDropCloses";
  const label = moving && !b.location && b.kind !== "car" ? tr("En trayecto") : types[b.kind];
  return (
    <article className="ticket today-ticket tp-next" aria-label={titleOf(b)}>
      <div className="tp-hero">
        {trip.demo ? (
          <img className="tp-scenery" src="/coron.webp" alt="" fetchPriority="high" />
        ) : (
          <Cover seed={trip.id} eager />
        )}
        <div className="tp-hero-caption ticket-heading">
          <span className={"tp-state" + (moving ? " moving" : "")}>
            <i />
            {label}
            {((future && !moving) || b.kind === "car") && " · " + shortDate(next.day)}
          </span>
          <button
            type="button"
            data-action="detail"
            data-id={b.id}
            onClick={activateAction}
            aria-label={tr("Ver reserva") + " · " + serviceName(b)}
          >
            <Icon name={b.kind} />
            <span>{serviceName(b)}</span>
            <Icon name="upRight" />
          </button>
        </div>
        <Endpoints b={b} compact active={next.key} />
        {cutoff && (
          <div className="tp-cutoff ticket-milestone">
            <Icon name="bag" />
            <span>{next.label}</span>
            <time dateTime={next.stamp} aria-current="step" className="time">
              {next.when}
            </time>
            {b.bagDropDate && <span>· {shortDate(next.day)}</span>}
          </div>
        )}
      </div>
      <div className="tp-next-bottom">
        <div className="tp-eta">
          <div>
            <Icon name="clock" />
            <span className="tp-next-count">
              {!cutoff && <span>{next.label}</span>}{" "}
              <b data-countdown={next.stamp} data-instant={next.instant ?? ""}>
                {countdown(stamp, next.stamp, next.instant, now)}
              </b>
            </span>
          </div>
          {progress !== null && (
            <progress
              value={progress}
              max={1}
              data-start={start}
              data-end={end}
              aria-label={tr("Progreso del trayecto")}
            />
          )}
        </div>
        {ticket ? (
          <div className="tp-fast">
            <Action
              action="ticket"
              id={b.id}
              className={ticket.previous ? "tp-previous" : "primary"}
              symbol="ticket"
              label={ticket.previous ? tr("Billete anterior") : tr("Abrir billete")}
            />
            {!ticket.previous && (
              <a
                className="tp-direct"
                href={route("/documents/" + encodeURIComponent(ticket.id) + "?open=1")}
                target="_blank"
                rel="noopener noreferrer"
                data-boarding=""
                title={tr("Abrir archivo original")}
                aria-label={tr("Abrir archivo original")}
              >
                <Icon name="upRight" />
              </a>
            )}
          </div>
        ) : stop ? (
          directions(stop)
        ) : (
          <Action
            action="ticket-detail"
            id={b.id}
            label={tr("Detalles")}
            className="primary"
            symbol="notes"
          />
        )}
      </div>
    </article>
  );
}

function DayPlan({ personal, day, stamp }: { personal: Booking[]; day: string; stamp: string }) {
  return (
    <section className="tp-panel today-journey tp-day">
      <div className="tp-section-title">
        <h2>{tr("Agenda de hoy")}</h2>
        <Action
          action="trip-day"
          id={day}
          label={tr("Viaje")}
          name={tr("Ver el día en Viaje")}
          symbol="arrow"
          className="text-btn"
        />
      </div>
      {agenda(personal, day, (rows) => dayRail(rows, day, stamp))}
      <Action
        action="trip-day"
        label={tr("Ver viaje completo")}
        symbol="arrow"
        className="text-btn tp-day-end"
      />
    </section>
  );
}

export function Today() {
  const { personal, stamp, now, events } = personalSchedule();
  const day = stamp.slice(0, 10);
  const upcoming = new Set(events.map((e) => e.b.id));
  const relevant = personal.filter((b) => {
    const end = b.checkOutDate || b.arriveDate || b.date;
    return upcoming.has(b.id) || end > day || (end === day && (!hourOf(b) || b.kind === "stay"));
  });
  const copy = lastCopy(),
    trip = currentTrip();
  const empty = !trip.bookings.length && !trip.planned?.length && me().role !== "viewer" && !copy;
  const link = nextConnection(events, day);
  const change = link && nextProposal(link.c);
  const ids = new Set(relevant.map((b) => b.id));
  const other = trip.changes.filter(
    (p) => p.status === "pending" && ids.has(p.booking) && p.id !== change?.id,
  );
  const airport = trip.bookings.some(
    (b) =>
      b.private?.attachment ||
      b.private?.documents?.length ||
      (b.travelers.includes(trip.me) && ["flight", "ferry", "train", "cruise"].includes(b.kind)),
  );
  return (
    <div className="tp-today">
      <div className="today-next">
        <NextLeg next={events[0]} stamp={stamp} now={now} />
        {link && <LinkPanel info={link} />}
        {other.length > 0 && (
          <div className="tp-panel tp-proposals">
            <ProposalHint change={other[0]} />
            {other.length > 1 && (
              <Action
                action="tab"
                id="Cambios"
                label={trn(other.length, "1 cambio por revisar", "{n} cambios por revisar")}
                className="text-btn"
              />
            )}
          </div>
        )}
        {copy?.stale && offlineCard(copy)}
      </div>
      {!empty && <DayPlan personal={personal} day={day} stamp={stamp} />}
      <div className="tp-today-tools">
        <p className="metadata today-clock" data-today-clock={stamp}>
          {todayStatus(stamp)}
        </p>
        <div>
          {airport && <Action action="airport" symbol="flight" label={tr("Modo aeropuerto")} />}
          {!empty && <Action action="directory" label={tr("Reservas y billetes")} symbol="list" />}
        </div>
      </div>
      <aside className="tp-today-support">
        {todayNotices(relevant)}
        {!empty && !copy?.stale && offlineCard(copy)}
        {peopleCard()}
      </aside>
    </div>
  );
}
