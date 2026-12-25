import { activateAction } from "./actions";
import type { Booking, Change } from "./model";
import { me, nameOf, currentTrip } from "./workspace";
import {
  subjectText,
  sourceText,
  bodyText,
  titleOf,
  shortDate,
  receivedStamp,
  hourOf,
  types,
} from "./format";
import { tr } from "./i18n";
import { modal } from "./dialog";
import { Action, Icon } from "./ui";
import { ensure } from "./client";
import { connectionInfo, type LinkInfo } from "./timing";
import { serviceNumber, point, mark } from "./Travel";
import { changeReach, changeMargins, changeTable } from "./review";
import { linkLocations } from "./ConnectionPanel";

export const simpleSchedule = (c: Change) =>
  Object.keys(c.patch).every((k) =>
    [
      "depart",
      "arrive",
      "bagDropCloses",
      "flightNumber",
      "date",
      "arriveDate",
      "bagDropDate",
      "checkIn",
      "checkOutDate",
    ].includes(k),
  );

function linksFor(c: Change) {
  const trip = currentTrip();
  return trip.connections.flatMap((link) => {
    if (link.arriving !== c.booking && link.departing !== c.booking) return [];
    const before = connectionInfo(trip, link),
      after = connectionInfo(trip, link, c);
    if (!before || !after || (before.gross === after.gross && after.unknown === before.unknown)) return [];
    return [{ before, after }];
  });
}

function Column({ b, heading, links }: { b: Booking; heading: string; links: LinkInfo[] }) {
  return (
    <div>
      <strong>{heading}</strong>
      <span>{[serviceNumber(b) || types[b.kind], point(b)].filter(Boolean).join(" · ")}</span>
      <span>{shortDate(b.date, true)}</span>
      <b className="tp-side-hours">
        {hourOf(b) || tr("Hora pendiente")}
        {b.arrive && (
          <>
            {" "}
            <Icon name="arrow" /> {b.arrive}
          </>
        )}
      </b>
      {b.arriveDate && b.arriveDate !== b.date && (
        <span>
          {tr("Llegada")} · {shortDate(b.arriveDate, true)}
        </span>
      )}
      {b.kind === "flight" && (
        <>
          <span>{tr("Cierre de equipaje")}</span>
          <b>
            {b.bagDropDate ? shortDate(b.bagDropDate) + " · " : ""}
            {b.bagDropCloses || tr("Hora pendiente")}
          </b>
        </>
      )}
      {b.checkOutDate && (
        <>
          <span>{tr("Salida del alojamiento")}</span>
          <b>{shortDate(b.checkOutDate, true)}</b>
        </>
      )}
      {links.map((info) => (
        <div key={info.b.id} className="tp-link-impact">
          <span>
            {tr("Margen tras el traslado")}
            {links.length > 1 ? " · " + info.b.from : ""}
          </span>
          <b className={"tp-" + info.tone}>{info.text}</b>
        </div>
      ))}
    </div>
  );
}

function Compare({ b, c }: { b: Booking; c: Change }) {
  const links = linksFor(c);
  return (
    <div className="tp-columns">
      <Column b={b} heading={tr("Confirmado")} links={links.map((l) => l.before)} />
      <Column b={{ ...b, ...c.patch }} heading={tr("Propuesta")} links={links.map((l) => l.after)} />
    </div>
  );
}

