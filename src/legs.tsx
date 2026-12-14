import { type LegInput, type Booking, type DraftFields, type Fields } from "./model";
import { tr } from "./i18n";
import { currentTrip } from "./workspace";
import { titleOf, shortDate, types } from "./format";
import { button, LegFields, control } from "./ui";
import { draftValue, type Editor } from "./forms";
import { ensure } from "./client";
import { updateBookingReview, extraLinkFields, bookingFields, keepBookingFields } from "./booking-form";
import { renderInto } from "./dom";
export function legLabel(booking: Pick<Booking, "kind" | "multiLeg">) {
  const group = booking.multiLeg;
  if (!group) return "";
  const values = { n: group.position, total: group.count };
  return booking.kind === "cruise" ? tr("Etapa {n} de {total}", values) : tr("Tramo {n} de {total}", values);
}
export function relatedLegs(booking: Booking, fromDirectory = false) {
  if (!booking.multiLeg) return "";
  const legs = currentTrip()
    .bookings.filter((b) => b.multiLeg?.id === booking.multiLeg!.id)
    .sort((a, b) => a.multiLeg!.position - b.multiLeg!.position);
  const heading = legs.every((b) => b.kind === "cruise") ? tr("Etapas del crucero") : tr("Tramos de esta reserva");
  return (
    <section className="tall">
      <h3>{heading}</h3>
      <ol>
        {legs.map((b) => {
          const label = legLabel(b) + " · " + titleOf(b) + " · " + shortDate(b.date, true);
          const call = b.portCall;
          const stop = call ? (
            <p>
              {tr("Escala en {place}", { place: b.to })} · {shortDate(b.arriveDate || b.date, true)} {b.arrive} →{" "}
              {shortDate(call.date, true)} {call.depart}
              {call.overlap ? " · " + tr("Los horarios de las dos etapas se solapan.") : ""}
            </p>
          ) : (
            ""
          );
          return (
            <li key={b.id}>
              {b.id === booking.id
                ? label
                : button(fromDirectory ? "directory-leg" : "detail", label, "text-btn", b.id)}
              {stop}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
function legInputs(section: HTMLElement, values: DraftFields) {
  for (const input of section.querySelectorAll<HTMLInputElement>("input[data-leg-field]")) {
    const key = input.dataset.legField!;
    input.value = draftValue(values, key);
  }
}
export function setupBookingLegs(form: Editor, suggestions: DraftFields[] = [], commonLocator = "") {
  const list = ensure(form.querySelector<HTMLElement>("[data-leg-list]"));
  const shared = ensure(form.querySelector<HTMLElement>("[data-shared-booking]"));
  const add = ensure(form.querySelector<HTMLButtonElement>("[data-add-leg]"));
  const common = ensure(shared.querySelector<HTMLInputElement>("input"));
  common.value = commonLocator;
  function labelAddButton() {
    const kind =
      list.lastElementChild?.querySelector<HTMLInputElement>('[data-leg-field="kind"]')?.value ||
      form.elements.kind.value;
    add.textContent = kind === "cruise" ? tr("Añadir etapa del crucero") : tr("Añadir otro tramo");
  }
  function renumber() {
    labelAddButton();
    Array.from(list.children).forEach((row, i) => {
      ensure(row.querySelector<HTMLElement>("legend")).textContent = tr("Tramo {n}", { n: i + 2 });
    });
    shared.hidden = !list.children.length;
    common.disabled = shared.hidden;
    add.disabled = list.children.length >= 199;
    updateBookingReview(form);
  }
  function append(values: DraftFields) {
    const row = document.createElement("fieldset");
    row.className = "full";
    row.dataset.leg = "";
    renderInto(
      row,
      <LegFields value={true}>
        <legend></legend>
        <div className="form-grid">
          <label>
            {tr("Tipo de tramo")}
            <select aria-label={tr("Tipo de tramo")} data-leg-field="kind" required>
              <option value="">{tr("Elige el tipo")}</option>
              {Object.entries(types).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {control("date", tr("Fecha del tramo"), "date", "", true)}
          <div className="form-grid full" data-leg-details=""></div>
          <fieldset className="full">
            <legend>{tr("Viajeros de este tramo")}</legend>
            {currentTrip().members.map((m) => (
              <label key={m.id} className="check">
                <input type="checkbox" value={m.id} data-leg-person="" />
                {m.name}
              </label>
            ))}
          </fieldset>
          {control("provider", tr("Operador de este tramo"))}
          {control("locator", tr("Localizador de este tramo"))}
          {control("note", tr("Nota privada del tramo"), "text", "", false, { maxLength: 1000 })}
          {control("url", tr("Enlace privado del tramo"), "url", "", false, { maxLength: 2048 })}
          {extraLinkFields(true)}
          <button type="button" data-remove-leg="">
            {tr("Quitar tramo")}
          </button>
        </div>
      </LegFields>
    );
    const kind = ensure(row.querySelector<HTMLSelectElement>("select"));
    kind.value = values.kind || "";
    const details = ensure(row.querySelector<HTMLDetailsElement>("[data-leg-details]"));
    legInputs(row, values);
    renderInto(details, <LegFields value={true}>{kind.value ? bookingFields(kind.value) : null}</LegFields>);
    legInputs(details, values);
    keepBookingFields(kind, details, () => values, legInputs);
    ensure(row.querySelector<HTMLButtonElement>("[data-remove-leg]")).addEventListener("click", () => {
      row.remove();
      renumber();
    });
    list.append(row);
    renumber();
    return row;
  }
  suggestions.forEach(append);
  add.addEventListener("click", () => {
    const prior = list.lastElementChild;
    const value = (key: string) =>
      prior
        ? prior.querySelector<HTMLInputElement>(`[data-leg-field="${key}"]`)?.value
        : form.elements[key]?.value;
    const values =
      value("kind") === "cruise"
        ? { kind: "cruise", date: value("arriveDate") || value("date"), from: value("to"), ship: value("ship") }
        : { kind: form.elements.kind.value, date: value("date") };
    const row = append(
      Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === "string")) as Fields
    );
    ensure(row.querySelector<HTMLSelectElement>("select")).focus();
  });
  // En WebKit, reemplazar el texto al salir de un campo puede cancelar el toque ya iniciado.
  form.addEventListener("change", (event) => {
    if (
      event.target === form.elements.kind ||
      (event.target instanceof HTMLElement && event.target.dataset.legField === "kind")
    )
      labelAddButton();
  });
  renumber();
}
export function additionalLegs(form: Editor): LegInput[] {
  return Array.from(form.querySelectorAll<HTMLElement>("[data-leg]"), (row, index) => {
    const fields: Fields = {};
    for (const input of row.querySelectorAll<HTMLInputElement>("[data-leg-field]"))
      fields[input.dataset.legField!] = input.value;
    const travelers = Array.from(
      row.querySelectorAll<HTMLInputElement>("[data-leg-person]:checked"),
      (input) => input.value
    );
    if (!travelers.length) throw new Error(tr("Selecciona los viajeros del tramo {n}.", { n: index + 2 }));
    return { fields, travelers };
  });
}
