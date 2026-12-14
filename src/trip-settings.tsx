import { modal } from "./dialog";
import { tr } from "./i18n";
import { form, control, button } from "./ui";
import { currentTrip } from "./workspace";
export function newTrip() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const zones = new Set([zone, "UTC", ...(Intl.supportedValuesOf?.("timeZone") || [])]);
  modal(
    tr("Crear un viaje"),
    form(
      "trip",
      <>
        {control("title", tr("Nombre del viaje"), "text", "", true)}
        {control("name", tr("Tu nombre"), "text", "", true)}
        {control("date", tr("Fecha de inicio"), "date", new Date().toLocaleDateString("sv-SE"), true)}
        {control("timezone", tr("Zona horaria"), "text", zone, true, {
          list: "trip-zones",
          "aria-describedby": "zone-hint",
          autoComplete: "off",
        })}
        <datalist id="trip-zones">
          {[...zones].map((z) => (
            <option key={z} value={z}></option>
          ))}
        </datalist>
        <small className="full" id="zone-hint">
          {tr("Busca la ciudad de destino. Usaremos su hora para la agenda y los avisos.")}
        </small>
      </>,
      tr("Crear viaje")
    )
  );
}
export function tripSettings() {
  // La zona solo cambia en un viaje sin contenido con horas: cambiarla las movería.
  const zoned =
    currentTrip().bookings.length ||
    currentTrip().planned.length ||
    currentTrip().ideas.length ||
    currentTrip().changes.length;
  const edit = currentTrip().demo ? (
    <p className="tall">{tr("El viaje de ejemplo no se puede editar.")}</p>
  ) : (
    form(
      "trip-settings",
      <>
        {control("title", tr("Nombre del viaje"), "text", currentTrip().title, true, { maxLength: 160 })}
        {control("date", tr("Fecha de inicio"), "date", currentTrip().date, true)}
        {control("timezone", tr("Zona horaria"), "text", currentTrip().timezone, true, {
          readOnly: Boolean(zoned),
        })}
        {zoned ? (
          <p className="full muted">
            {tr("La zona horaria ya no se puede cambiar: movería las horas de lo que tiene el viaje.")}
          </p>
        ) : (
          ""
        )}
      </>,
      tr("Guardar cambios")
    )
  );
  modal(
    tr("Datos del viaje"),
    <>
      {edit}
      <div className="actions">
        {button("duplicate-trip", tr("Duplicar viaje"))}
        {button("trip-delete-review", tr("Borrar el viaje"), "text-btn")}
      </div>
    </>
  );
}
