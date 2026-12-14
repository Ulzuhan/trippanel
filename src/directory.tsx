import { TripI18n, tr, trn } from "./i18n";
import { type DirectoryFilters, type Trail } from "./forms";
import { modal, dialogState, setDialogBack } from "./dialog";
import { types, hourOf, shortDate, boardingPoints, bookingText, titleOf, bookingActionName } from "./format";
import { currentTrip, dialog, nameOf } from "./workspace";
import { ensure } from "./client";
import { renderInto } from "./dom";
import { legLabel } from "./legs";
import { button } from "./ui";
import { ticketLink, detail } from "./booking";
import { additionalTicketLinks } from "./documents";
function searchableText(value: string) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase(TripI18n.locale("es"));
}
export function bookingDirectory(filters: DirectoryFilters = {}) {
  const options = (choices: string[][]) =>
    choices.map(([key, label]) => (
      <option key={key} value={key}>
        {label}
      </option>
    ));
  modal(
    tr("Reservas y billetes"),
    <div id="booking-directory">
      <div className="form-grid" role="search" aria-label={tr("Reservas del viaje")}>
        <label className="full">
          {tr("Buscar reserva")}
          <input
            type="search"
            name="query"
            defaultValue={filters.query}
            placeholder={tr("Trayecto, viajero, vuelo o localizador")}
            autoComplete="off"
          />
        </label>
        <label>
          {tr("Tipo de reserva")}
          <select name="type" defaultValue={filters.type} aria-label={tr("Tipo de reserva")}>
            <option value="">{tr("Todos los tipos")}</option>
            {options(Object.entries(types))}
          </select>
        </label>
        <label>
          {tr("Viajero")}
          <select name="person" defaultValue={filters.person} aria-label={tr("Viajero")}>
            <option value="">{tr("Todo el grupo")}</option>
            {options(currentTrip().members.map((m) => [m.id, m.name]))}
          </select>
        </label>
        <label className="check full">
          <input type="checkbox" name="tickets" defaultChecked={Boolean(filters.tickets)} />
          {tr("Solo con billete disponible")}
        </label>
      </div>
      <div className="section-head tall">
        <p className="metadata" role="status"></p>
        <button type="button" className="text-btn" id="clear-directory" hidden>
          {tr("Limpiar filtros")}
        </button>
      </div>
      <ul className="directory-results"></ul>
    </div>
  );
  const root = ensure(dialog.querySelector<HTMLElement>("#booking-directory"));
  const query = ensure(root.querySelector<HTMLInputElement>('[name="query"]')),
    type = ensure(root.querySelector<HTMLInputElement>('[name="type"]'));
  const person = ensure(root.querySelector<HTMLInputElement>('[name="person"]')),
    tickets = ensure(root.querySelector<HTMLInputElement>('[name="tickets"]'));
  const clear = ensure(root.querySelector<HTMLButtonElement>("#clear-directory"));
  const bookings = currentTrip()
    .bookings.slice()
    .sort((a, b) => a.date.localeCompare(b.date) || (hourOf(a) || "99").localeCompare(hourOf(b) || "99"));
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
        ...(boardingPoints[booking.kind] || []).map(([key]) => bookingText(booking, key)),
        booking.private?.baggageAllowance,
        travelers,
        booking.private?.locator,
        booking.private?.groupLocator,
        booking.private?.address,
        booking.private?.pickupInstructions,
        booking.private?.returnInstructions,
        booking.private?.attachment,
        ...(booking.private?.documents || []).map((doc) => doc.name),
      ]
        .filter(Boolean)
        .join(" ")
    );
    return { booking, travelers, search };
  });
  let shown: typeof rows | undefined;
  function results() {
    const words = searchableText(query.value).trim().split(/\s+/).filter(Boolean);
    const found = rows.filter(
      ({ booking, search }) =>
        (!type.value || type.value === booking.kind) &&
        (!person.value || booking.travelers.includes(person.value)) &&
        (!tickets.checked || booking.private?.attachment || booking.private?.documents?.length) &&
        words.every((word) => search.includes(word))
    );
    clear.hidden = !query.value && !type.value && !person.value && !tickets.checked;
    // Las filas son inmutables mientras está abierto este directorio.
    if (shown?.length === found.length && found.every((row, i) => row === shown?.[i])) return;
    shown = found;
    ensure(root.querySelector<HTMLElement>('[role="status"]')).textContent = trn(
      found.length,
      "1 reserva",
      "{n} reservas"
    );
    renderInto(
      ensure(root.querySelector<HTMLElement>("ul")),
      found.map(({ booking, travelers }) => {
        const info = [
          types[booking.kind],
          booking.flightNumber || booking.trainNumber || booking.ship,
          booking.multiLeg && legLabel(booking),
          shortDate(booking.date, true),
          hourOf(booking) || tr("Hora pendiente"),
        ].filter(Boolean);
        return (
          <li key={booking.id}>
            <strong>{titleOf(booking)}</strong>
            <small>{info.join(" · ")}</small>
            <small>{travelers}</small>
            <div className="actions">
              {button("directory-detail", tr("Ver reserva"), "", booking.id, {
                name: bookingActionName(titleOf(booking), booking.date),
              })}
              {ticketLink(booking)}
              {additionalTicketLinks(booking)}
            </div>
          </li>
        );
      })
    );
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
export function directoryDetail(id: string, trail?: Trail) {
  if (!trail) {
    const root = ensure(dialog.querySelector<HTMLElement>("#booking-directory"));
    trail = {
      origin: id,
      position: dialog.scrollTop,
      filters: {
        query: ensure(root.querySelector<HTMLInputElement>('[name="query"]')).value,
        type: ensure(root.querySelector<HTMLInputElement>('[name="type"]')).value,
        person: ensure(root.querySelector<HTMLInputElement>('[name="person"]')).value,
        tickets: ensure(root.querySelector<HTMLInputElement>('[name="tickets"]')).checked,
      },
    };
  }
  detail(id, true);
  dialogState().directory = trail;
  setDialogBack(
    tr("Volver a los resultados"),
    () => {
      bookingDirectory(trail.filters);
      const origin = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('[data-action="directory-detail"]')
      ).find((el) => el.dataset.id === trail.origin);
      dialog.scrollTop = trail.position;
      (origin || dialog.querySelector<HTMLInputElement>('[name="query"]'))?.focus({ preventScroll: true });
    },
    true
  );
}
