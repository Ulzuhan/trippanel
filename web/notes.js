"use strict";

function noteScope(n) {
  return n.shared ? "Grupo · " + nameOf(n.owner) : "Solo tú";
}

function noteTextArea(label, body) {
  return '<label class="full">' + esc(label) + '<textarea name="body" rows="7" maxlength="8000" required>\n' +
    esc(body) + '</textarea></label>';
}

function noteFields(n) {
  return '<input type="hidden" name="id" value="' + esc(n.id) +
    '"><input type="hidden" name="version" value="' + n.version + '">';
}

async function notesDialog(before = "") {
  const tripId = trip.id;
  const page = await api(route("/notes") + (before ? "?before=" + encodeURIComponent(before) : ""));
  if (trip?.id !== tripId) return;
  const rows = page.items.map(n => '<li>' + button("view-note", n.title, "text-btn", n.id) +
    '<small>' + esc([noteScope(n), n.day && longDate(n.day)].filter(Boolean).join(" · ")) + '</small></li>').join("");
  modal("Notas del viaje", (me().role === "viewer" ? "" :
    button("new-note", "Escribir nota") + button("import-note", "Importar nota editada")) +
    (rows ? '<ul class="checklist-items">' + rows + '</ul>' : '<p>Aún no hay notas en esta página.</p>') +
    (page.next ? button("notes-page", "Notas anteriores", "", page.next) : "") +
    (before ? button("notes-page", "Volver a las recientes") : ""));
}

async function viewNote(id, edit = false) {
  const tripId = trip.id;
  const n = await api(route("/notes/" + id));
  if (trip?.id !== tripId) return;
  const own = n.owner === trip.me && me().role !== "viewer";
  if (edit && own) return noteEditor(n);
  modal(n.title, '<small>' + esc([noteScope(n), n.day && longDate(n.day)].filter(Boolean).join(" · ")) +
    '</small><p class="note-body">' + esc(n.body) + '</p>' +
    (own ? button("edit-note", "Editar nota", "", n.id) : "") + button("notes-page", "Volver a las notas"));
}

function noteEditor(n) {
  const id = n?.id || crypto.randomUUID();
  modal(n ? "Editar nota" : "Escribir nota", form("note-save",
    noteFields({ id, version: n?.version ?? 0 }) +
    control("title", "Título", "text", n?.title || "", true, 'maxlength="160"') +
    control("day", "Día (opcional)", "date", n?.day ?? "") +
    noteTextArea("Texto de la nota", n?.body || "") +
    '<label class="check full"><input type="checkbox" name="shared" ' + (n?.shared ? "checked" : "") +
    '>Compartir con el grupo del viaje</label>', "Guardar nota") +
    (n ? button("remove-note", "Eliminar nota", "text-btn", id) : ""));
}

function confirmNoteRemoval(id) {
  const version = Number(dialog.querySelector('[name="version"]').value);
  modal("Eliminar nota", form("note-remove", noteFields({ id, version }) +
    '<p>Se eliminará del viaje para todas las personas que pueden verla.</p>', "Confirmar eliminación"));
}

async function reviewNoteFile(file) {
  if (!file || !file.size || file.size > 64 * 1024) throw new Error("Selecciona un archivo de nota de hasta 64 KiB.");
  let patch;
  try { patch = JSON.parse(await file.text()); } catch { throw new Error("El archivo de nota debe ser JSON."); }
  if (patch?.format !== "trippanel-note-v1" || patch.trip !== trip?.id || patch.member !== trip.me ||
      typeof patch.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(patch.id) ||
      !Number.isSafeInteger(patch.version) || patch.version < 1 ||
      typeof patch.body !== "string" || !patch.body.trim() || [...patch.body].length > 8000) {
    throw new Error("Selecciona una nota editada desde una copia de este viaje y perfil.");
  }
  return reviewNoteText(patch);
}

async function reviewNoteText(patch) {
  const tripId = trip.id;
  const current = await api(route("/notes/" + patch.id));
  if (trip?.id !== tripId) return;
  if (current.owner !== trip.me || me().role === "viewer") throw new Error("Solo el autor puede editar esta nota.");
  if (current.body === patch.body) {
    modal("Revisar nota editada", "<p>El viaje ya contiene este texto.</p>" + button("view-note", "Ver nota", "", current.id));
    return;
  }
  const changed = current.version !== patch.version;
  const message = changed
    ? "<p>La nota cambió desde la copia. Compara los textos y edita el que quieres guardar.</p>" : "";
  modal("Revisar nota editada", "<h3>" + esc(current.title) + "</h3><small>" + esc(noteScope(current)) + "</small>" +
    message + "<h4>Texto actual del viaje</h4><p class=\"note-body\">" + esc(current.body) + "</p>" +
    form("note-apply", noteFields(current) + noteTextArea("Texto que se guardará", patch.body), "Guardar texto revisado"));
}
