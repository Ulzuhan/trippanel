import { useState } from "react";
import { activateAction } from "./actions";
import type { Change, Connection } from "./model";
import { currentTrip, me, nameOf } from "./workspace";
import { tr } from "./i18n";
import { shortDate, listText, titleOf, zoneCity } from "./format";
import { Icon, Action, form, control } from "./ui";
import { modal } from "./dialog";
import { ensure } from "./client";
import { dayLabel, connectionInfo, type LinkInfo, minuteText, atZone } from "./timing";
import { point } from "./Travel";
import { connectionDetail } from "./connections";

export function connectionTitle({ a, b }: LinkInfo) {
  if (a.kind === "flight" && b.kind === "flight") {
    const one = /\b[A-Z]{3}\b/.exec(a.arrivalTerminal || "")?.[0],
      two = /\b[A-Z]{3}\b/.exec(b.departureTerminal || "")?.[0];
    if (one && two && one !== two) return tr("Cambio de aeropuerto");
    if (
      ((one && one === two) || a.to === b.from) &&
      a.arrivalTerminal &&
      b.departureTerminal &&
      a.arrivalTerminal !== b.departureTerminal
    )
      return tr("Cambio de terminal");
  }
  return tr("Conexión en {place}", { place: b.from });
}

export function estimateTime(info: LinkInfo) {
  const { early, late, start } = info;
  if (!early || !late) return "";
  const stamp = (value: typeof early) =>
    [value.day !== start?.day && shortDate(value.day), value.clock].filter(Boolean).join(" ");
  return stamp(early) + (early.clock !== late.clock || early.day !== late.day ? "–" + stamp(late) : "");
}

export function deadlineName(info: LinkInfo) {
  return info.b.bagDropCloses ? tr("Cierre de equipaje") : tr("Salida");
}
export function linkLocations(info: LinkInfo) {
  const { a, b } = info;
  return (
    <span className="tp-via">
      <Icon name="car" />
      {point(a, true) || a.to}
      <Icon name="arrow" />
      {point(b) || b.from}
    </span>
  );
}

export function TimingGrid({ info, expanded = false }: { info: LinkInfo; expanded?: boolean }) {
  const { a, b, c, start, finish, gross, zone } = info;
  const high = c.maximum,
    low = c.minimum;
  const duration =
    low == null || high == null
      ? tr("Sin estimar")
      : tr("{n} min", { n: low === high ? low : low + "–" + high });
  const arrival =
    a.kind === "ferry"
      ? tr("Llegada del ferry")
      : a.kind === "flight"
        ? tr("Llegada del vuelo")
        : tr("Llegada");
  const range = estimateTime(info);
  const showDay = start?.day !== finish?.day;
  return (
    <>
      <div className="tp-grid-times">
        <div>
          <span>{arrival}</span>
          <strong>{start?.clock || a.arrive}</strong>
          {showDay && start && <small>{shortDate(start.day)}</small>}
        </div>
        <div className="tp-cross">
          <span>
            <Icon name="car" />
          </span>
          <small>{duration}</small>
        </div>
        <div>
          <span>{deadlineName(info)}</span>
          <strong>{finish?.clock || b.bagDropCloses || b.depart}</strong>
          {showDay && finish && <small>{shortDate(finish.day)}</small>}
        </div>
      </div>
      {(zone !== currentTrip().timezone || (start && finish && start.offset !== finish.offset)) && (
        <span className="tp-zone-note">
          {zoneCity(zone)} · {start?.offset}
          {start?.offset !== finish?.offset ? " → " + finish?.offset : ""}
        </span>
      )}
      {expanded && (
        <div className="tp-calculation">
          <div>
            {b.bagDropCloses ? tr("Tiempo hasta el cierre") : tr("Tiempo hasta la salida")}
            <b>
              {gross < 0 ? "−" : ""}
              {minuteText(gross)}
            </b>
          </div>
          {range && (
            <div>
              {tr("Llegada estimada")}
              <b>{range}</b>
            </div>
          )}
        </div>
      )}
      <strong className={"tp-result tp-" + info.tone}>
        <Icon name={info.tone === "ok" ? "check" : info.tone === "unknown" ? "clock" : "alert"} />
        {info.text}
      </strong>
    </>
  );
}

