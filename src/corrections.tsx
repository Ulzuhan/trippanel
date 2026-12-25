import { Fragment } from "react";
import { type Booking, type Fields, type AppError, type LegInput } from "./model";
import { tr } from "./i18n";
import { boardingPoints, shortDate, hourOf, titleOf, listText, bookingText, bookingActionName } from "./format";
import { legLabel } from "./legs";
import { nameOf, currentTrip, dialog, route, workspace } from "./workspace";
import { ensure, api, feedback } from "./client";
import { control, form, button } from "./ui";
import { dialogStep, modal } from "./dialog";
import { type Editor } from "./forms";
import { renderInto } from "./dom";
import * as TripSchedule from "./schedule";
import { refresh } from "./navigation";
import { changeCard } from "./review";
export function reservationfields(b: Booking) {
  const points = b.location
    ? [["location", tr("Lugar")]]
    : b.kind === "car"
      ? [
          ["from", tr("Oficina de recogida")],
          ["to", tr("Oficina de devolución")],
        ]
      : [
          ["from", tr("Origen")],
          ["to", tr("Destino")],
        ];
  if (b.kind === "flight")
    points.push(
      ["flightNumber", tr("Número de vuelo comercial")],
      ["departureTimezone", tr("Zona horaria del aeropuerto de salida (opcional)")],
      ["arrivalTimezone", tr("Zona horaria del aeropuerto de llegada (opcional)")]
    );
  if (b.kind === "train") points.push(["trainNumber", tr("Número de tren")], ["platform", tr("Andén de salida")]);
  if (b.kind === "cruise") points.push(["ship", tr("Barco")]);
  return points.concat(boardingPoints[b.kind] || []);
}
function reservationcontext(
  b: Pick<
    Booking,
    | "kind"
    | "date"
    | "location"
    | "from"
    | "to"
    | "depart"
    | "checkIn"
    | "flightNumber"
    | "trainNumber"
    | "ship"
    | "travelers"
    | "multiLeg"
  >
) {
  const service = b.flightNumber || b.trainNumber || b.ship;
  const summary = [legLabel(b), service, shortDate(b.date, true), hourOf(b) || tr("Hora pendiente")].filter(
    Boolean
  );
  return (
    <>
      <p>
        <strong>{titleOf(b)}</strong>
        <br />
        {summary.join(" · ")}
      </p>
      <p>
        {tr("Viajeros")} · {listText(b.travelers.map(nameOf))}
      </p>
    </>
  );
}
const warning = () => (
  <p className="notice alert">
    {tr(
      "Solo se retirará este tramo de la agenda y de los recordatorios de TripPanel. Se conservará el historial. La reserva con el proveedor seguirá igual."
    )}
  </p>
);
export function reservationedit(id: string, trigger: HTMLElement, cancel = false) {
  const b = ensure(currentTrip().bookings.find((item) => item.id === id));
  const reason = control("reason", tr("Motivo o fuente"), "text", "", true, { maxLength: 160 });
  const shared = cancel
    ? ""
    : reservationfields(b).map(([key, label]) =>
        control(key, label, "text", bookingText(b, key), ["from", "to", "location"].includes(key), {
          maxLength: 160,
        })
      );
  dialogStep(
    () => {
      modal(
        cancel ? tr("Proponer cancelación") : tr("Corregir o cancelar"),
        <>
          {reservationcontext(b)}
          {cancel ? (
            warning()
          ) : (
            <p className="muted">{tr("La propuesta se revisará en Cambios antes de actualizar la agenda.")}</p>
          )}
          {form(
            "booking-change",
            <>
              {shared}
              {cancel ? "" : <div className="full form-grid" data-schedule-fields=""></div>}
              {reason}
            </>,
            cancel ? tr("Proponer cancelación") : tr("Guardar propuesta")
          )}
          {cancel ? (
            ""
          ) : (
            <div className="tall">{button("cancel-booking", tr("Proponer cancelación"), "text-btn", id)}</div>
          )}
        </>
      );
      const editor = ensure(dialog.querySelector<Editor>("form"));
      editor.bookingChange = { booking: b.id, revision: b.revision, operation: cancel ? "cancel" : "correct" };
      if (!cancel)
        renderInto(
          editor.querySelector<HTMLElement>("[data-schedule-fields]")!,
          <TripSchedule.Controls kind={b.kind} schedule={TripSchedule.fromBooking(b)} />
        );
    },
    cancel ? tr("Volver a la corrección") : tr("Volver a la reserva"),
    trigger
  );
}
export async function reservationsubmit(editor: Editor, data: Fields) {
  const submit = editor.bookingChange;
  const b = currentTrip().bookings.find((item) => item.id === submit.booking);
  if (!b || b.revision !== submit.revision) throw new Error(tr("La reserva ha cambiado. Vuelve a abrirla."));
  for (const [key] of reservationfields(b)) {
    if (data[key] === (bookingText(b, key) || "")) delete data[key];
  }
  const result = await api<{ status: string }>(route("/booking-changes"), { ...submit, ...data });
  if (!editor.isConnected || !dialog.open) return;
  workspace.tab = "Cambios";
  try {
    await refresh();
  } catch {
    dialog.close();
    feedback(tr("Propuesta registrada. Abre Cambios cuando recuperes la conexión."));
    return;
  }
  if (!editor.isConnected || !dialog.open) return;
  dialog.close();
  feedback(
    result.status === "pending"
      ? tr("Propuesta pendiente de aprobación.")
      : result.status === "applied"
        ? tr("Esta propuesta ya está aprobada.")
        : tr("Propuesta cerrada.")
  );
}
export function reservationconfirm(id: string) {
  const change = ensure(currentTrip().changes.find((c) => c.id === id));
  const b = ensure(currentTrip().bookings.find((item) => item.id === change.booking));
  modal(
    tr("Confirmar cancelación"),
    <>
      {reservationcontext(b)}
      {warning()}
      {form(
        "confirm-cancellation",
        <>
          <input type="hidden" name="id" defaultValue={id} />
          <input type="hidden" name="booking" defaultValue={b.id} />
        </>,
        tr("Cancelar solo en TripPanel")
      )}
    </>
  );
}
export async function reservationduplicates(editor: Editor, error: AppError, legs: LegInput[]) {
  if (!editor.isConnected || !dialog.open) return;
  await refresh();
  if (!editor.isConnected || !dialog.open) return;
  const review = ensure(error.review);
  const candidates = currentTrip().bookings.filter((b) => review.bookings.includes(b.id) && b.canPropose);
  if (!candidates.length) throw new Error(tr("La reserva ha cambiado. Vuelve a abrirla."));

  const incoming = (review.legPositions || [1]).map((position) => {
    const { fields: leg, travelers } = ensure(legs[position - 1]);
    const { kind, date, location, from, to, depart, checkIn, flightNumber, trainNumber, ship } = leg;
    return reservationcontext({
      kind,
      date,
      location,
      from,
      to,
      depart,
      checkIn,
      flightNumber,
      trainNumber,
      ship,
      travelers,
      multiLeg: legs.length > 1 ? { id: "", position, count: legs.length } : undefined,
    });
  });
  dialogStep(
    () => {
      modal(
        tr("Posible duplicado"),
        <>
          <p className="notice alert">{error.message}</p>
          <h3>{tr("Nueva aportación")}</h3>
          {incoming}
          <h3>{tr("Ya en el viaje")}</h3>
          {candidates.map((b) => (
            <Fragment key={b.id}>
              {reservationcontext(b)}
              {button("duplicate-detail", tr("Ver reserva"), "", b.id, {
                name: bookingActionName(titleOf(b), b.date),
              })}
            </Fragment>
          ))}
          <p>{tr("Si ha cambiado el horario, abre la reserva existente para corregirla.")}</p>
          <button type="button" data-save-distinct="">
            {legs.length === 1
              ? tr("Es otra reserva, guardar ambas")
              : tr("Es otra reserva, guardar los {n} tramos", { n: legs.length })}
          </button>
        </>
      );
      ensure(dialog.querySelector<HTMLElement>("[data-save-distinct]")).onclick = () => {
        editor.confirmDistinct = review.confirmDistinct;
        ensure(dialog.querySelector<HTMLElement>("[data-dialog-back]")).click();
        editor.requestSubmit();
      };
    },
    tr("Volver a la reserva"),
    ensure(editor.querySelector<HTMLButtonElement>("button.primary"))
  );
}
export function reservationarchive(id: string) {
  const b = currentTrip().cancelled?.find((item) => item.id === id);
  if (!b) throw new Error(tr("Reserva no disponible."));
  modal(
    tr("Cancelada en TripPanel"),
    <>
      {reservationcontext(b)}
      {currentTrip()
        .changes.filter((c) => c.booking === id)
        .map((c) => changeCard(c, false))}
    </>
  );
}
