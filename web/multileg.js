"use strict";

function legLabel(booking) {
  const group = booking.multiLeg;
  if (!group) return "";
  const values = { n: group.position, total: group.count };
  return booking.kind === "cruise" ? tr("Etapa {n} de {total}", values) : tr("Tramo {n} de {total}", values);
}

function relatedLegs(booking, fromDirectory = false) {
  if (!booking.multiLeg) return "";
  const legs = trip.bookings.filter(b => b.multiLeg?.id === booking.multiLeg.id)
    .sort((a, b) => a.multiLeg.position - b.multiLeg.position);
  const heading = legs.every(b => b.kind === "cruise") ? tr("Etapas del crucero") : tr("Tramos de esta reserva");
  return '<section class="tall"><h3>' + heading + '</h3><ol>' + legs.map(b => {
    const label = legLabel(b) + " · " + titleOf(b) + " · " + shortDate(b.date, true);
    const call = b.portCall;
    const stop = call ? `<p>${tr("Escala en {place}", { place: esc(b.to) })} · ${esc(shortDate(b.arriveDate || b.date, true))} ${esc(b.arrive)} → ${esc(shortDate(call.date, true))} ${esc(call.depart)}
      ${call.overlap ? " · " + tr("Los horarios de las dos etapas se solapan.") : ""}</p>` : "";
    return "<li>" + (b.id === booking.id ? esc(label) : button(fromDirectory ? "directory-leg" : "detail", label, "text-btn", b.id)) + stop + "</li>";
  }).join("") + "</ol></section>";
}

function legInputs(section, values) {
  for (const input of section.querySelectorAll("[name]")) {
    const key = input.name;
    input.dataset.legField = key;
    input.removeAttribute("name");
    if (values[key] != null) input.value = values[key];
  }
}

function setupBookingLegs(form, suggestions = [], commonLocator = "") {
  const list = form.querySelector("[data-leg-list]");
  if (!list) return;
  const shared = form.querySelector("[data-shared-booking]");
  const add = form.querySelector("[data-add-leg]");
  const common = shared.querySelector("input");
  common.value = commonLocator;
  function labelAddButton() {
    const kind = list.lastElementChild?.querySelector('[data-leg-field="kind"]').value || form.elements.kind.value;
    add.textContent = kind === "cruise" ? tr("Añadir etapa del crucero") : tr("Añadir otro tramo");
  }
  function renumber() {
    labelAddButton();
    Array.from(list.children).forEach((row, i) => { row.querySelector("legend").textContent = tr("Tramo {n}", { n: i + 2 }); });
    shared.hidden = !list.children.length;
    common.disabled = shared.hidden;
    add.disabled = list.children.length >= 199;
    updateBookingReview(form);
  }
  function append(values) {
    const row = document.createElement("fieldset");
    row.className = "full";
    row.dataset.leg = "";
    row.innerHTML = `<legend></legend><div class="form-grid">
      <label>${tr("Tipo de tramo")}<select aria-label="${esc(tr("Tipo de tramo"))}" data-leg-field="kind" required><option value="">${tr("Elige el tipo")}</option>${
        Object.entries(types).map(([key, label]) => `<option value="${key}">${esc(label)}</option>`).join("")
      }</select></label>${control("date", tr("Fecha del tramo"), "date", "", true)}
      <div class="form-grid full" data-leg-details></div>
      <fieldset class="full"><legend>${tr("Viajeros de este tramo")}</legend>${
        trip.members.map(m => `<label class="check"><input type="checkbox" data-leg-person value="${esc(m.id)}">${esc(m.name)}</label>`).join("")
      }</fieldset>${control("provider", tr("Operador de este tramo"))}${control("locator", tr("Localizador de este tramo"))}
      ${control("note", tr("Nota privada del tramo"), "text", "", false, 'maxlength="1000"')}
      ${control("url", tr("Enlace privado del tramo"), "url", "", false, 'maxlength="2048"')}${extraLinkFields(true)}
      <button type="button" data-remove-leg>${tr("Quitar tramo")}</button></div>`;
    const kind = row.querySelector("select");
    kind.value = values.kind || "";
    const details = row.querySelector("[data-leg-details]");
    legInputs(row, values);
    details.innerHTML = kind.value ? bookingFields(kind.value) : "";
    legInputs(details, values);
    keepBookingFields(kind, details, () => values, legInputs);
    row.querySelector("[data-remove-leg]").addEventListener("click", () => { row.remove(); renumber(); });
    list.append(row);
    renumber();
    return row;
  }
  suggestions.forEach(append);
  add.addEventListener("click", () => {
    const prior = list.lastElementChild;
    const value = key => prior ? prior.querySelector(`[data-leg-field="${key}"]`)?.value : form.elements.namedItem(key)?.value;
    const values = value("kind") === "cruise"
      ? { kind: "cruise", date: value("arriveDate") || value("date"), from: value("to"), ship: value("ship") }
      : { kind: form.elements.kind.value, date: value("date") };
    const row = append(values);
    row.querySelector("select").focus();
  });
  // En WebKit, reemplazar el texto al salir de un campo puede cancelar el toque ya iniciado.
  form.addEventListener("change", event => {
    if (event.target === form.elements.kind || event.target.dataset.legField === "kind") labelAddButton();
  });
  renumber();
}

function additionalLegs(form) {
  return Array.from(form.querySelectorAll("[data-leg]"), (row, index) => {
    const fields = Object.fromEntries(Array.from(row.querySelectorAll("[data-leg-field]"),
      input => [input.dataset.legField, input.value]));
    fields.travelers = Array.from(row.querySelectorAll("[data-leg-person]:checked"), input => input.value);
    if (!fields.travelers.length) throw new Error(tr("Selecciona los viajeros del tramo {n}.", { n: index + 2 }));
    if (fields.partySize) fields.partySize = Number(fields.partySize);
    else delete fields.partySize;
    return collectLinks(fields);
  });
}
