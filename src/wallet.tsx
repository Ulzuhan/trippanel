import { Fragment } from "react";
import { type Boarding, type Fields, type Wallet } from "./model";
import { tr, TripI18n } from "./i18n";
import * as TripFlightStatus from "./flight-status";
import { ensure } from "./client";
import { currentTrip, route } from "./workspace";
import { modal } from "./dialog";
import { titleOf } from "./format";
import { button, form, control } from "./ui";
export function walletFields(id: string, version: number, kind: string) {
  return (
    <>
      <input type="hidden" name="id" defaultValue={id} />
      <input type="hidden" name="version" defaultValue={version} />
      <input type="hidden" name="kind" defaultValue={kind} />
    </>
  );
}
export function boardingDetails(data: Boarding) {
  if (data.state === "voided")
    return <p>{tr("Este pase está anulado. Comprueba tu reserva con la aerolínea.")}</p>;
  if (data.state !== "available")
    return (
      <p>
        {tr("Este archivo no contiene datos de vuelo estructurados. Puedes abrir el pase original en tu cartera.")}
      </p>
    );
  const f = data.fields;
  const format = new Intl.DateTimeFormat(TripI18n.locale(), {
    timeZone: data.timezone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "shortOffset",
  });
  const local = (value: string) => value && format.format(new Date(value));
  const minutes = data.departureChangeMinutes;
  const rows = [
    [tr("Vuelo del pase"), f.flightCode],
    [tr("Aeropuerto de salida"), f.departureAirportCode],
    [tr("Aeropuerto de llegada"), f.destinationAirportCode],
    [tr("Estado indicado"), f.transitStatus],
    [tr("Motivo"), f.transitStatusReason],
    [tr("Terminal de salida"), f.departureTerminal],
    [tr("Puerta de salida"), f.departureGate],
    [tr("Embarque previsto"), local(f.originalBoardingDate)],
    [tr("Embarque actualizado"), local(f.currentBoardingDate)],
    [tr("Salida prevista"), local(f.originalDepartureDate)],
    [tr("Salida actualizada"), local(f.currentDepartureDate)],
    [tr("Variación de la salida"), Number.isFinite(minutes) ? (minutes > 0 ? "+" : "") + minutes + " min" : ""],
    [tr("Llegada prevista"), local(f.originalArrivalDate)],
    [tr("Llegada actualizada"), local(f.currentArrivalDate)],
    [tr("Terminal de llegada"), f.destinationTerminal],
    [tr("Puerta de llegada"), f.destinationGate],
  ].filter(([, value]) => value);
  const match: Fields = {
    different: tr(
      "El vuelo, la fecha o los aeropuertos difieren de tu reserva. Comprueba el pase antes de usarlo."
    ),
    unknown: tr("Comprueba que el pase corresponde al tramo. Faltan datos para cotejar el vuelo y el día."),
    reservationAndDeparture: tr("La referencia de la reserva y la hora de salida coinciden con tu pase."),
    routeAndDeparture: tr("Los dos aeropuertos y la hora de salida coinciden con tu pase."),
    numberAndDate: tr("El número de vuelo y el día de salida coinciden con tu reserva."),
  };
  const tracker =
    ["numberAndDate", "reservationAndDeparture", "routeAndDeparture"].includes(data.match) && f.flightCode
      ? TripFlightStatus.tracker(f.flightCode, "", data.originDay)
      : "";
  const zone = Object.keys(f).some((key) => key.endsWith("Date")) ? (
    <p>{tr("Horas en {zone}.", { zone: data.timezone })}</p>
  ) : (
    ""
  );
  return (
    <>
      <p>{match[data.match]}</p>
      {zone}
      <dl>
        {rows.map(([key, value]) => (
          <Fragment key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
      <p>{tr("Datos del archivo guardado. Si recibes un pase más reciente, reemplázalo en tu cartera.")}</p>
      {tracker}
    </>
  );
}
export function renderWallet(id: string, state: Wallet) {
  const booking = ensure(currentTrip().bookings.find((b) => b.id === id));
  const path = route("/bookings/" + encodeURIComponent(id) + "/wallet");
  modal(
    tr("Mi cartera"),
    <>
      <p>
        {titleOf(booking)} · {booking.date}
      </p>
      <p>{tr("Guarda el pase que te ha enviado el operador. Solo tú puedes abrirlo desde TripPanel.")}</p>
      <section>
        <h3>Apple Wallet</h3>
        {state.apple && booking.kind === "flight"
          ? button("wallet-boarding", tr("Consultar datos de embarque"), "", id)
          : ""}
        {state.apple ? (
          <div className="actions">
            <a className="button" href={`${path}/apple.pkpass`}>
              {tr("Abrir pase .pkpass")}
            </a>
            {button("wallet-remove-apple", tr("Quitar pase de Apple"), "", id)}
          </div>
        ) : (
          ""
        )}
        {form(
          "wallet-save",
          <>
            {walletFields(id, state.version, "apple")}
            <label className="full">
              {tr("Archivo .pkpass (hasta 4 MiB)")}
              <input name="pass" type="file" accept=".pkpass,application/vnd.apple.pkpass" required />
            </label>
          </>,
          state.apple ? tr("Reemplazar pase de Apple") : tr("Guardar pase de Apple")
        )}
      </section>
      <section>
        <h3>Google Wallet</h3>
        <p>{tr("Al abrir el pase irás a Google Wallet.")}</p>
        {state.google ? (
          <div className="actions">
            {button("wallet-google", tr("Abrir en Google Wallet"), "", id)}
            {button("wallet-remove-google", tr("Quitar enlace de Google"), "", id)}
          </div>
        ) : (
          ""
        )}
        {form(
          "wallet-save",
          <>
            {walletFields(id, state.version, "google")}
            {control("url", tr("Enlace del operador a Google Wallet"), "url", "", true, {
              maxLength: 32768,
              autoComplete: "off",
            })}
          </>,
          state.google ? tr("Reemplazar enlace de Google") : tr("Guardar enlace de Google")
        )}
      </section>
      {button("detail", tr("Volver a la reserva"), "", id)}
    </>
  );
}