export function ProposalCard({ b, c }: { b: Booking; c: Change }) {
  const links = linksFor(c);
  const stamp = receivedStamp(c.received);
  const raw = changeMargins(c, b);
  const reviewer = me().role === "reviewer";
  return (
    <article className="change pending tp-proposal" id={"proposal-" + c.id} tabIndex={-1}>
      <header>
        {mark(b)}
        <div>
          <small>
            {sourceText(c.source)} · {stamp}
          </small>
          <h3>{titleOf(b)}</h3>
        </div>
      </header>
      <div className="tp-pending-notice">
        <span>
          <Icon name="clock" />
          {tr("Propuesta pendiente")}
        </span>
        <p>{tr("La reserva conserva el horario confirmado hasta que se apruebe el cambio.")}</p>
        <small>{tr("Aún no se ha enviado ningún aviso al grupo.")}</small>
      </div>
      <Compare b={b} c={c} />
      {links.map(({ before, after }) => (
        <div key={before.b.id}>
          <button
            className="tp-impact-link"
            type="button"
            data-action="connection"
            data-id={before.b.id}
            onClick={activateAction}
          >
            <span>
              <strong>{tr("Efecto en la conexión")}</strong>
              {linkLocations(before)}
            </span>
            <Icon name="chevron" />
          </button>
          {after.tone === "late" && (
            <p className="tp-caution impact worse">
              <Icon name="alert" />
              {after.b.bagDropCloses
                ? tr("Llegarías después del cierre de equipaje.")
                : tr("Llegarías después de la salida.")}
            </p>
          )}
          {after.tone === "tight" && (
            <p className="tp-caution impact">
              <Icon name="alert" />
              {tr("El traslado podría dejarte sin margen. Comprueba la ruta.")}
            </p>
          )}
        </div>
      ))}
      {!links.length &&
        raw.map((m) => (
          <p key={m.text} className={"impact" + (m.worse ? " worse" : "")}>
            {m.text}
          </p>
        ))}
      <div className="tp-affected">
        <Icon name="users" />
        <p className="reach">{changeReach(c, b, false, true)}</p>
      </div>
      <details>
        <summary id={"change-source-" + c.id}>{tr("Ver fuente")}</summary>
        <strong>{subjectText(c.subject)}</strong>
        {changeTable(c, b, [tr("Vigente"), tr("Propuesto")], false)}
        {links.length > 0 &&
          raw.map((m) => (
            <p key={m.text} className={"impact" + (m.worse ? " worse" : "")}>
              {m.text}
            </p>
          ))}
        <p>{bodyText(c.body)}</p>
        {c.receipt && <Action action="mail-receipt" id={c.receipt} label={tr("Abrir mi correo original")} />}
      </details>
      {reviewer ? (
        <div className="actions decision-actions">
          <Action
            action="consider-approve"
            label={tr("Aprobar cambio")}
            className="primary"
            symbol="check"
            id={c.id}
          />
          <Action
            action="consider-decline"
            label={tr("Rechazar")}
            name={tr("Rechazar propuesta")}
            symbol="close"
            id={c.id}
          />
        </div>
      ) : (
        <p className="decision-note">
          {tr("Pendiente de aprobación por una persona con permiso de revisión.")}
        </p>
      )}
    </article>
  );
}

export function decisionDialog(id: string, action: string) {
  const trip = currentTrip();
  const c = ensure(trip.changes.find((item) => item.id === id));
  const b = ensure(trip.bookings.find((item) => item.id === c.booking));
  const undo = action === "undo",
    reopen = action === "reopen",
    approve = action === "approve";
  const heading = undo
    ? tr("Deshacer cambio")
    : reopen
      ? tr("Reabrir propuesta")
      : approve
        ? tr("Aprobar cambio")
        : tr("Rechazar propuesta");
  const projected = undo ? { ...b, ...c.previous } : { ...b, ...c.patch };
  modal(
    heading,
    <div className="tp-decision">
      <h3>{titleOf(b)}</h3>
      <p>{b.travelers.map(nameOf).join(" · ")}</p>
      {approve && simpleSchedule(c) ? (
        <Compare b={b} c={c} />
      ) : (
        <div className="tp-restore">
          {[
            serviceNumber(approve || undo ? projected : b),
            shortDate((approve || undo ? projected : b).date, true),
            hourOf(approve || undo ? projected : b) || tr("Hora pendiente"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      )}
      {approve &&
        !linksFor(c).length &&
        changeMargins(c, b).map((m) => (
          <p key={m.text} className={"impact" + (m.worse ? " worse" : "")}>
            {m.text}
          </p>
        ))}
      {approve && linksFor(c).some(({ after }) => after.tone === "late") && (
        <p className="tp-caution impact worse">
          <Icon name="alert" />
          {tr("El tiempo disponible no cubre el traslado. Comprueba las alternativas antes de aceptar.")}
        </p>
      )}
      <p>
        {undo
          ? tr(
              "Se recuperará el horario anterior y la propuesta volverá a quedar pendiente. Se conservarán los documentos y el historial.",
            )
          : reopen
            ? tr("La propuesta volverá a quedar pendiente. El horario actual se mantiene.")
            : approve
              ? tr("La aprobación actualiza TripPanel. La reserva con el proveedor sigue igual.")
              : tr("Se conservará el horario actual. La decisión quedará en el historial.")}
      </p>
      {(approve || undo) && (
        <p className="tp-confirm-alert">
          <Icon name="users" />
          {tr(
            "Las personas afectadas verán el cambio en TripPanel. Los avisos externos dependen de sus preferencias.",
          )}
        </p>
      )}
      <div className="actions-end">
        <Action action="close" label={tr("Volver")} />
        <Action
          action={action}
          className="primary"
          id={id}
          label={approve ? tr("Confirmar cambio") : heading}
        />
      </div>
    </div>,
  );
}
