import { Fragment } from "react";
import { TripI18n, tr } from "./i18n";
import { type Booking, type Fields } from "./model";
import { currentTrip, route, nameOf, me } from "./workspace";
import * as TripTerminalMaps from "./terminal-maps";
import { type ReactNode } from "react";
import { ensure } from "./client";
import { reservationarchive } from "./corrections";
import { shortDate, zoneCity, boardingPoints, bookingText, types, sources, titleOf } from "./format";
import * as TripAtlas from "./atlas";
import { additionalTicketLinks, documentActions } from "./documents";
import { button, Icon } from "./ui";
import { flightTimes, serviceName, mark } from "./Travel";
import { activateAction } from "./actions";
import { modal } from "./dialog";
import { connectionCards } from "./connections";
import * as TripFlightStatus from "./flight-status";
import { relatedLegs } from "./legs";
import { changeCard } from "./review";
export const passengerGuideLink = (
  <a className="button" href="/guia-filipinas" hrefLang="es" target="_blank" rel="noopener noreferrer">
    {TripI18n.lang !== "es"
      ? tr("Visados y derechos en Filipinas (guía en español)")
      : tr("Visados y derechos en Filipinas")}
  </a>
);
// Una escala se identifica por el aeropuerto del tramo, nunca por el título o la zona del viaje.
function hasPhilippinesGuide(booking: Booking) {
  const example = currentTrip().demo && booking.from === "Cebú" && booking.to === "Coron";
  return (
    booking.kind === "flight" &&
    (example ||
      (["from", "to"] as const).some((slot) =>
        ["CEB", "MNL", "USU"].includes(
          TripTerminalMaps.airportFor(booking[slot], currentTrip().places?.[booking.id]?.[slot]) || ""
        )
      ))
  );
}
export function destinationGuides(content: ReactNode) {
  return currentTrip().bookings.some(hasPhilippinesGuide) ? (
    content
  ) : (
    <details className="options destination-guides">
      <summary>{tr("Guías por destino")}</summary>
      {content}
    </details>
  );
}
export function ticketLink(b: Booking, css = "button") {
  if (!b.private?.attachment) return "";
  const ext = ensure(b.private.attachment.split(".").at(-1)).toUpperCase();
  const label =
    (b.ticketChanged ?? b.revision)
      ? b.kind === "car"
        ? tr("Descargar bono anterior al cambio")
        : tr("Descargar billete anterior al cambio")
      : b.kind === "car"
        ? tr("Descargar bono {ext}", { ext })
        : tr("Descargar billete {ext}", { ext });

  return (
    <a className={css} href={route("/documents/" + encodeURIComponent(b.id))}>
      {label}
    </a>
  );
}
export function reservationLink(url: string | undefined, label = tr("Abrir enlace de la reserva")) {
  if (!/^https?:\/\//i.test(url || "")) return "";
  return (
    <a className="button" href={url} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}
// The server sends private.links in this order and leaves out the source link for anyone but its contributor.
function bookingLinks(b: Booking) {
  const labels: Fields = {
    checkin: tr("Hacer el check-in"),
    directions: tr("Cómo llegar"),
    source: tr("Consultar fuente original (solo tú)"),
  };
  return (
    <>
      {reservationLink(b.private?.url)}
      {(b.private?.links || []).map((link) => (labels[link.kind] ? reservationLink(link.url, labels[link.kind]) : ""))}
    </>
  );
}
export function detail(id: string, fromDirectory = false) {
  const b = currentTrip().bookings.find((b) => b.id === id);
  if (!b) return reservationarchive(id);
  const schedule = [
    [tr("Fecha"), shortDate(b.date, true) + " · " + zoneCity(currentTrip().timezone)],
    [TripAtlas.timeLabels(b.kind).depart, b.kind !== "stay" && (b.depart || tr("Hora pendiente"))],
    [TripAtlas.timeLabels(b.kind).arrive, b.arrive],
    [TripAtlas.timeLabels(b.kind).arriveDate, b.arriveDate && shortDate(b.arriveDate, true)],
    [
      tr("Cierre de equipaje"),
      b.bagDropDate ? shortDate(b.bagDropDate, true) + " · " + b.bagDropCloses : b.bagDropCloses,
    ],
    [tr("Entrada"), b.kind === "stay" && (b.checkIn || tr("Hora pendiente"))],
    [tr("Salida del alojamiento"), b.checkOutDate && shortDate(b.checkOutDate, true)],
    [tr("Vuelo"), b.flightNumber],
    [tr("Barco"), b.ship],
    [tr("Camarote"), b.private?.cabin],
    [tr("Número de tren"), b.trainNumber],
    [tr("Andén de salida"), b.platform],
    ...(boardingPoints[b.kind] || []).map(([key, label]) => [label, bookingText(b, key)]),
    [tr("Equipaje incluido"), b.private?.baggageAllowance],
    [tr("Coche y asiento"), b.private?.seat],
    [tr("Oficina de recogida"), b.kind === "car" && b.from],
    [tr("Oficina de devolución"), b.kind === "car" && b.to],
    [tr("Instrucciones de recogida"), b.private?.pickupInstructions],
    [tr("Instrucciones de devolución"), b.private?.returnInstructions],
    [tr("Dirección o punto de encuentro"), b.private?.address],
    [tr("Plazas reservadas"), b.private?.partySize],
    [tr("Localizador"), b.private?.locator],
    [tr("Localizador común"), b.private?.groupLocator],
  ];
  const metadata = [
    [tr("Tipo"), types[b.kind]],
    [tr("Viajeros"), b.travelers.map(nameOf).join(", ")],
    [tr("Aportado por"), nameOf(b.contributor)],
    [tr("Fuente"), sources[b.source]],
    [tr("Proveedor"), b.provider],
    [tr("Nota privada"), b.private?.note],
  ];
  const list = (fields: ReactNode[][]) => (
    <dl>
      {fields
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <Fragment key={String(k)}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
    </dl>
  );
  const history = currentTrip().changes.filter((change) => change.booking === id);
  const bookingActions = (
    <>
      {ticketLink(b, "button primary")}
      {additionalTicketLinks(b)}
      {bookingLinks(b)}
      {b.travelers.includes(currentTrip().me) ? button("wallet", tr("Mi cartera"), "", id) : ""}
    </>
  );
  modal(
    titleOf(b),
    <>
      <div className="tp-booking-top">
        {mark(b)}
        <div>
          <strong>{serviceName(b)}</strong>
          <span>
            {tr("Viajeros")} · {b.travelers.map(nameOf).join(" · ")}
          </span>
        </div>
      </div>
      <div className="booking-summary">{list(schedule)}</div>
      {flightTimes(b)}
      {b.canPropose &&
        ["activity", "restaurant"].includes(b.kind) &&
        !b.arrive &&
        !history.some((h) => h.status === "pending") &&
        button("quick-time", b.depart ? tr("Editar hora") : tr("Añadir hora"), "tp-adjust", id, {
          symbol: "clock",
        })}
      {currentTrip().owner && b.canPropose && (
        <div className="tp-booker">
          <span>
            {tr("Añadido por")} <strong>{nameOf(b.contributor) || "—"}</strong>
          </span>
          <button type="button" onClick={activateAction} data-action="booker" data-id={id}>
            <Icon name="lock" />
            <span>{tr("Reservado por")}</span>
            <strong>{nameOf(b.booker?.member || "") || tr("Sin indicar")}</strong>
            <Icon name="edit" />
          </button>
        </div>
      )}
      {b.private?.attachment || b.private?.documents?.length ? (
        <>
          {button("ticket", tr("Billete"), "primary tp-adjust", id, { symbol: "ticket" })}
          <details className="tp-booking-files" open={fromDirectory}>
            <summary>{tr("Archivos, enlaces y cartera")}</summary>
            <div className="actions booking-actions">{bookingActions}</div>
          </details>
        </>
      ) : (
        <div className="actions booking-actions">{bookingActions}</div>
      )}
      {connectionCards(id)}
      {TripTerminalMaps.render(b, currentTrip().places?.[id])}
      {b.kind === "flight"
        ? TripFlightStatus.render(
            b.trackingNumber,
            b.date,
            b.trackingDate,
            me().role !== "viewer" ? button("mail", tr("Guardar un correo de alerta")) : null,
            b.travelers.includes(currentTrip().me)
          )
        : ""}
      {documentActions(b)}
      <div className="actions booking-extras">
        {hasPhilippinesGuide(b) ? passengerGuideLink : ""}
        {b.canPropose ? button("propose", tr("Corregir o cancelar"), "text-btn", id) : ""}
      </div>
      {relatedLegs(b, fromDirectory)}
      <details className="booking-info">
        <summary>{tr("Información de la reserva")}</summary>
        {list(metadata)}
        {b.kind === "flight" && b.private && me().role === "reviewer"
          ? button("mail-rule", tr("Regla de correo"), "", id)
          : ""}

        {["paste", "csv", "ics"].includes(b.source) &&
        b.private &&
        (!b.multiLeg || (b.multiLeg.position === 1 && b.contributor === currentTrip().me))
          ? button("pasted-source", tr("Ver aportación original"), "", id)
          : ""}
      </details>
      {history.length ? (
        <details className="booking-info">
          <summary>{tr("Historial de esta reserva")}</summary>
          {history.map((change) => changeCard(change, false))}
        </details>
      ) : (
        ""
      )}
    </>
  );
}
