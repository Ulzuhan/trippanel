"use strict";

// The web form and the standalone itinerary use the same local dates and clocks.
const TripSchedule = (() => {
  // El itinerario autónomo carga este archivo sin i18n.js: allí los textos quedan en español.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text) => text;
  function labels(kind) {
    if (kind === "stay") return { start: tr("Entrada"), checkout: tr("Fecha de salida del alojamiento") };
    if (kind === "car") return { start: tr("Recogida"), end: tr("Devolución") };
    if (kind === "restaurant" || kind === "activity") return { start: tr("Inicio"), end: tr("Fin") };
    return { start: tr("Salida"), end: tr("Llegada"), bagDrop: tr("Cierre de equipaje") };
  }

  // Rótulos completos de los campos: en inglés no se pueden montar con «Fecha de » + etiqueta.
  function captions(kind) {
    if (kind === "stay") return { date: tr("Fecha de entrada"), time: tr("Hora de entrada") };
    if (kind === "car") return { date: tr("Fecha de recogida"), time: tr("Hora de recogida"),
      arrive: tr("Hora de devolución"), arriveDate: tr("Fecha de devolución (si cambia el día)") };
    if (kind === "restaurant" || kind === "activity") return { date: tr("Fecha de inicio"), time: tr("Hora de inicio"),
      arrive: tr("Hora de fin"), arriveDate: tr("Fecha de fin (si cambia el día)") };
    return { date: tr("Fecha de salida"), time: tr("Hora de salida"),
      arrive: tr("Hora de llegada"), arriveDate: tr("Fecha de llegada (si cambia el día)") };
  }

  function describe(value) {
    if (!Array.isArray(value)) return value || tr("Sin indicar");
    const [day, clock] = value;
    if (!day && !clock) return tr("Sin indicar");
    return [day || tr("Día de inicio"), clock || tr("Hora pendiente")].join(" · ");
  }

  function input(name, caption, type, value, required) {
    const label = document.createElement("label");
    label.textContent = caption;
    const field = document.createElement("input");
    Object.assign(field, { name, type, value, required });
    label.append(field);
    return label;
  }

  function controls(kind, schedule) {
    const text = labels(kind);
    const caption = captions(kind);
    const fields = [
      input("date", caption.date, "date", schedule.start[0], true),
      input("time", caption.time, "time", schedule.start[1], !["transfer", "stay"].includes(kind)),
    ];
    if (schedule.end) fields.push(
      input("arrive", caption.arrive, "time", schedule.end[1], kind === "car" || kind === "cruise"),
      input("arriveDate", caption.arriveDate, "date", schedule.end[0], false));

    if ("checkout" in schedule) fields.push(input("checkOutDate", text.checkout, "date", schedule.checkout, false));
    if ("bagDrop" in schedule) fields.push(
      input("bagDropCloses", text.bagDrop, "time", schedule.bagDrop[1], false),
      input("bagDropDate", tr("Fecha del cierre si es el día anterior"), "date", schedule.bagDrop[0], false));
    return fields;
  }

  function fromBooking(b) {
    const values = { start: [b.date, b.checkIn || b.depart || ""] };
    if (b.kind === "stay") values.checkout = b.checkOutDate || "";
    else values.end = [b.arriveDate || "", b.arrive || ""];
    if (b.kind === "flight") values.bagDrop = [b.bagDropDate || "", b.bagDropCloses || ""];
    return values;
  }

  function offlineEditor(button, trip, member) {
    const original = JSON.parse(button.dataset.schedule);
    const form = document.createElement("form");
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = button.closest("li").querySelector("h2").textContent;
    group.append(legend);
    for (const label of controls(button.dataset.kind, original)) {
      const p = document.createElement("p");
      p.append(label);
      group.append(p);
    }
    const reason = input("reason", tr("Motivo o fuente"), "text", "", true);
    reason.querySelector("input").maxLength = 160;
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = tr("Guardar archivo del horario");
    const info = document.createElement("p");
    info.setAttribute("role", "status");
    group.append(reason, document.createElement("p"), submit, info);
    form.append(group);
    button.after(form);
    button.hidden = true;
    form.elements.time.focus();
    form.addEventListener("submit", event => {
      event.preventDefault();
      const f = form.elements;
      const updated = { start: [f.date.value, f.time.value] };
      if (original.end) updated.end = [f.arriveDate.value, f.arrive.value];
      if ("checkout" in original) updated.checkout = f.checkOutDate.value;
      if ("bagDrop" in original) updated.bagDrop = [f.bagDropDate.value, f.bagDropCloses.value];
      if (updated.end) {
        const [endDay, endClock] = updated.end;
        const begin = f.date.value + "T" + f.time.value;
        const end = (endDay || f.date.value) + "T" + endClock;
        const strict = ["car", "restaurant", "activity", "cruise"].includes(button.dataset.kind);
        if ((endDay && !endClock) || (f.time.value && endClock && (end < begin || (strict && end === begin)))) {
          info.textContent = tr("Comprueba la fecha y la hora de fin respecto al inicio.");
          return;
        }
      }
      const [cutoffDay, cutoffTime] = updated.bagDrop || [];
      const daysBefore = cutoffDay ? (Date.parse(f.date.value) - Date.parse(cutoffDay)) / 86400000 : 0;
      if ((updated.checkout && updated.checkout <= f.date.value) || (cutoffDay && !cutoffTime) ||
          ![0, 1].includes(daysBefore) || (!daysBefore && cutoffTime && cutoffTime > f.time.value)) {
        info.textContent = tr("Comprueba las fechas de la estancia o el cierre de equipaje.");
        return;
      }
      const base = {}, edits = {};
      for (const [field, value] of Object.entries(updated)) {
        if (JSON.stringify(value) !== JSON.stringify(original[field])) {
          base[field] = original[field];
          edits[field] = value;
        }
      }
      if (!Object.keys(edits).length || !f.reason.value.trim()) {
        info.textContent = tr("Indica el nuevo horario y el motivo del cambio.");
        return;
      }
      const patch = { format: "trippanel-schedule-v1", trip, member, booking: button.dataset.booking,
        version: Number(button.dataset.version), reason: f.reason.value.trim(), base, edits };
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(patch)], { type: "application/json" }));
      link.download = tr("horario-{booking}.json").replace("{booking}", () => patch.booking);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      info.textContent = tr("Archivo preparado. Al recuperar la conexión, abre Cambios → Importar horario.");
    });
  }

  const context = document.currentScript.dataset;
  if (context.trip && context.member) {
    document.addEventListener("click", event => {
      const button = event.target.closest("button[data-schedule]");
      if (button && !button.hidden) offlineEditor(button, context.trip, context.member);
    });
  }
  return { controls, describe, fromBooking, labels };
})();
