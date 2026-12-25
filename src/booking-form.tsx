import { Fragment } from "react";
import { PlaceSearch } from "./places";
import { type LegInput } from "./model";
import { tr, TripI18n } from "./i18n";
import { control, button, form, LegFields, Icon } from "./ui";
import { type Fields, type DraftFields, type Draft } from "./model";
import { type ReactNode } from "react";
import { currentTrip, dialog, workspace, route, reviewForms } from "./workspace";
import * as TripAtlas from "./atlas";
import { boardingPoints, zoneCity, shortDate, sources, types } from "./format";
import { ensure } from "./client";
import { type Editor, draftValue } from "./forms";
import { dialogStep, modal } from "./dialog";
import { renderInto, appendView } from "./dom";
import { localStamp } from "./departures";
import { reservationLink } from "./booking";
import { setupBookingLegs } from "./legs";
// The extra links travel as one list, the same one the assistants send.
const EXTRA_LINKS = [
  ["checkinUrl", "checkin"],
  ["directionsUrl", "directions"],
];
export function extraLinkFields(leg = false) {
  return (
    <details className="full">
      <summary>{tr("Más enlaces")}</summary>
      <div className="form-grid">
        {control("checkinUrl", leg ? tr("Enlace de check-in del tramo") : tr("Enlace de check-in"), "url", "", false, {
          maxLength: 2048,
        })}
        {control(
          "directionsUrl",
          leg ? tr("Enlace de cómo llegar del tramo") : tr("Enlace de cómo llegar"),
          "url",
          "",
          false,
          { maxLength: 2048 }
        )}
        <p className="muted full">
          {tr(
            "Los enlaces a tu correo o a tu cuenta (Gmail, Outlook, TripIt…) se guardan como fuente original y solo los verás tú."
          )}
        </p>
      </div>
    </details>
  );
}
export function serializeLeg({ fields: values, travelers }: LegInput) {
  const fields = { ...values };
  const links = EXTRA_LINKS.filter(([name]) => fields[name]?.trim()).map(([name, kind]) => ({
    kind,
    url: fields[name].trim(),
  }));
  for (const [name] of EXTRA_LINKS) delete fields[name];
  return {
    ...fields,
    travelers,
    partySize: fields.partySize ? Number(fields.partySize) : undefined,
    links: links.length ? links : undefined,
  };
}
function bookingOptions(content: ReactNode) {
  return content ? (
    <details className="full booking-options">
      <summary>{tr("Detalles del trayecto")}</summary>
      <div className="form-grid">{content}</div>
    </details>
  ) : (
    ""
  );
}
export function bookingFields(kind: string) {
  if (kind === "cruise") {
    return (
      <>
        <PlaceSearch field="from" kind="port" label={tr("Puerto de salida")} />
        <PlaceSearch field="to" kind="port" label={tr("Puerto de llegada")} />
        {control("depart", tr("Hora de salida"), "time", "", true)}
        {control("arrive", tr("Hora de llegada"), "time", "", true)}
        {control("arriveDate", tr("Fecha de llegada (si cambia el día)"), "date")}
        {control("ship", tr("Nombre del barco"))}
        {bookingOptions(control("cabin", tr("Camarote privado")))}
        <p className="full muted">
          {tr("Introduce los horarios en la zona del viaje ({zone}).", { zone: currentTrip().timezone })}
        </p>
      </>
    );
  }
  if (kind === "car") {
    return (
      <>
        {control("from", tr("Oficina de recogida"), "text", "", true)}
        {control("to", tr("Oficina de devolución"), "text", "", true)}
        {control("depart", tr("Hora de recogida"), "time", "", true)}
        {control("arrive", tr("Hora de devolución"), "time", "", true)}
        {control("arriveDate", tr("Fecha de devolución (si cambia el día)"), "date")}
        {bookingOptions(
          <>
            {control("pickupInstructions", tr("Instrucciones privadas de recogida"), "text", "", false, {
              maxLength: 500,
            })}
            {control("returnInstructions", tr("Instrucciones privadas de devolución"), "text", "", false, {
              maxLength: 500,
            })}
          </>
        )}
      </>
    );
  }
  if (TripAtlas.visits[kind]) {
    return (
      <>
        {control(
          "location",
          kind === "restaurant" ? tr("Nombre del restaurante") : tr("Nombre de la actividad"),
          "text",
          "",
          true
        )}
        {control("depart", tr("Hora de inicio (opcional)"), "time")}
        <p className="metadata full">
          {tr("Deja la hora en blanco si aún no la sabes. 00:00 indica medianoche.")}
        </p>
        {control("arrive", tr("Hora de fin"), "time")}
        {control("arriveDate", tr("Fecha de fin (si cambia el día)"), "date")}
        {bookingOptions(
          <>
            {control("address", tr("Dirección o punto de encuentro privado"))}
            {control("partySize", tr("Plazas reservadas (privado)"), "number", "", false, { min: "1", step: "1" })}
          </>
        )}
      </>
    );
  }
  if (kind === "stay") {
    return (
      <>
        <PlaceSearch field="location" kind="city" label={tr("Lugar de estancia")} />
        {control("checkIn", tr("Hora de entrada"), "time")}
        {control("checkOutDate", tr("Fecha de salida del alojamiento"), "date")}
        <p className="full muted">
          {tr("Si aún no sabes la hora de entrada, déjala en blanco. Podrás confirmarla después.")}
        </p>
      </>
    );
  }
  const train = kind === "train";
  const boarding = boardingPoints[kind] ? (
    <>
      {boardingPoints[kind].map(([key, label]) => control(key, label))}
      {control("baggageAllowance", tr("Equipaje incluido (privado)"))}
    </>
  ) : (
    ""
  );
  return (
    <>
      <PlaceSearch
        field="from"
        label={train ? tr("Estación de origen") : tr("Origen")}
        kind={kind === "flight" ? "airport" : kind === "ferry" ? "port" : "city"}
      />
      <PlaceSearch
        field="to"
        label={train ? tr("Estación de destino") : tr("Destino")}
        kind={kind === "flight" ? "airport" : kind === "ferry" ? "port" : "city"}
      />
      {control("depart", tr("Hora de salida"), "time", "", kind !== "transfer")}
      {control("arrive", tr("Hora de llegada"), "time")}
      {control("arriveDate", tr("Fecha de llegada (si cambia el día)"), "date")}
      {train ? control("trainNumber", tr("Número de tren")) : ""}
      {kind === "flight" ? (
        <>
          {control("flightNumber", tr("Número de vuelo"), "text", "", false, {
            placeholder: tr("Opcional con localizador"),
          })}
          <div className="full booking-zone">
            <span>{zoneCity(currentTrip().timezone)}</span>
            {button("ticket-times", tr("Convertir horas del billete"), "text-btn")}
          </div>
        </>
      ) : (
        ""
      )}
      {bookingOptions(
        <>
          {boarding}
          {train ? (
            <>
              {control("platform", tr("Andén de salida"))}
              {control("seat", tr("Coche y asiento privados"))}
            </>
          ) : (
            ""
          )}
          {kind === "flight" ? (
            <>
              {control("bagDropCloses", tr("Cierre de equipaje"), "time")}
              {control("bagDropDate", tr("Fecha del cierre si es el día anterior"), "date")}
              {control(
                "departureTimezone",
                tr("Zona horaria del aeropuerto de salida (opcional)"),
                "text",
                "",
                false,
                {
                  placeholder: "Asia/Tokyo",
                },
              )}
              {control(
                "arrivalTimezone",
                tr("Zona horaria del aeropuerto de llegada (opcional)"),
                "text",
                "",
                false,
                {
                  placeholder: "Asia/Manila",
                },
              )}
            </>
          ) : (
            ""
          )}
        </>
      )}
    </>
  );
}
export function ticketTimesDialog(trigger: HTMLButtonElement) {
  const leg = trigger.closest<HTMLElement>("[data-leg]");
  const booking = ensure(trigger.form) as Editor;
  const input = (key: string) =>
    leg ? ensure(leg.querySelector<HTMLInputElement>(`[data-leg-field="${key}"]`)) : booking.elements[key];
  dialogStep(
    () =>
      modal(
        tr("Convertir horas del billete"),
        <>
          {form(
            "ticket-times",
            <>
              <p className="full">
                {tr(
                  "Copia la fecha y la hora locales de cada aeropuerto. Verás cómo quedarán en la agenda antes de aplicarlas."
                )}
              </p>
              <fieldset className="full">
                <legend>{tr("Aeropuerto de salida")}</legend>
                <div className="form-grid">
                  {control("date", tr("Fecha local de salida"), "date", "", true)}
                  {control("depart", tr("Hora local de salida"), "time", "", true)}
                  {control(
                    "departureTimezone",
                    tr("Zona horaria de salida"),
                    "text",
                    input("departureTimezone")?.value,
                    true,
                    { placeholder: "Europe/Madrid" }
                  )}
                  {control("bagDropCloses", tr("Hora local de cierre de equipaje"), "time")}
                  {control("bagDropDate", tr("Fecha local del cierre si cambia de día"), "date")}
                </div>
              </fieldset>
              <fieldset className="full">
                <legend>{tr("Aeropuerto de llegada")}</legend>
                <div className="form-grid">
                  {control("arriveDate", tr("Fecha local de llegada"), "date")}
                  {control("arrive", tr("Hora local de llegada"), "time")}
                  {control("arrivalTimezone", tr("Zona horaria de llegada"), "text", "", false, {
                    placeholder: "Asia/Manila",
                  })}
                </div>
              </fieldset>
            </>,
            tr("Ver horas en la agenda")
          )}
          <section className="tall" aria-live="polite" data-ticket-preview=""></section>
        </>
      ),
    tr("Volver a la reserva"),
    trigger
  );
  const conversion = ensure(dialog.querySelector<Editor>("form[data-form=ticket-times]"));
  const preview = ensure(dialog.querySelector<HTMLElement>("[data-ticket-preview]"));
  const requireArrival = () => {
    const arrival = Boolean(conversion.elements.arrive.value);
    conversion.elements.arriveDate.required = arrival;
    conversion.elements.arrivalTimezone.required = arrival;
    renderInto(preview, null);
  };
  conversion.addEventListener("input", requireArrival);
  conversion.applyTicketTimes = (result: Fields) => {
    const times = [
      [tr("Salida"), result.date, result.depart],
      [tr("Llegada"), result.arriveDate || result.date, result.arrive],
      [tr("Cierre de equipaje"), result.bagDropDate || result.date, result.bagDropCloses],
    ];
    const apply = () => {
      ensure(dialog.querySelector<HTMLElement>("[data-dialog-back]")).click();
      input("bagDropDate").value = "";
      for (const [key, value] of Object.entries(result)) input(key).value = value;
      if (result.bagDropCloses) ensure(input("bagDropCloses").closest<HTMLDetailsElement>("details")).open = true;
      updateBookingReview(booking);
    };
    renderInto(
      preview,
      <>
        <h3>{tr("Horas en la agenda · {zone}", { zone: zoneCity(currentTrip().timezone) })}</h3>
        <dl>
          {times
            .filter(([, , clock]) => clock)
            .map(([label, day, clock]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>
                  {shortDate(day, true)} · {clock}
                </dd>
              </Fragment>
            ))}
        </dl>
        <button type="button" className="primary" onClick={apply}>
          {tr("Aplicar a la reserva")}
        </button>
      </>
    );
    preview.querySelector("button")?.focus();
  };
}
export function updateBookingReview(formElement: Editor) {
  const status = formElement.querySelector<HTMLElement>("[data-missing-fields]");
  if (!status) return;
  const missing = Array.from(formElement.querySelectorAll<HTMLInputElement>("[required]"))
    .filter((field) => !field.value.trim())
    .map((field) => field.getAttribute("aria-label") || fieldLabel(field));
  if (!formElement.querySelector<HTMLInputElement>('[name="travelers"]:checked')) missing.push(tr("Viajeros"));
  formElement.querySelectorAll<HTMLElement>("[data-leg]").forEach((leg, i) => {
    if (!leg.querySelector<HTMLButtonElement>("[data-leg-person]:checked"))
      missing.push(tr("Viajeros del tramo {n}", { n: i + 2 }));
  });
  const message = missing.length
    ? tr("Falta completar {fields}.", { fields: new Intl.ListFormat(TripI18n.locale()).format(missing) })
    : "";
  if (status.textContent !== message) status.textContent = message;
  status.hidden = !message;
}
function fieldLabel(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
  return field.getAttribute("aria-label") || field.labels?.[0]?.firstChild?.textContent?.trim() || field.name;
}
export function validateBooking(formElement: Editor) {
  const summary = ensure(dialog.querySelector<HTMLElement>(".error"));
  renderInto(summary, null);
  const problems = new Map<HTMLElement, string>();
  const legNumber = new Map(
    Array.from(formElement.querySelectorAll<HTMLElement>("[data-leg]"), (leg, index) => [leg, index + 2])
  );
  const identify = (field: HTMLElement, label: string) => {
    const leg = field.closest<HTMLElement>("[data-leg]");
    const number = leg && legNumber.get(leg);
    return number ? tr("Tramo {n} · {field}", { n: number, field: label }) : label;
  };
  for (const field of formElement.elements) {
    if (!(
      field instanceof HTMLInputElement ||
      field instanceof HTMLSelectElement ||
      field instanceof HTMLTextAreaElement
    ))
      continue;
    if (field.hasAttribute("aria-invalid")) field.removeAttribute("aria-invalid");
    if (!field.willValidate || (!field.required && field.validity.valid)) continue;
    const label = identify(field, fieldLabel(field));
    if ((field.required && !field.value.trim()) || field.validity.valueMissing) {
      problems.set(field, tr("Completa {field}.", { field: label }));
    } else if (!field.validity.valid) {
      problems.set(field, tr("Revisa el valor de {field}.", { field: label }));
    }
  }
  for (const leg of [formElement, ...legNumber.keys()]) {
    const main = leg === formElement;
    const peopleSelector = main ? '[name="travelers"]' : "[data-leg-person]";
    const traveler = leg.querySelector<HTMLElement>(peopleSelector);
    if (traveler && !leg.querySelector<HTMLElement>(peopleSelector + ":checked")) {
      problems.set(traveler, identify(traveler, tr("Selecciona los viajeros de la reserva.")));
    }
    const input = (name: string) =>
      main ? formElement.elements[name] : ensure(leg.querySelector<HTMLInputElement>(`[data-leg-field="${name}"]`));
    if (
      input("kind").value === "flight" &&
      !input("flightNumber").value.trim() &&
      !input("locator").value.trim() &&
      !formElement.elements.commonLocator?.value.trim() &&
      !formElement.elements.locator.value.trim()
    ) {
      const field = input("flightNumber");
      problems.set(field, identify(field, tr("Indica el número de vuelo o el localizador privado de la reserva.")));
    }
    if (input("kind").value === "flight") {
      const date = input("date").value,
        depart = input("depart").value;
      const closing = input("bagDropCloses"),
        day = input("bagDropDate");
      if (day.value && !closing.value) {
        problems.set(closing, identify(closing, tr("Indica la hora de cierre de equipaje o borra su fecha.")));
      } else if (date && day.value && day.value !== date) {
        if (Date.parse(date) - Date.parse(day.value) !== 86400000) {
          problems.set(day, identify(day, tr("El cierre de equipaje debe ser el día del vuelo o el anterior.")));
        }
      } else if (depart && closing.value > depart) {
        problems.set(
          day,
          identify(day, tr("El equipaje debe cerrar antes de la salida. Si cierra el día anterior, indica la fecha."))
        );
      }
    }
  }
  if (!problems.size) return true;
  for (const field of problems.keys()) field.setAttribute("aria-invalid", "true");
  function focusField(field: HTMLElement) {
    field.closest<HTMLDetailsElement>("details")?.setAttribute("open", "");
    field.focus();
  }
  renderInto(
    summary,
    <>
      <h3>{tr("Revisa estos campos")}</h3>
      <ul>
        {[...problems].map(([field, message], index) => (
          <li key={index}>
            <button type="button" className="text-btn" onClick={() => focusField(field)}>
              {message}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
  summary.focus();
  return false;
}
export function keepBookingFields(
  select: HTMLSelectElement,
  section: HTMLElement,
  suggestions: (kind: string) => DraftFields,
  configure: (section: HTMLElement, values: DraftFields) => void
) {
  let lastKind = select.value;
  const drafts = new Map<string, DraftFields>();
  select.addEventListener("change", () => {
    const edited = Object.fromEntries(
      Array.from(section.querySelectorAll<HTMLInputElement>("input"), (input) => [
        input.name || input.dataset.legField,
        input.value,
      ])
    );
    drafts.set(lastKind, edited);
    const kind = select.value;
    const sameJourney = Object.fromEntries(
      ["from", "to", "depart", "arrive", "arriveDate"]
        .filter((key) => Object.hasOwn(edited, key))
        .map((key) => [key, edited[key]])
    );
    const values = drafts.get(kind) ?? { ...suggestions(kind), ...sameJourney };
    renderInto(
      section,
      <LegFields value={section.hasAttribute("data-leg-details")} key={kind}>
        {kind ? bookingFields(kind) : null}
      </LegFields>
    );
    configure(section, values);
    lastKind = kind;
    updateBookingReview(select.form as Editor);
  });
}
export function addBooking(draft: Draft | null = null, defaults: DraftFields = {}, plannedId = "") {
  const fields = draft?.fields ?? defaults;
  const kind = fields.kind || (draft ? "" : "flight");
  const mail = draft?.channel === "mail";
  const pasted = draft?.channel === "paste";
  const today = localStamp().slice(0, 10);
  const selectedDay =
    workspace.tab === "Viaje" && workspace.planDay
      ? workspace.planDay
      : currentTrip().date > today
        ? currentTrip().date
        : today;
  const original =
    !draft || pasted
      ? ""
      : mail
        ? draft.fileIndex === ""
          ? ""
          : route(`/mail/${draft.id}/files/${draft.fileIndex}`)
        : route(`/imports/${draft.id}/document`);
  const evidence = draft ? (
    <section className="evidence">
      <h3>{pasted ? tr("Aportación original") : mail ? tr("Fuente del correo") : tr("Fuente del documento")}</h3>
      <p>{tr("Revisa los campos y selecciona a los viajeros que podrán consultar los datos privados.")}</p>
      {draft.format === "ics" && fields.bagDropReview ? <p>{fields.bagDropReview}</p> : ""}
      {pasted && !draft.text ? (
        ""
      ) : (
        <details open={true}>
          <summary>
            {draft.format === "csv" || draft.format === "ics"
              ? sources[draft.format]
              : pasted
                ? tr("Texto pegado")
                : tr("Texto extraído")}
          </summary>
          <pre>{draft.text || tr("No se ha reconocido texto. Puedes completar los campos a mano.")}</pre>
        </details>
      )}
      {pasted && draft.url ? reservationLink(draft.url, tr("Consultar enlace original")) : ""}
      {original ? <a href={original}>{tr("Descargar original")}</a> : ""}
    </section>
  ) : plannedId ? (
    <p>{tr("Comprueba los horarios y selecciona a quienes figuran en la nueva reserva.")}</p>
  ) : (
    <div className="entry-switch entry-methods">
      <span aria-current="true">
        <Icon name="edit" />
        {tr("Manual")}
      </span>
      {button("booking-import", tr("Importar"), "", "", { symbol: "inbox", name: tr("Importar reservas") })}
      {button("paste", tr("Pegar"), "", "", { symbol: "notes", name: tr("Pegar texto o enlace") })}
    </div>
  );
  modal(
    plannedId ? tr("Confirmar reserva prevista") : draft ? tr("Revisar importación") : tr("Añadir reserva"),
    <>
      {evidence}
      {form(
        "booking",
        <>
          {plannedId ? <input type="hidden" name="planned" defaultValue={plannedId} /> : ""}
          {draft ? <p className="full muted" role="status" data-missing-fields="" hidden></p> : ""}
          <label>
            {tr("Tipo")}
            <select aria-label={tr("Tipo de reserva")} name="kind" required>
              {draft ? <option value="">{tr("Elige el tipo de reserva")}</option> : ""}
              {Object.entries(types).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {control("date", tr("Fecha"), "date", draft ? "" : selectedDay, true)}
          <div id="kind-fields" className="form-grid full">
            {kind ? bookingFields(kind) : ""}
          </div>
          <fieldset className="full">
            <legend>{tr("Viajeros")}</legend>
            <p className="metadata reservation-privacy">
              {tr(
                "Las personas marcadas verán el localizador, el enlace, las notas y el billete de la reserva. Para un billete individual, usa Añadir documento después de guardar."
              )}
            </p>
            {currentTrip().members.map((m) => (
              <label key={m.id} className="check">
                <input
                  type="checkbox"
                  name="travelers"
                  value={m.id}
                  defaultChecked={Boolean(
                    (defaults.travelers || (pasted || plannedId ? [] : [currentTrip().me])).includes(m.id)
                  )}
                />
                <span>
                  {m.name}
                  {Boolean(m.withdrawn) && <small> · {tr("Acceso retirado")}</small>}
                </span>
              </label>
            ))}
          </fieldset>
          {control("locator", tr("Localizador privado"))}

          <details className="full booking-options">
            <summary>{tr("Billete, enlace y notas")}</summary>
            <div className="form-grid">
              {control("provider", tr("Proveedor"))}
              {control("url", tr("Enlace privado de la reserva"), "url", "", false, { maxLength: 2048 })}
              {extraLinkFields()}
              <label className="full">
                {tr("Nota privada")}
                <textarea name="note" maxLength={1000}></textarea>
              </label>
              {draft ? (
                <>
                  <input type="hidden" name={mail ? "mail" : pasted ? "paste" : "draft"} defaultValue={draft.id} />
                  {mail ? <input type="hidden" name="fileIndex" defaultValue={draft.fileIndex} /> : ""}
                </>
              ) : (
                <>
                  <label className="full">
                    {tr("Adjuntar billete PDF (hasta 4 MiB)")}
                    <input type="file" name="file" accept="application/pdf" aria-describedby="pdf-visibility" />
                  </label>
                  <p className="metadata full" id="pdf-visibility">
                    {tr(
                      "Todos los viajeros de la reserva podrán abrir este PDF. Para billetes individuales, guarda sin PDF y añade los documentos desde la ficha."
                    )}
                  </p>
                </>
              )}
            </div>
          </details>
          {plannedId ? (
            ""
          ) : (
            <>
              <div className="full" data-shared-booking="" hidden>
                <p>
                  {tr(
                    "El billete completo y el localizador común estarán disponibles para quien aporta la reserva y los viajeros de cualquiera de sus tramos. Las notas y asientos se guardan por tramo."
                  )}
                </p>
                {control("commonLocator", tr("Localizador común (si difiere del primer tramo)"))}
              </div>
              <div className="form-grid full" data-leg-list=""></div>
              <button type="button" data-add-leg="">
                {tr("Añadir otro tramo")}
              </button>
            </>
          )}
        </>,
        draft || plannedId ? tr("Confirmar y guardar reserva") : tr("Guardar reserva")
      )}
    </>
  );
  const formElement = ensure(dialog.querySelector<Editor>("form"));
  formElement.noValidate = true;
  if (draft) {
    const key = JSON.stringify([draft.channel, draft.id, draft.fileIndex]);
    const saved = reviewForms.get(key);
    if (saved) {
      reviewForms.delete(key);
      formElement.replaceWith(saved);
      return;
    }
    formElement.dataset.reviewKey = key;
  }
  formElement.elements.kind.value = kind;
  if (draft) {
    appendView(
      formElement,
      button(
        mail ? "mail-receipt" : pasted ? "discard-paste" : "discard-import",
        mail ? tr("Volver al correo") : tr("Descartar borrador"),
        "text-btn",
        draft.id
      )
    );
  }
  for (const [name, value] of Object.entries(fields)) {
    if (name === "travelers") continue;
    const input = formElement.elements[name];
    if (input) input.value = value;
  }
  setupBookingLegs(formElement, fields.additionalLegs || [], fields.commonLocator);
  const suggestedFields = (kind: string) =>
    TripAtlas.visits[kind] && !TripAtlas.visits[fields.kind ?? ""] && draft?.format === "ics"
      ? { ...fields, location: fields.summary || "", address: fields.address || fields.location || "" }
      : fields;
  keepBookingFields(
    ensure(formElement.querySelector<HTMLSelectElement>("select[name=kind]")),
    ensure(formElement.querySelector<HTMLElement>("#kind-fields")),
    suggestedFields,
    (section, values) => {
      for (const input of section.querySelectorAll<HTMLInputElement>("input")) {
        if (Object.hasOwn(values, input.name)) input.value = draftValue(values, input.name);
      }
    }
  );
  if (draft) {
    for (const options of formElement.querySelectorAll<HTMLDetailsElement>(".booking-options")) {
      if (
        Array.from(options.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), textarea")).some(
          (field) => field.value
        )
      )
        options.open = true;
    }
    updateBookingReview(formElement);
    formElement.addEventListener("input", () => updateBookingReview(formElement));
  }
}
