"use strict";

// El primer paso propone una modificación. La única escritura en la agenda se hace al aprobar en Cambios.
const ReservationReview = (() => {
  function fields(b) {
    const points = b.location ? [["location", tr("Lugar")]] : b.kind === "car"
      ? [["from", tr("Oficina de recogida")], ["to", tr("Oficina de devolución")]]
      : [["from", tr("Origen")], ["to", tr("Destino")]];
    if (b.kind === "flight") points.push(["flightNumber", tr("Número de vuelo comercial")],
      ["departureTimezone", tr("Zona horaria del aeropuerto de salida (opcional)")]);
    if (b.kind === "train") points.push(["trainNumber", tr("Número de tren")], ["platform", tr("Andén de salida")]);
    if (b.kind === "cruise") points.push(["ship", tr("Barco")]);
    return points.concat(boardingPoints[b.kind] || []);
  }

  function context(b) {
    const service = b.flightNumber || b.trainNumber || b.ship;
    const summary = [legLabel(b), service, shortDate(b.date, true), hourOf(b) || tr("Hora pendiente")].filter(Boolean);
    return '<p><strong>' + esc(titleOf(b)) + '</strong><br>' + esc(summary.join(" · ")) + '</p>' +
      '<p>' + tr("Viajeros") + ' · ' + esc(listText(b.travelers.map(nameOf))) + '</p>';
  }

  const warning = () => '<p class="notice alert">' +
    tr("Solo se retirará este tramo de la agenda y de los recordatorios de TripPanel. Se conservará el historial. La reserva con el proveedor seguirá igual.") + '</p>';

  function edit(id, trigger, cancel = false) {
    const b = trip.bookings.find(item => item.id === id);
    const reason = control("reason", tr("Motivo o fuente"), "text", "", true, 'maxlength="160"');
    const shared = cancel ? "" : fields(b).map(([key, label]) =>
      control(key, label, "text", b[key], ["from", "to", "location"].includes(key), 'maxlength="160"')).join("");
    dialogStep(() => {
      modal(cancel ? tr("Proponer cancelación") : tr("Corregir o cancelar"),
        context(b) + (cancel ? warning() : '<p class="muted">' +
          tr("La propuesta se revisará en Cambios antes de actualizar la agenda.") + '</p>') +
        form("booking-change", shared + (cancel ? "" : '<div class="full form-grid" data-schedule-fields></div>') +
          reason, cancel ? tr("Proponer cancelación") : tr("Guardar propuesta")) +
        (cancel ? "" : '<div class="tall">' + button("cancel-booking", tr("Proponer cancelación"), "text-btn", id) + '</div>'));
      const editor = dialog.querySelector("form");
      editor.bookingChange = { booking: b.id, revision: b.revision, operation: cancel ? "cancel" : "correct" };
      if (!cancel) editor.querySelector("[data-schedule-fields]").append(
        ...TripSchedule.controls(b.kind, TripSchedule.fromBooking(b)));
    }, cancel ? tr("Volver a la corrección") : tr("Volver a la reserva"), trigger);
  }

  async function submit(editor, data) {
    const submit = editor.bookingChange;
    const b = trip.bookings.find(item => item.id === submit.booking);
    if (!b || b.revision !== submit.revision) throw new Error(tr("La reserva ha cambiado. Vuelve a abrirla."));
    for (const [key] of fields(b)) {
      if (data[key] === (b[key] || "")) delete data[key];
    }
    const result = await api(route("/booking-changes"), { ...submit, ...data });
    if (!editor.isConnected || !dialog.open) return;
    tab = "Cambios";
    try {
      await refresh();
    } catch {
      dialog.close();
      feedback(tr("Propuesta registrada. Abre Cambios cuando recuperes la conexión."));
      return;
    }
    if (!editor.isConnected || !dialog.open) return;
    dialog.close();
    feedback(result.status === "pending" ? tr("Propuesta pendiente de aprobación.") :
      result.status === "applied" ? tr("Esta propuesta ya está aprobada.") : tr("Propuesta cerrada."));
  }

  function confirm(id) {
    const change = trip.changes.find(c => c.id === id);
    const b = trip.bookings.find(item => item.id === change.booking);
    modal(tr("Confirmar cancelación"), context(b) + warning() +
      form("confirm-cancellation", '<input type="hidden" name="id" value="' + esc(id) + '">' +
        '<input type="hidden" name="booking" value="' + esc(b.id) + '">', tr("Cancelar solo en TripPanel")));
  }

  async function duplicates(editor, error, data) {
    if (!editor.isConnected || !dialog.open) return;
    await refresh();
    if (!editor.isConnected || !dialog.open) return;
    const candidates = trip.bookings.filter(b => error.review.bookings.includes(b.id) && b.canPropose);
    if (!candidates.length) throw new Error(tr("La reserva ha cambiado. Vuelve a abrirla."));
    const legs = [data, ...(data.additionalLegs || [])];
    const incoming = (error.review.legPositions || [1]).map(position => {
      const leg = legs[position - 1];
      return context(legs.length === 1 ? leg : { ...leg, multiLeg: { position, count: legs.length } });
    }).join("");
    dialogStep(() => {
      modal(tr("Posible duplicado"), '<p class="notice alert">' + esc(error.message) + '</p>' +
        '<h3>' + tr("Nueva aportación") + '</h3>' + incoming +
        '<h3>' + tr("Ya en el viaje") + '</h3>' +
        candidates.map(b => context(b) + button("duplicate-detail", tr("Ver reserva"), "", b.id,
          { name: bookingActionName(titleOf(b), b.date) })).join("") +
        '<p>' + tr("Si ha cambiado el horario, abre la reserva existente para corregirla.") + '</p>' +
        '<button type="button" data-save-distinct>' + (legs.length === 1 ? tr("Es otra reserva, guardar ambas")
          : tr("Es otra reserva, guardar los {n} tramos", { n: legs.length })) + '</button>');
      dialog.querySelector("[data-save-distinct]").onclick = () => {
        editor.confirmDistinct = error.review.confirmDistinct;
        dialog.querySelector("[data-dialog-back]").click();
        editor.requestSubmit();
      };
    }, tr("Volver a la reserva"), editor.querySelector("button.primary"));
  }

  function archive(id) {
    const b = trip.cancelled?.find(item => item.id === id);
    if (!b) throw new Error(tr("Reserva no disponible."));
    modal(tr("Cancelada en TripPanel"), context(b) +
      trip.changes.filter(c => c.booking === id).map(c => changeCard(c, false)).join(""));
  }

  return { fields, edit, submit, confirm, duplicates, archive };
})();
