import { type Note } from "./model";
import { tr } from "./i18n";
import { nameOf, currentTrip, route, workspace, me, dialog } from "./workspace";
import { api, ensure } from "./client";
import { button, form, control } from "./ui";
import { longDate } from "./format";
import { modal } from "./dialog";
function noteScope(n: Note) {
  return n.shared ? tr("Grupo · {name}", { name: nameOf(n.owner) }) : tr("Solo tú");
}
function noteTextArea(label: string, body: string) {
  return (
    <label className="full">
      {label}
      <textarea name="body" rows={7} maxLength={8000} required defaultValue={body} />
    </label>
  );
}
function noteFields(n: Pick<Note, "id" | "version">) {
  return (
    <>
      <input type="hidden" name="id" defaultValue={n.id} />
      <input type="hidden" name="version" defaultValue={n.version} />
    </>
  );
}
export async function notesDialog(before = "", day = "") {
  const tripId = currentTrip().id;
  const query = new URLSearchParams();
  if (day) query.set("day", day);
  if (before) query.set("before", before);
  const page = await api<{ items: Note[]; next: string }>(route("/notes") + "?" + query);
  if (workspace.trip?.id !== tripId) return;
  workspace.notesDay = day;
  const rows = page.items.map((n: Note) => (
    <li key={n.id}>
      {button("view-note", n.title, "text-btn", n.id)}
      <small>{[noteScope(n), n.day && longDate(n.day)].filter(Boolean).join(" · ")}</small>
    </li>
  ));
  const writable = me().role !== "viewer";
  modal(
    day ? tr("Notas del {day}", { day: longDate(day) }) : tr("Notas del viaje"),
    <>
      {writable ? button("new-note", tr("Escribir nota"), "primary") : ""}
      {rows.length ? <ul className="checklist-items">{rows}</ul> : <p>{tr("Aún no hay notas en esta página.")}</p>}
      {page.next ? button("notes-page", tr("Notas anteriores"), "", page.next) : ""}
      {before ? button("notes-page", tr("Volver a las recientes")) : ""}
      {day ? button("all-notes", tr("Ver todas las notas del viaje"), "text-btn") : ""}
      {writable && !day ? (
        <details className="options">
          <summary>{tr("Recuperar una nota sin conexión")}</summary>
          <p>{tr("Elige el JSON que guardaste al editar la nota en la copia HTML.")}</p>
          {button("import-note", tr("Importar nota editada"))}
        </details>
      ) : (
        ""
      )}
    </>
  );
}
export async function viewNote(id: string, edit = false) {
  const tripId = currentTrip().id;
  const n = await api<Note>(route("/notes/" + id));
  if (workspace.trip?.id !== tripId) return;
  const own = n.owner === currentTrip().me && me().role !== "viewer";
  if (edit && own) return noteEditor(n);
  modal(
    n.title,
    <>
      <small>{[noteScope(n), n.day && longDate(n.day)].filter(Boolean).join(" · ")}</small>
      <p className="note-body">{n.body}</p>
      {own ? button("edit-note", tr("Editar nota"), "", n.id) : ""}
      {button("notes-page", tr("Volver a las notas"))}
    </>
  );
}
export function noteEditor(n: Note | null = null) {
  const id = n?.id || crypto.randomUUID();
  modal(
    n ? tr("Editar nota") : tr("Escribir nota"),
    <>
      {form(
        "note-save",
        <>
          {noteFields({ id, version: n?.version ?? 0 })}
          {control("title", tr("Título"), "text", n?.title || "", true, { maxLength: 160 })}
          {control("day", tr("Día (opcional)"), "date", n?.day ?? workspace.notesDay)}
          {noteTextArea(tr("Texto de la nota"), n?.body || "")}
          <label className="check full">
            <input type="checkbox" name="shared" defaultChecked={Boolean(n?.shared)} />
            {tr("Compartir con el grupo del viaje")}
          </label>
        </>,
        tr("Guardar nota")
      )}
      {n ? button("remove-note", tr("Eliminar nota"), "text-btn", id) : ""}
    </>
  );
}
export function confirmNoteRemoval(id: string) {
  const version = Number(ensure(dialog.querySelector<HTMLInputElement>('[name="version"]')).value);
  modal(
    tr("Eliminar nota"),
    form(
      "note-remove",
      <>
        {noteFields({ id, version })}
        <p>{tr("Se eliminará del viaje para todas las personas que pueden verla.")}</p>
      </>,
      tr("Confirmar eliminación")
    )
  );
}
export async function reviewNoteFile(file: File) {
  if (!file || !file.size || file.size > 64 * 1024)
    throw new Error(tr("Selecciona un archivo de nota de hasta 64 KiB."));
  let patch;
  try {
    patch = JSON.parse(await file.text());
  } catch {
    throw new Error(tr("El archivo de nota debe ser JSON."));
  }
  if (
    patch?.format !== "trippanel-note-v1" ||
    patch.trip !== workspace.trip?.id ||
    patch.member !== currentTrip().me ||
    typeof patch.id !== "string" ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(patch.id) ||
    !Number.isSafeInteger(patch.version) ||
    patch.version < 1 ||
    typeof patch.body !== "string" ||
    !patch.body.trim() ||
    [...patch.body].length > 8000
  ) {
    throw new Error(tr("Selecciona una nota editada desde una copia de este viaje y perfil."));
  }
  return reviewNoteText(patch);
}
export async function reviewNoteText(patch: { id: string; version: number; body: string }) {
  const tripId = currentTrip().id;
  const current = await api<Note>(route("/notes/" + patch.id));
  if (workspace.trip?.id !== tripId) return;
  if (current.owner !== currentTrip().me || me().role === "viewer")
    throw new Error(tr("Solo el autor puede editar esta nota."));
  if (current.body === patch.body) {
    modal(
      tr("Revisar nota editada"),
      <>
        <p>{tr("El viaje ya contiene este texto.")}</p>
        {button("view-note", tr("Ver nota"), "", current.id)}
      </>
    );
    return;
  }
  const changed = current.version !== patch.version;
  const message = changed ? (
    <p>{tr("La nota cambió desde la copia. Compara los textos y edita el que quieres guardar.")}</p>
  ) : (
    ""
  );
  modal(
    tr("Revisar nota editada"),
    <>
      <h3>{current.title}</h3>
      <small>{noteScope(current)}</small>
      {message}
      <h4>{tr("Texto actual del viaje")}</h4>
      <p className="note-body">{current.body}</p>
      {form(
        "note-apply",
        <>
          {noteFields(current)}
          {noteTextArea(tr("Texto que se guardará"), patch.body)}
        </>,
        tr("Guardar texto revisado")
      )}
    </>
  );
}
