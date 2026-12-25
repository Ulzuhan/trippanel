import { activateAction } from "./actions";
import type { Booking } from "./model";
import { Icon } from "./ui";
import { tr } from "./i18n";
import { currentTrip } from "./workspace";
import { shortDate, hourOf, types, titleOf } from "./format";
import { atZone, duration, dayDistance } from "./timing";

export function serviceNumber(b: Booking) {
  return (b.flightNumber || b.trainNumber || b.ship || "").replace(/^([A-Z]{2,3})(\d{1,4})$/, "$1 $2");
}
export function serviceName(b: Booking) {
  return [b.provider, serviceNumber(b)].filter(Boolean).join(" · ") || types[b.kind];
}

export function point(b: Booking, end = false) {
  const pier = end ? b.arrivalPier : b.departurePier;
  if (pier) return /^\d/.test(pier) ? tr("Muelle {n}", { n: pier }) : pier;
  if (!end && b.platform) return tr("Andén {platform}", { platform: b.platform });
  return (end ? b.arrivalTerminal : b.departureTerminal) || "";
}

export function mark(b: Booking) {
  return (
    <span className="tp-mark" data-kind={b.kind}>
      <Icon name={b.kind} />
    </span>
  );
}

export function airportClock(b: Booking, end = false) {
  const field = end ? "arrive" : "depart";
  const zone = end ? b.arrivalTimezone : b.departureTimezone;
  if (!zone || zone === currentTrip().timezone) return null;
  return atZone(currentTrip().bookingInstants[b.id]?.[field], zone);
}

export function Endpoints({
  b,
  compact = false,
  historical = false,
  active = "",
}: {
  b: Booking;
  compact?: boolean;
  historical?: boolean;
  active?: string;
}) {
  const start = hourOf(b),
    finish = b.arrive;
  const elapsed = historical ? "" : duration(currentTrip(), b);
  const overnight = b.arriveDate && b.arriveDate !== b.date ? dayDistance(b.date, b.arriveDate) : 0;
  const node = (end: boolean) => {
    const field = end ? "arrive" : b.kind === "stay" ? "checkIn" : "depart";
    const day = end ? b.arriveDate || b.date : b.date;
    const value = end ? finish : start;
    const place = end && b.location ? tr("Fin") : b.location || (end ? b.to : b.from);
    const local = !historical && airportClock(b, end);
    const current = active === field;
    return (
      <div className={"tp-extreme" + (end ? " tp-end" : "") + (current ? " ticket-milestone" : "")}>
        {value ? (
          <time
            className={"tp-hour" + (current ? " time" : "")}
            dateTime={day + "T" + value}
            aria-current={current ? "step" : undefined}
          >
            {value}
          </time>
        ) : (
          !end && <span>{tr("Hora pendiente")}</span>
        )}

        <strong dir="auto">{place}</strong>
        {point(b, end) && <small>{point(b, end)}</small>}
        {(!compact || overnight > 0) && (
          <small>
            {shortDate(day, !compact)}
            {end && overnight > 0 && <b className="tp-plus-day"> +{overnight}</b>}
          </small>
        )}
        {local && (
          <small>
            {local.clock} · {local.offset}
            {local.day !== day ? " · " + shortDate(local.day) : ""}
          </small>
        )}
      </div>
    );
  };
  return (
    <div className={"tp-endpoints" + (b.location && !finish ? " tp-single" : "")}>
      {node(false)}
      {(!b.location || finish) && (
        <>
          <div className="tp-cross">
            <span>
              <Icon name={b.kind} />
            </span>
            {elapsed && <small>{elapsed}</small>}
          </div>
          {node(true)}
        </>
      )}
    </div>
  );
}

export function flightTimes(b: Booking) {
  if (b.kind !== "flight" || !b.travelers.includes(currentTrip().me)) return null;
  const there = airportClock(b, true),
    here = airportClock(b);
  if (!there && !here) return null;
  return (
    <div className="tp-both-zones">
      <h3>{tr("Hora local de cada aeropuerto")}</h3>
      {([false, true] as const).map((end) => {
        const t = atZone(
          currentTrip().bookingInstants[b.id]?.[end ? "arrive" : "depart"],
          (end ? b.arrivalTimezone : b.departureTimezone) || currentTrip().timezone,
        );
        if (!t) return null;
        return (
          <div key={String(end)}>
            <span>{end ? b.to : b.from}</span>
            <strong>
              {shortDate(t.day)} · {t.clock} <small>{t.offset}</small>
            </strong>
          </div>
        );
      })}
    </div>
  );
}

export function TicketShortcut({ booking: b, className = "" }: { booking: Booking; className?: string }) {
  const usable =
    !!(b.private?.attachment && !(b.ticketChanged ?? b.revision)) ||
    b.private?.documents?.some((d) => !d.previous);
  if (!usable)
    return (
      <span className="tp-plain-arrow">
        <Icon name="chevron" />
      </span>
    );
  const label = tr("Abrir billete");
  const key = "ticket";
  return (
    <button
      type="button"
      data-action={key}
      data-id={b.id}
      className={"tp-shortcut " + className}
      onClick={activateAction}
      title={label}
      aria-label={label + " · " + titleOf(b) + " · " + shortDate(b.date, true)}
    >
      <Icon name="ticket" />
    </button>
  );
}
