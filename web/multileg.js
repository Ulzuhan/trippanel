"use strict";

function legLabel(booking) {
  const group = booking.multiLeg;
  return group ? `Tramo ${group.position} de ${group.count}` : "";
}

function relatedLegs(booking) {
  if (!booking.multiLeg) return "";
  const legs = trip.bookings.filter(b => b.multiLeg?.id === booking.multiLeg.id)
    .sort((a, b) => a.multiLeg.position - b.multiLeg.position);
  return '<section class="tall"><h3>Tramos de esta reserva</h3><ol>' + legs.map(b => {
    const label = legLabel(b) + " · " + titleOf(b) + " · " + b.date;
    return "<li>" + (b.id === booking.id ? esc(label) : button("detail", label, "text-btn", b.id)) + "</li>";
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
  function renumber() {
    Array.from(list.children).forEach((row, i) => { row.querySelector("legend").textContent = "Tramo " + (i + 2); });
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
      <label>Tipo de tramo<select data-leg-field="kind" required><option value="">Elige el tipo</option>${
        Object.entries(types).map(([key, label]) => `<option value="${key}">${esc(label)}</option>`).join("")
      }</select></label>${control("date", "Fecha del tramo", "date", "", true)}
      <div class="form-grid full" data-leg-details></div>
      <fieldset class="full"><legend>Viajeros de este tramo</legend>${
        trip.members.map(m => `<label class="check"><input type="checkbox" data-leg-person value="${esc(m.id)}">${esc(m.name)}</label>`).join("")
      }</fieldset>${control("provider", "Operador de este tramo")}${control("locator", "Localizador de este tramo")}
      ${control("note", "Nota privada del tramo", "text", "", false, 'maxlength="1000"')}
      ${control("url", "Enlace privado del tramo", "url", "", false, 'maxlength="2048"')}
      <button type="button" data-remove-leg>Quitar tramo</button></div>`;
    const kind = row.querySelector("select");
    kind.value = values.kind || "";
    function renderFields(defaults) {
      const details = row.querySelector("[data-leg-details]");
      details.innerHTML = kind.value ? bookingFields(kind.value) : "";
      legInputs(details, defaults);
    }
    legInputs(row, values);
    renderFields(values);
    kind.addEventListener("change", () => { renderFields({}); updateBookingReview(form); });
    row.querySelector("[data-remove-leg]").addEventListener("click", () => { row.remove(); renumber(); });
    list.append(row);
    renumber();
    return row;
  }
  suggestions.forEach(append);
  add.addEventListener("click", () => {
    const date = list.lastElementChild?.querySelector('[data-leg-field="date"]').value || form.elements.date.value;
    const row = append({ kind: form.elements.kind.value, date });
    row.querySelector("select").focus();
  });
  renumber();
}

function additionalLegs(form) {
  return Array.from(form.querySelectorAll("[data-leg]"), (row, index) => {
    const fields = Object.fromEntries(Array.from(row.querySelectorAll("[data-leg-field]"),
      input => [input.dataset.legField, input.value]));
    fields.travelers = Array.from(row.querySelectorAll("[data-leg-person]:checked"), input => input.value);
    if (!fields.travelers.length) throw new Error("Selecciona los viajeros del tramo " + (index + 2) + ".");
    if (fields.partySize) fields.partySize = Number(fields.partySize);
    else delete fields.partySize;
    return fields;
  });
}
