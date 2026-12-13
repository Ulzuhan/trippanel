"use strict";

// El original de la reserva puede pertenecer a varios tramos. Los documentos
// añadidos después siempre llevan su propio enlace y su propia lista de acceso.
function additionalTicketLinks(b, css = "button") {
  return (b.private?.documents || []).map(doc => {
    const label = doc.previous ? tr("Anterior al cambio · {name}", { name: doc.name }) : doc.name;
    const file = route("/documents/" + encodeURIComponent(doc.id));
    return `<a class="${css}" href="${esc(file)}" aria-label="${esc(
      [label, titleOf(b), shortDate(b.date, true)].join(" · ")
    )}">${esc(label)}</a>`;
  }).join("");
}

function editableDocuments(b) {
  const docs = (b.private?.documents || []).filter(doc => doc.canReplace);
  if (b.private?.attachment && !b.multiLeg && b.contributor === trip.me) {
    docs.unshift({ id: b.id, name: b.private.attachment, travelers: b.travelers, version: 1 });
  }
  return docs;
}

function documentActions(b) {
  if (!b.canPropose) return "";
  const docs = editableDocuments(b);
  const add = button("booking-document", tr("Añadir documento"), "", b.id);
  if (!docs.length) return add;
  return `<details class="document-management"><summary>${tr("Gestionar documentos")}</summary><div class="stack tall">${add}
    ${docs.map(doc => {
      const people = doc.travelers.filter(p => p !== trip.me).map(nameOf);
      return `<div><p class="metadata">${esc(people.length
        ? tr("Lo veis tú y {people}", { people: listText(people) })
        : tr("Solo tú"))}</p>${button("booking-document", tr("Sustituir {name}", { name: doc.name }),
          "text-btn", b.id + "/" + doc.id)}</div>`;
    }).join("")}</div></details>`;
}

function documentDialog(id, trigger) {
  const [booking, replace] = id.split("/");
  const b = trip.bookings.find(item => item.id === booking);
  if (!b?.canPropose) throw new Error(tr("Reserva no disponible."));
  const old = replace && editableDocuments(b).find(doc => doc.id === replace);
  if (replace && !old) throw new Error(tr("Reserva no disponible."));
  const others = b.travelers.filter(person => person !== trip.me);
  const trail = dialog.querySelector("[data-directory-trail]")?.directoryTrail;
  const heading = old ? tr("Sustituir {name}", { name: old.name }) : tr("Añadir documento");
  dialogStep(() => modal(heading, form("booking-document", `
    <p class="full">${esc(titleOf(b))} · ${esc(shortDate(b.date, true))}</p>
    <label class="full">${tr("Documento PDF, PNG o JPEG")}
      <input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required aria-describedby="document-limits">
    </label>
    <p class="metadata full" id="document-limits">${tr("Hasta 4 MiB por archivo y 24 megapíxeles por imagen. Puedes añadir 10 documentos por tramo.")}</p>
    <label class="full" hidden>${tr("Nombre del archivo con extensión")}
      <input name="filename" type="text" maxlength="120" autocomplete="off" disabled>
    </label>
    ${others.length ? `<fieldset class="full"><legend>${tr("Compartir este documento con")}</legend>
      <p class="metadata">${tr("Solo tú y las personas que marques podréis abrirlo. Deja las casillas vacías para guardarlo en privado.")}</p>
      ${others.map(person => `<label class="check"><input type="checkbox" name="travelers"
        value="${esc(person)}" ${old?.travelers.includes(person) ? "checked" : ""}>${esc(nameOf(person))}</label>`).join("")}
    </fieldset>` : `<p class="full">${tr("Solo tú podrás abrir este documento.")}</p>`}
    ${old ? `<p class="full">${tr("El archivo anterior dejará de estar disponible en TripPanel. Las copias ya descargadas se conservan.")}</p>` : ""}`,
    old ? tr("Confirmar sustitución") : tr("Guardar documento"))), tr("Volver a la reserva"), trigger);
  const editor = dialog.querySelector('[data-form="booking-document"]');
  const { file, filename } = editor.elements;
  file.addEventListener("change", () => {
    const selected = file.files[0];
    filename.disabled = filename.parentElement.hidden = !selected;
    filename.value = selected?.name || "";
    if (filename.value.length > 120) filename.focus();
  });
  editor.documentState = {
    booking, old, trail, path: route("/documents"),
    requestId: Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join(""),
  };
}

async function submitDocument(element, fields) {
  const { booking, old, trail, path, requestId } = element.documentState;
  const file = fields.get("file");
  if (!file?.size) throw new Error(tr("Selecciona un PDF, PNG o JPEG."));
  const name = fields.get("filename")?.trim() || file.name;
  if (name.length > 120) throw new Error(tr("Acorta el nombre del archivo a 120 caracteres, incluida la extensión."));
  const data = { booking, requestId, name, travelers: fields.getAll("travelers"), file: await asBase64(file) };
  if (old) Object.assign(data, { replace: old.id, version: old.version });
  if (!element.isConnected || !dialog.open) return;
  try {
    await api(path, data);
  } catch (error) {
    if (!element.isConnected || !dialog.open) return;
    if (error.status) throw error;
    throw new Error(tr("No pudimos confirmar el guardado. Reintenta sin cambiar los datos para evitar duplicados."));
  }
  if (!element.isConnected || !dialog.open) return;
  try {
    await refresh();
  } catch {
    if (element.isConnected && dialog.open) {
      dialog.close();
      feedback(tr("Documento guardado. La reserva se actualizará cuando recuperes la conexión."));
    }
    return;
  }
  if (!element.isConnected || !dialog.open) return;
  if (!trip.bookings.some(b => b.id === booking)) {
    dialog.close();
    return;
  }
  if (trail) directoryDetail(booking, trail);
  else detail(booking);
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  dialog.querySelector("header").after(status);
  status.textContent = tr("Documento guardado.");
}
