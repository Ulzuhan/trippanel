"use strict";

// The web form and the standalone itinerary use the same local dates and clocks.
const TripSchedule = (() => {
  function labels(kind) {
    if (kind === "stay") return { start: "Entrada", checkout: "Fecha de salida del alojamiento" };
    if (kind === "car") return { start: "Recogida", end: "Devolución" };
    if (kind === "restaurant" || kind === "activity") return { start: "Inicio", end: "Fin" };
    return { start: "Salida", end: "Llegada", bagDrop: "Cierre de equipaje" };
  }

  function describe(value) {
    if (!Array.isArray(value)) return value || "Sin indicar";
    const [day, clock] = value;
    if (!day && !clock) return "Sin indicar";
    return [day || "Día de inicio", clock || "Hora pendiente"].join(" · ");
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
    const fields = [
      input("date", "Fecha de " + text.start.toLowerCase(), "date", schedule.start[0], true),
      input("time", "Hora de " + text.start.toLowerCase(), "time", schedule.start[1], kind !== "transfer"),
    ];
    if (schedule.end) fields.push(
      input("arrive", "Hora de " + text.end.toLowerCase(), "time", schedule.end[1], kind === "car" || kind === "cruise"),
      input("arriveDate", "Fecha de " + text.end.toLowerCase() + " (si cambia el día)", "date", schedule.end[0], false));
    if ("checkout" in schedule) fields.push(input("checkOutDate", text.checkout, "date", schedule.checkout, false));
    if ("bagDrop" in schedule) fields.push(input("bagDropCloses", text.bagDrop, "time", schedule.bagDrop, false));
    return fields;
  }

  function fromBooking(b) {
    const values = { start: [b.date, b.checkIn || b.depart || ""] };
    if (b.kind === "stay") values.checkout = b.checkOutDate || "";
    else values.end = [b.arriveDate || "", b.arrive || ""];
    if (b.kind === "flight") values.bagDrop = b.bagDropCloses || "";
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
    const reason = input("reason", "Motivo o fuente", "text", "", true);
    reason.querySelector("input").maxLength = 160;
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = "Guardar archivo del horario";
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
      if ("bagDrop" in original) updated.bagDrop = f.bagDropCloses.value;
      if (updated.end) {
        const [endDay, endClock] = updated.end;
        const begin = f.date.value + "T" + f.time.value;
        const end = (endDay || f.date.value) + "T" + endClock;
        const strict = ["car", "restaurant", "activity", "cruise"].includes(button.dataset.kind);
        if ((endDay && !endClock) || (f.time.value && endClock && (end < begin || (strict && end === begin)))) {
          info.textContent = "Comprueba la fecha y la hora de fin respecto al inicio.";
          return;
        }
      }
      if ((updated.checkout && updated.checkout <= f.date.value) || (updated.bagDrop && updated.bagDrop > f.time.value)) {
        info.textContent = "Comprueba las fechas de la estancia o el cierre de equipaje.";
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
        info.textContent = "Indica el nuevo horario y el motivo del cambio.";
        return;
      }
      const patch = { format: "trippanel-schedule-v1", trip, member, booking: button.dataset.booking,
        version: Number(button.dataset.version), reason: f.reason.value.trim(), base, edits };
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(patch)], { type: "application/json" }));
      link.download = "horario-" + patch.booking + ".json";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      info.textContent = "Archivo preparado. Al recuperar la conexión, abre Cambios → Importar horario.";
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
