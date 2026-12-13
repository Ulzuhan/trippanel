"use strict";

function searchableText(value) {
  return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "")
    .toLocaleLowerCase(TripI18n.locale("es"));
}

function bookingDirectory(filters = {}) {
  const options = (choices, selected) =>
    choices.map(([key, label]) =>
      `<option value="${esc(key)}" ${key === selected ? "selected" : ""}>${
        esc(label)
      }</option>`
    ).join("");
  modal(
    tr("Reservas y billetes"),
    `<div id="booking-directory">
    <div class="form-grid" role="search" aria-label="${tr("Reservas del viaje")}">
    <label class="full">${tr("Buscar reserva")}<input type="search" name="query" value="${
      esc(filters.query)
    }" placeholder="${tr("Trayecto, viajero, vuelo o localizador")}" autocomplete="off"></label>
    <label>${tr("Tipo de reserva")}<select name="type" aria-label="${tr("Tipo de reserva")}"><option value="">${tr("Todos los tipos")}</option>${
      options(Object.entries(types), filters.type)
    }</select></label>
    <label>${tr("Viajero")}<select name="person" aria-label="${tr("Viajero")}"><option value="">${tr("Todo el grupo")}</option>${
      options(trip.members.map((m) => [m.id, m.name]), filters.person)
    }</select></label>
    <label class="check full"><input type="checkbox" name="tickets" ${
      filters.tickets ? "checked" : ""
    }>${tr("Solo con billete disponible")}</label></div>
    <div class="section-head tall"><p class="metadata" role="status"></p>
    <button type="button" class="text-btn" id="clear-directory" hidden>${tr("Limpiar filtros")}</button></div>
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
        shortDate(booking.date, true),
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
        ...(booking.private?.documents || []).map(doc => doc.name),
      ].filter(Boolean).join(" "),
    );
    return { booking, travelers, search };
  });
  let shown;
  function results() {
    const words = searchableText(query.value).trim().split(/\s+/).filter(
      Boolean,
    );
    const found = rows.filter(({ booking, search }) =>
      (!type.value || type.value === booking.kind) &&
      (!person.value || booking.travelers.includes(person.value)) &&
      (!tickets.checked || booking.private?.attachment || booking.private?.documents?.length) && words.every((word) =>
        search.includes(word)
      )
    );
    clear.hidden = !query.value && !type.value && !person.value &&
      !tickets.checked;
    // Las filas son inmutables mientras está abierto este directorio.
    if (shown?.length === found.length && found.every((row, i) => row === shown[i])) return;
    shown = found;
    root.querySelector('[role="status"]').textContent = trn(found.length, "1 reserva", "{n} reservas");
    root.querySelector("ul").innerHTML = found.map(({ booking, travelers }) => {
      const info = [
        types[booking.kind],
        booking.flightNumber || booking.trainNumber || booking.ship,
        booking.multiLeg && legLabel(booking),
        shortDate(booking.date, true),
        hourOf(booking) || tr("Hora pendiente"),
      ].filter(Boolean);
      return `<li><strong>${esc(titleOf(booking))}</strong><small>${
        esc(info.join(" · "))
      }</small>
        <small>${esc(travelers)}</small><div class="actions">${
        button("directory-detail", tr("Ver reserva"), "", booking.id, { name: bookingActionName(titleOf(booking), booking.date) })
      }
        ${ticketLink(booking)}${additionalTicketLinks(booking)}</div></li>`;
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

function directoryDetail(id, trail) {
  if (!trail) {
    const root = dialog.querySelector("#booking-directory");
    trail = {
      origin: id,
      position: dialog.scrollTop,
      filters: {
        query: root.querySelector('[name="query"]').value,
        type: root.querySelector('[name="type"]').value,
        person: root.querySelector('[name="person"]').value,
        tickets: root.querySelector('[name="tickets"]').checked,
      },
    };
  }
  detail(id, true);
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = tr("Volver a los resultados");
  back.dataset.directoryTrail = "";
  back.directoryTrail = trail;
  back.addEventListener("click", () => {
    bookingDirectory(trail.filters);
    const origin = Array.from(
      dialog.querySelectorAll('[data-action="directory-detail"]'),
    ).find((el) => el.dataset.id === trail.origin);
    dialog.scrollTop = trail.position;
    (origin || dialog.querySelector('[name="query"]'))?.focus({ preventScroll: true });
  });
  dialog.querySelector("header").after(back);
  back.focus();
}