export function nextProposal(c: Connection) {
  const trip = currentTrip();
  return trip.changes.find(
    (change) =>
      change.status === "pending" &&
      change.kind === "proposal" &&
      (change.booking === c.departing || change.booking === c.arriving) &&
      !change.patch.cancelled &&
      trip.bookings.some((b) => b.id === change.booking && b.revision === change.base),
  );
}

export function ProposalHint({ change, info }: { change: Change; info?: LinkInfo }) {
  const b = currentTrip().bookings.find((item) => item.id === change.booking);
  if (!b) return null;
  const key = ["depart", "arrive", "checkIn", "bagDropCloses", "date", "flightNumber"].find(
    (k) => k in change.patch && change.patch[k] !== change.previous[k],
  );
  const times = key
    ? [change.previous[key] || tr("Hora pendiente"), change.patch[key] || tr("Hora pendiente")].join(" → ")
    : titleOf(b);
  const projected = info && connectionInfo(currentTrip(), info.c, change);
  return (
    <button
      className="tp-review-link notice alert"
      type="button"
      data-action="review-schedule"
      data-id={change.id}
      onClick={activateAction}
    >
      <Icon name="info" />
      <span>
        <strong>{change.patch.cancelled ? tr("Proponer cancelación") : tr("Nuevo horario propuesto")}</strong>
        <small>
          {!info && [shortDate(b.date), titleOf(b)].join(" · ") + " · "}
          {times}
          {projected ? " · " + projected.text : ""}
        </small>
      </span>
      <b>{tr("Revisar cambio")}</b>
      <Icon name="chevron" />
    </button>
  );
}

export function LinkPanel({ info, expanded = false }: { info: LinkInfo; expanded?: boolean }) {
  const change = !expanded && nextProposal(info.c);
  return (
    <section
      className={
        "tp-link-card tp-panel" +
        (expanded ? " tp-expanded" : " today-connection") +
        (info.tone === "late" || info.tone === "tight" || info.c.impact ? " risk" : "")
      }
    >
      <div className="tp-link-content">
        <div className="tp-section-title">
          <h2>{connectionTitle(info)}</h2>
          {!expanded && (
            <Action
              action="connection"
              id={info.b.id}
              label={tr("Ver cálculo")}
              className="text-btn"
              symbol="chevron"
            />
          )}
        </div>
        {linkLocations(info)}
        <TimingGrid info={info} expanded={expanded} />
      </div>
      {change && <ProposalHint change={change} info={info} />}
    </section>
  );
}

