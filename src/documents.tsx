import { renderInto } from "./dom";
import { type Booking } from "./model";
import { tr } from "./i18n";
import { route, currentTrip, nameOf, dialog } from "./workspace";
import { titleOf, shortDate, sharedWith } from "./format";
import { button, form } from "./ui";
import { type Editor } from "./forms";
import { dialogState, dialogStep, modal } from "./dialog";
import { ensure, asBase64, api, asError, feedback } from "./client";
import { refresh } from "./navigation";
import { directoryDetail } from "./directory";
import { detail } from "./booking";
export function additionalTicketLinks(b: Booking, css = "button") {
  return (b.private?.documents || []).map((doc) => {
    const label = doc.previous ? tr("Anterior al cambio · {name}", { name: doc.name }) : doc.name;
    const file = route("/documents/" + encodeURIComponent(doc.id));
    return (
      <a
        key={doc.id}
        className={css}
        href={file}
        aria-label={[label, titleOf(b), shortDate(b.date, true)].join(" · ")}
      >
        {label}
      </a>
    );
  });
}
function editableDocuments(b: Booking) {
  const docs = (b.private?.documents || []).filter((doc) => doc.canReplace);
  if (b.private?.attachment && !b.multiLeg && b.contributor === currentTrip().me) {
    docs.unshift({ id: b.id, name: b.private.attachment, travelers: b.travelers, version: 1 });
  }
  return docs;
}
export function documentActions(b: Booking) {
  if (!b.canPropose) return "";
  const docs = editableDocuments(b);
  const add = button("booking-document", tr("Añadir documento"), "text-btn", b.id, { symbol: "plus" });
  if (!docs.length) return add;
  return (
    <details className="document-management">
      <summary>{tr("Gestionar documentos")}</summary>
      <div className="stack tall">
        {add}
        {docs.map((doc) => {
          return (
            <div key={doc.id} className="document-row">
              <strong>{doc.name}</strong>
              <p className="metadata">
                {sharedWith(doc.travelers)}
              </p>
              <div className="actions">
                {b.travelers.some((id) => id !== currentTrip().me) &&
                  button("document-access", tr("Editar acceso"), "text-btn", b.id + "/" + doc.id, {
                    name: tr("Editar acceso") + " · " + doc.name,
                  })}
                {button("booking-document", tr("Sustituir"), "text-btn", b.id + "/" + doc.id, {
                  name: tr("Sustituir {name}", { name: doc.name }),
                })}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}
export function documentDialog(id: string, trigger: HTMLElement, accessOnly = false) {
  const [booking, replace] = id.split("/");
  const b = currentTrip().bookings.find((item) => item.id === booking);
  if (!b?.canPropose) throw new Error(tr("Reserva no disponible."));
  const old = replace ? editableDocuments(b).find((doc) => doc.id === replace) : undefined;
  if ((replace || accessOnly) && !old) throw new Error(tr("Reserva no disponible."));
  const others = b.travelers.filter((person) => person !== currentTrip().me);
  const trail = dialogState().directory;
  const heading = accessOnly
    ? tr("Acceso al documento")
    : old
      ? tr("Sustituir {name}", { name: old.name })
      : tr("Añadir documento");
  dialogStep(
    () =>
      modal(
        heading,
        form(
          "booking-document",
          <>
            <p className="full">
              {titleOf(b)} · {shortDate(b.date, true)}
            </p>
            {accessOnly ? (
              <div className="full access-person">
                <strong>{old!.name}</strong>
                <span>{tr("Se conserva el archivo original.")}</span>
              </div>
            ) : (
              <>
                <label className="full">
                  {tr("Documento PDF, PNG o JPEG")}
                  <input
                    type="file"
                    name="file"
                    accept=".pdf,.png,.jpg,.jpeg"
                    aria-describedby="document-limits"
                    required
                  />
                </label>
                <p className="metadata full" id="document-limits">
                  {tr(
                    "Hasta 4 MiB por archivo y 24 megapíxeles por imagen. Puedes añadir 10 documentos por tramo."
                  )}
                </p>
                <label className="full" hidden>
                  {tr("Nombre del archivo con extensión")}
                  <input name="filename" type="text" maxLength={120} autoComplete="off" disabled />
                </label>
              </>
            )}
            {others.length ? (
              <fieldset className="full">
                <legend>{tr("Compartir este documento con")}</legend>
                <p className="metadata">
                  {tr(
                    "Solo tú y las personas que marques podréis abrirlo. Deja las casillas vacías para guardarlo en privado."
                  )}
                </p>
                {others.map((person) => (
                  <label key={person} className="check">
                    <input
                      type="checkbox"
                      name="travelers"
                      value={person}
                      defaultChecked={Boolean(old?.travelers.includes(person))}
                    />
                    <span>
                      {nameOf(person)}
                      {Boolean(currentTrip().members.find((m) => m.id === person)?.withdrawn) && (
                        <small> · {tr("Acceso retirado")}</small>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="full">{tr("Solo tú podrás abrir este documento.")}</p>
            )}
            {accessOnly ? (
              <p className="full metadata">{tr("Las copias ya descargadas se conservan.")}</p>
            ) : old ? (
              <p className="full">
                {tr(
                  "El archivo anterior dejará de estar disponible en TripPanel. Las copias ya descargadas se conservan."
                )}
              </p>
            ) : (
              ""
            )}
          </>,
          accessOnly ? tr("Guardar permisos") : old ? tr("Confirmar sustitución") : tr("Guardar documento")
        )
      ),
    tr("Volver a la reserva"),
    trigger
  );
  const editor = ensure(dialog.querySelector<Editor>('[data-form="booking-document"]'));
  if (!accessOnly) {
    const { file, filename } = editor.elements;
    file.addEventListener("change", () => {
      const selected = file.files?.[0];
      filename.disabled = filename.parentElement!.hidden = !selected;
      filename.value = selected?.name || "";
      if (filename.value.length > 120) filename.focus();
    });
  }
  editor.documentState = {
    accessOnly,
    booking,
    old,
    trail,
    path: route(accessOnly ? "/documents/access" : "/documents"),
    requestId: Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0")
    ).join(""),
  };
}
export async function submitDocument(element: Editor, fields: FormData) {
  const { booking, old, trail, path, requestId, accessOnly } = element.documentState;
  const data = { booking, requestId, travelers: fields.getAll("travelers") };
  if (!accessOnly) {
    const file = fields.get("file");
    if (!(file instanceof File) || !file.size) throw new Error(tr("Selecciona un PDF, PNG o JPEG."));
    const name = String(fields.get("filename") ?? "").trim() || file.name;
    if (name.length > 120)
      throw new Error(tr("Acorta el nombre del archivo a 120 caracteres, incluida la extensión."));
    Object.assign(data, { name, file: await asBase64(file) });
  }
  if (old) Object.assign(data, { replace: old.id, version: old.version });
  if (!element.isConnected || !dialog.open) return;
  try {
    await api(path, data);
  } catch (cause) {
    const error = asError(cause);
    if (!element.isConnected || !dialog.open) return;
    if (error.status) throw error;
    throw new Error(
      tr("No pudimos confirmar el guardado. Reintenta sin cambiar los datos para evitar duplicados.")
    );
  }
  if (!element.isConnected || !dialog.open) return;
  try {
    await refresh();
  } catch {
    if (element.isConnected && dialog.open) {
      dialog.close();
      feedback(
        accessOnly
          ? tr("Permisos guardados.")
          : tr("Documento guardado. La reserva se actualizará cuando recuperes la conexión.")
      );
    }
    return;
  }
  if (!element.isConnected || !dialog.open) return;
  if (!currentTrip().bookings.some((b) => b.id === booking)) {
    dialog.close();
    return;
  }
  if (trail) directoryDetail(booking, trail);
  else detail(booking);
  const status = ensure(dialog.querySelector<HTMLElement>("[data-dialog-status]"));
  renderInto(
    status,
    <p role="status">{accessOnly ? tr("Permisos guardados.") : tr("Documento guardado.")}</p>
  );
}
