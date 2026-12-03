"use strict";

function searchableText(value) {
  return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "")
    .toLocaleLowerCase("es");
}

function bookingDirectory(filters = {}) {
  const options = (choices, selected) =>
    choices.map(([key, label]) =>
      `<option value="${esc(key)}" ${key === selected ? "selected" : ""}>${
        esc(label)
      }</option>`
    ).join("");
  modal(
    "Reservas y billetes",
    `<div id="booking-directory">
    <div class="form-grid" role="search" aria-label="Reservas del viaje">
    <label class="full">Buscar reserva<input type="search" name="query" value="${
      esc(filters.query)
    }" placeholder="Trayecto, viajero, vuelo o localizador" autocomplete="off"></label>
    <label>Tipo de reserva<select name="type" aria-label="Tipo de reserva"><option value="">Todos los tipos</option>${
      options(Object.entries(types), filters.type)
    }</select></label>
    <label>Viajero<select name="person" aria-label="Viajero"><option value="">Todo el grupo</option>${
      options(trip.members.map((m) => [m.id, m.name]), filters.person)
    }</select></label>
    <label class="check full"><input type="checkbox" name="tickets" ${
      filters.tickets ? "checked" : ""
    }>Solo con billete disponible</label></div>
    <div class="section-head tall"><p class="metadata" role="status"></p>
    <button type="button" class="text-btn" id="clear-directory" hidden>Limpiar filtros</button></div>
    <ul class="directory-results"></ul></div>`,
  );
  const root = dialog.querySelector("#booking-directory");
  const query = root.querySelector('[name="query"]'),
    type = root.querySelector('[name="type"]');
  const person = root.querySelector('[name="person"]'),
    tickets = root.querySelector('[name="tickets"]');
  const clear = root.querySelector("#clear-directory");
  const bookings = trip.bookings.slice().sort((a, b) =>
    a.date.localeCompare(b.date) ||
    (hourOf(a) || "99").localeCompare(hourOf(b) || "99")
  );
  // Only the current member's booking view has been delivered by the server.
  const rows = bookings.map((booking) => {
    const travelers = booking.travelers.map(nameOf).join(", ");
    const search = searchableText(
      [
        types[booking.kind],
        booking.from,
        booking.to,
        booking.location,
        booking.date,
        booking.provider,
        booking.flightNumber,
        booking.trainNumber,
        booking.ship,
        booking.private?.cabin,
        booking.platform,
        ...(boardingPoints[booking.kind] || []).map(([key]) => booking[key]),
        booking.private?.baggageAllowance,
        travelers,
        booking.private?.locator,
        booking.private?.groupLocator,
        booking.private?.address,
        booking.private?.pickupInstructions,
        booking.private?.returnInstructions,
        booking.private?.attachment,
      ].filter(Boolean).join(" "),
    );
    return { booking, travelers, search };
  });
  function results() {
    const words = searchableText(query.value).trim().split(/\s+/).filter(
      Boolean,
    );
    const found = rows.filter(({ booking, search }) =>
      (!type.value || type.value === booking.kind) &&
      (!person.value || booking.travelers.includes(person.value)) &&
      (!tickets.checked || booking.private?.attachment) && words.every((word) =>
        search.includes(word)
      )
    );
    clear.hidden = !query.value && !type.value && !person.value &&
      !tickets.checked;
    root.querySelector('[role="status"]').textContent = found.length === 1
      ? "1 reserva"
      : found.length + " reservas";
    root.querySelector("ul").innerHTML = found.map(({ booking, travelers }) => {
      const info = [
        types[booking.kind],
        booking.flightNumber || booking.trainNumber || booking.ship,
        booking.multiLeg && legLabel(booking),
        booking.date,
        hourOf(booking),
      ].filter(Boolean);
      return `<li><strong>${esc(titleOf(booking))}</strong><small>${
        esc(info.join(" · "))
      }</small>
        <small>${esc(travelers)}</small><div class="actions">${
        button("directory-detail", "Ver reserva", "", booking.id)
      }
        ${ticketLink(booking)}</div></li>`;
    }).join("");
  }
  root.addEventListener("input", results);
  clear.addEventListener("click", () => {
    query.value = type.value = person.value = "";
    tickets.checked = false;
    results();
    query.focus();
  });
  results();
  query.focus();
}

function directoryDetail(id) {
  const root = dialog.querySelector("#booking-directory");
  const filters = {
    query: root.querySelector('[name="query"]').value,
    type: root.querySelector('[name="type"]').value,
    person: root.querySelector('[name="person"]').value,
    tickets: root.querySelector('[name="tickets"]').checked,
  };
  detail(id);
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = "Volver a los resultados";
  back.addEventListener("click", () => {
    bookingDirectory(filters);
    const origin = Array.from(
      dialog.querySelectorAll('[data-action="directory-detail"]'),
    ).find((el) => el.dataset.id === id);
    origin?.focus();
  });
  dialog.querySelector("header").after(back);
  back.focus();
}
