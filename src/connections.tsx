import { type Fields, type Connection } from "./model";
import { tr, TripI18n } from "./i18n";
import { ensure, api, asError } from "./client";
import { currentTrip, me, nameOf, dialog, route } from "./workspace";
import { spanText, shortDate, listText } from "./format";
import { button, form, control } from "./ui";
import { connectionInfo } from "./timing";
import { modal } from "./dialog";
import { type Editor } from "./forms";
import { renderInto } from "./dom";
const estimateSources: Fields = {
  osrm: tr("Motor de rutas propio · coche"),
  provider: tr("Proveedor del traslado"),
  map: tr("Consulta de un mapa"),
  personal: tr("Estimación de un viajero"),
};
export function connectionDetail(c: Connection) {
  return c.minimum === null
    ? tr("Duración del traslado pendiente.")
    : tr("Traslado de {range} min · {source}.", {
        range: c.minimum === c.maximum ? c.minimum : c.minimum + "–" + c.maximum,
        source: estimateSources[c.source],
      });
}
export function connectionGap(c: Connection) {
  const b = ensure(currentTrip().bookings.find((item) => item.id === c.departing));
  const info = connectionInfo(currentTrip(), c);
  const time = spanText(c.gross < 0 ? -c.gross : c.gross);
  const duration =
    b.kind === "flight" && !b.bagDropCloses
      ? tr("Cierre de equipaje pendiente")
      : c.impact && c.gross <= 0
        ? ""
        : c.gross < 0
          ? b.bagDropCloses
            ? tr("Llegas {time} después del cierre de equipaje", { time })
            : tr("Llegas {time} después de la salida", { time })
          : b.bagDropCloses
            ? tr("{time} de margen hasta el cierre de equipaje", { time })
            : tr("{time} de margen hasta la salida", { time });
  const impact = c.impact ? <strong className="impact worse">{c.impact}</strong> : "";
  return (
    <>
      {info && !(c.gross <= 0 && c.impact) ? (
        <strong className={"tp-" + info.tone}>{info.text}</strong>
      ) : (
        impact
      )}
      {duration && !info ? <strong>{duration}</strong> : ""}
      <small>
        {connectionDetail(c)}
        {!info && c.margin && !(b.kind === "flight" && !b.bagDropCloses) ? " " + c.margin + "." : ""}
      </small>
      {info && button("connection", tr("Ver cálculo"), "text-btn", b.id)}
      {me().role === "viewer" || (c.gross <= 0 && c.minimum === null)
        ? ""
        : button("estimate", c.minimum === null ? tr("Estimar traslado") : tr("Editar estimación"), "text-btn", b.id)}
    </>
  );
}
export function connectionCards(bookingId: string) {
  return currentTrip()
    .connections.filter((c) => c.departing === bookingId || c.arriving === bookingId)
    .map((c) => {
      const a = ensure(currentTrip().bookings.find((b) => b.id === c.arriving));
      const b = ensure(currentTrip().bookings.find((b) => b.id === c.departing));
      const when = { date: shortDate(c.day!, true), time: b.bagDropCloses || b.depart };
      const cutoff = b.bagDropCloses
        ? tr("Cierre de equipaje el {date} a las {time}.", when)
        : tr("Salida el {date} a las {time}.", when);
      const travelers = a.travelers.filter((id) => b.travelers.includes(id)).map(nameOf);
      const sameTicket = a.multiLeg?.id && a.multiLeg.id === b.multiLeg?.id;
      const recorded = sameTicket
        ? tr("Tramos guardados en un mismo billete.")
        : tr("Tramos guardados en reservas distintas.");
      return (
        <section key={c.arriving + "-" + c.departing} className="notice booking-connection">
          <h3>
            {tr("Mi conexión")} · {b.from}
          </h3>
          <div className="plan-gap">{connectionGap(c)}</div>
          <details>
            <summary>{tr("Detalles de la conexión")}</summary>
            <p>
              {tr("Llegada a {place} el {date} a las {time}.", {
                place: a.to,
                date: shortDate(a.arriveDate || a.date, true),
                time: a.arrive,
              })}{" "}
              {cutoff}
            </p>
            <p>
              {tr("Viajeros")} · {listText(travelers)}
            </p>
            <p>
              {recorded} {tr("Pregunta al operador si te ofrece otra salida en caso de perder la conexión.")}
            </p>
          </details>
        </section>
      );
    });
}
export function estimateDialog(id: string) {
  const c = currentTrip().connections.find((item) => item.departing === id);
  if (!c) throw new Error(tr("La conexión ha cambiado. Vuelve a abrir el viaje."));
  const start = currentTrip().places[c.arriving]?.to;
  const end = currentTrip().places[c.departing]?.from;
  const routerControl = currentTrip().routingAvailable ? (
    start?.lat != null && end?.lat != null ? (
      <>
        {button("driving-preview", tr("Calcular en coche con el motor de rutas"))}
        <div id="driving-result" role="status"></div>
      </>
    ) : (
      <p>{tr("Ubica la llegada y la siguiente salida en el mapa para calcular el traslado en coche.")}</p>
    )
  ) : (
    ""
  );
  const limits = { min: 0, max: 1440, step: 1 };
  const options = Object.entries(estimateSources).map(([key, label]) => (
    <option key={key} value={key}>
      {label}
    </option>
  ));
  modal(
    tr("Estimar el traslado"),
    <>
      <p>
        {tr(
          "Indica cuántos minutos necesitas desde la llegada hasta la siguiente salida o cierre de equipaje. Si tienes una sola cifra, repítela en ambos campos. La estimación se comparte con quienes hacen esta conexión."
        )}
      </p>
      {routerControl}
      {form(
        "estimate",
        <>
          <input type="hidden" name="arriving" defaultValue={c.arriving} />
          <input type="hidden" name="departing" defaultValue={c.departing} />
          <input type="hidden" name="version" defaultValue={c.version} />
          {control("minimum", tr("Mínimo (min)"), "number", c.minimum ?? "", true, limits)}
          {control("maximum", tr("Máximo (min)"), "number", c.maximum ?? "", true, limits)}
          <label>
            <span id="estimate-source-label">{tr("Fuente de la estimación")}</span>
            <select name="source" defaultValue={c.source} aria-labelledby="estimate-source-label" required>
              <option value="">{tr("Selecciona la fuente")}</option>
              {options}
            </select>
          </label>
        </>,
        tr("Guardar estimación")
      )}
      {c.minimum === null ? "" : button("clear-estimate", tr("Quitar estimación"), "text-btn")}
    </>
  );
}
export async function previewDriving() {
  const form = ensure(dialog.querySelector<Editor>('form[data-form="estimate"]'));
  const result = ensure(dialog.querySelector<HTMLElement>("#driving-result"));
  result.textContent = tr("Calculando la ruta en coche…");
  const { arriving, departing } = form.elements;
  try {
    const estimate = await api<{ metres: number; minutes: number; dataset: string; openStreetMap: boolean }>(
      route(`/connections/${arriving.value}/${departing.value}/driving`)
    );
    if (!result.isConnected) return;
    const km = (estimate.metres / 1000).toLocaleString(TripI18n.locale(), {
      maximumFractionDigits: 1,
    });
    renderInto(
      result,
      <>
        <p>
          <strong>{tr("{minutes} min en coche · {km} km", { minutes: estimate.minutes, km: km })}</strong>
        </p>
        <p>
          {tr(
            "Datos del mapa · {dataset}. Añade tiempo para salir del muelle o llegar al mostrador. El cálculo usa el mapa cargado, sin tráfico en directo.",
            { dataset: estimate.dataset }
          )}
        </p>
        {estimate.openStreetMap ? (
          <p>
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              © OpenStreetMap contributors
            </a>
          </p>
        ) : (
          ""
        )}
        {button("use-driving", tr("Usar este tiempo"), "text-btn", String(estimate.minutes))}
      </>
    );
  } catch (cause) {
    const error = asError(cause);
    result.textContent = error.message;
  }
}