export function connectionDialog(id: string) {
  const trip = currentTrip();
  const c = ensure(trip.connections.find((c) => c.departing === id));
  const info = ensure(connectionInfo(trip, c));
  const { a, b } = info;
  const proposal = nextProposal(c);
  const projected = proposal && connectionInfo(trip, c, proposal);
  const shared = a.travelers.filter((s) => b.travelers.includes(s)).map(nameOf);
  const edit = me().role !== "viewer";
  const canSet =
    edit &&
    b.canPropose &&
    b.kind === "flight" &&
    !trip.changes.some((p) => p.booking === b.id && p.status === "pending");
  modal(
    tr("Conexión"),
    <div className="tp-link-sheet">
      <div className="tp-link-head">
        {dayLabel(info.start?.day || a.arriveDate || a.date)}
        <span>{tr("Confirmado")}</span>
      </div>
      <LinkPanel info={info} expanded />
      {edit && (
        <Action
          action="estimate"
          className="tp-adjust"
          symbol="edit"
          id={b.id}
          label={c.minimum === null ? tr("Estimar traslado") : tr("Ajustar traslado")}
        />
      )}
      {info.unknown && (
        <p className="tp-caution">
          {tr("La salida del vuelo no indica hasta cuándo puedes entregar el equipaje.")}
        </p>
      )}
      {canSet && info.unknown && (
        <Action
          action="quick-time"
          id={b.id}
          className="primary"
          symbol="bag"
          label={tr("Añadir cierre de equipaje")}
        />
      )}
      <p className="metadata">
        {connectionDetail(c)} {tr("La estimación no incluye el tráfico en directo.")}
      </p>
      {proposal && (
        <section className="tp-pending-link">
          <h3>{tr("Nuevo horario propuesto")}</h3>
          {projected ? (
            <div className="tp-columns">
              {[info, projected].map((version, i) => (
                <div key={i}>
                  <strong>{i === 0 ? tr("Confirmado") : tr("Propuesta")}</strong>
                  <span>{deadlineName(version)}</span>
                  <b>{version.finish?.clock}</b>
                  <div className="tp-link-impact">
                    <span>{tr("Margen tras el traslado")}</span>
                    <b className={"tp-" + version.tone}>{version.text}</b>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="metadata">{tr("Revisa la conexión al confirmar los cambios.")}</p>
          )}
          <Action
            action="review-schedule"
            id={proposal.id}
            className="text-btn"
            label={tr("Revisar cambio")}
            symbol="arrow"
          />
        </section>
      )}
      <details>
        <summary>{tr("Detalles de la conexión")}</summary>
        <p>
          {tr("Viajeros")} · {listText(shared)}
        </p>
        <p>
          {a.multiLeg?.id && a.multiLeg.id === b.multiLeg?.id
            ? tr("Tramos guardados en un mismo billete.")
            : tr("Tramos guardados en reservas distintas.")}
        </p>
        {[a, b].map((item) => (
          <Action
            key={item.id}
            action="link-detail"
            id={item.id}
            label={titleOf(item)}
            className="text-btn"
          />
        ))}
        {canSet && !info.unknown && (
          <Action
            action="quick-time"
            id={b.id}
            className="text-btn"
            label={tr("Editar cierre de equipaje")}
          />
        )}
      </details>
    </div>,
  );
}

function VisitTime({ initial }: { initial: string }) {
  const [removed, setRemoved] = useState(false);
  // Emptying a native time field can keep it in WebKit's partial-input
  // validation state. Send an explicit blank only if the user asks to clear it.
  return (
    <>
      {removed ? (
        <>
          <input type="hidden" name="time" value="" />
          <p className="full" role="status">
            {tr("Hora pendiente")}
          </p>
        </>
      ) : (
        control("time", tr("Hora de inicio (opcional)"), "time", initial)
      )}
      <p className="metadata full">
        {tr("Deja la hora en blanco si aún no la sabes. 00:00 indica medianoche.")}
      </p>
      {initial && (
        <button className="text-btn" type="button" onClick={() => setRemoved(!removed)}>
          {removed ? tr("Editar hora") : tr("Quitar hora")}
        </button>
      )}
    </>
  );
}

export function quickTimeDialog(id: string) {
  const trip = currentTrip();
  const b = ensure(trip.bookings.find((b) => b.id === id && b.canPropose));
  const confirm = me().role === "reviewer",
    flight = b.kind === "flight";
  const zone = (flight && b.departureTimezone) || trip.timezone;
  const marks = trip.bookingInstants[b.id];
  const airport = flight ? atZone(marks?.bagDropCloses ?? marks?.depart, zone) : null;
  modal(
    flight ? tr("Cierre de equipaje") : tr("Hora de inicio"),
    <>
      <p>
        <b>{titleOf(b)}</b> · {zoneCity(zone)}
      </p>
      {form(
        "quick-time",
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={b.revision} />
          <input type="hidden" name="confirm" value={confirm ? "yes" : "no"} />
          {flight ? (
            <>
              {control(
                "date",
                tr("Fecha del cierre de equipaje"),
                "date",
                airport?.day || b.bagDropDate || b.date,
                true,
              )}
              {control(
                "bagDropCloses",
                tr("Cierre de equipaje"),
                "time",
                b.bagDropCloses ? airport?.clock || b.bagDropCloses : "",
                true,
              )}
            </>
          ) : (
            <VisitTime initial={b.depart || ""} />
          )}
          <p className="metadata full">
            {confirm
              ? tr("Se actualizará el horario en TripPanel para quienes comparten la reserva.")
              : tr("La propuesta se revisará en Cambios antes de actualizar la agenda.")}
          </p>
        </>,
        confirm ? tr("Confirmar horario") : tr("Guardar propuesta"),
      )}
    </>,
  );
}
