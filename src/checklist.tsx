import { type Fields, type ChecklistItem } from "./model";
import { tr, trn } from "./i18n";
import { me, nameOf, currentTrip, route, workspace, dialog } from "./workspace";
import { longDate } from "./format";
import { button, form, control } from "./ui";
import { destinationGuides, passengerGuideLink } from "./booking";
import { api, ensure, showError } from "./client";
import { modal } from "./dialog";
import { refresh, syncVisibleTrip } from "./navigation";
const listNames: Fields = { task: tr("Tareas"), packing: tr("Equipaje") };
export function checklistPanel(items: ChecklistItem[]) {
  const writable = me().role !== "viewer";
  const sections = Object.entries(listNames).map(([kind, heading]) => {
    const group = items.filter((item) => item.kind === kind);
    const rows = group.map((item) => {
      const scope = item.shared
        ? item.assignee
          ? tr("Grupo · {name}", { name: nameOf(item.assignee) })
          : tr("Grupo · sin asignar")
        : tr("Solo tú");
      const meta = [scope, item.day && longDate(item.day)].filter(Boolean).join(" · ");
      return (
        <li key={item.id}>
          <label className="check">
            <input
              type="checkbox"
              data-check-id={item.id}
              onChange={(event) => updateCheck(item, event.currentTarget)}
              data-version={item.version}
              defaultChecked={Boolean(item.done)}
              disabled={Boolean(!writable)}
            />
            <span>
              {item.name}
              <small>{meta}</small>
            </span>
          </label>
          {writable && item.owner === currentTrip().me
            ? button("edit-check", tr("Editar"), "text-btn", item.id)
            : ""}
        </li>
      );
    });
    const add = kind === "task" ? tr("Añadir tarea") : tr("Añadir al equipaje");
    return (
      <section key={kind}>
        <div className="section-head">
          <h3>{heading}</h3>
          {writable ? button("new-check", add, "primary", kind) : ""}
        </div>
        {rows ? (
          <ul className="checklist-items">{rows}</ul>
        ) : (
          <p className="empty">{tr("La lista está vacía en esta vista.")}</p>
        )}
      </section>
    );
  });
  return (
    <>
      {sections}
      <details className="options">
        <summary>{tr("Plantillas y recuperación")}</summary>
        <p>{tr("Reutiliza una lista guardada o revisa los cambios en JSON de tu copia HTML.")}</p>
        <div className="actions">
          {button("templates", tr("Mis plantillas"))}
          {writable ? button("import-check", tr("Importar cambios sin conexión")) : ""}
        </div>
      </details>
      {destinationGuides(passengerGuideLink)}
    </>
  );
}
export async function templatesDialog() {
  const id = currentTrip().id;
  const { templates } = await api<{ templates: { name: string; count: number; id: string; applied: boolean }[] }>(
    route("/checklist-templates")
  );
  if (workspace.trip?.id !== id) return;
  const rows = templates.map((t: { name: string; count: number; id: string; applied: boolean }) => (
    <li key={t.id}>
      <strong>{t.name}</strong>
      <small>
        {trn(t.count, "1 preparativos", "{n} preparativos")}
        {t.applied ? " · " + tr("Aplicada al viaje") : ""}
      </small>
      {button("view-template", tr("Ver plantilla"), "", t.id)}
    </li>
  ));
  modal(
    tr("Mis plantillas"),
    <>
      {rows.length ? (
        <ul className="checklist-items">{rows}</ul>
      ) : (
        <p>{tr("Aún no tienes plantillas guardadas.")}</p>
      )}
      {currentTrip().checklist.length ? button("save-template", tr("Guardar una plantilla")) : ""}
    </>
  );
}
export function saveTemplateDialog() {
  const options = currentTrip().checklist.map((i) => (
    <label key={i.id} className="check">
      <input type="checkbox" name="items" value={i.id} />
      {i.name} · {listNames[i.kind]} · {i.shared ? tr("Grupo") : tr("Solo tú")}
    </label>
  ));
  modal(
    tr("Guardar una plantilla"),
    form(
      "save-template",
      <>
        <input type="hidden" name="id" defaultValue={crypto.randomUUID()} />
        {control("name", tr("Nombre de la plantilla"), "text", "", true)}
        <fieldset className="full">
          <legend>{tr("Elige hasta 200 preparativos")}</legend>
          {options}
        </fieldset>
      </>,
      tr("Guardar plantilla")
    )
  );
}
export async function templateDialog(key: string) {
  const id = currentTrip().id;
  const t = await api<{ items: ChecklistItem[]; name: string; applied: boolean }>(
    route("/checklist-templates/" + key)
  );
  if (workspace.trip?.id !== id) return;
  const rows = t.items.map((i: ChecklistItem) => (
    <li key={i.id}>
      {i.name}
      <small>
        {[listNames[i.kind], i.shared ? tr("Grupo · sin asignar") : tr("Solo tú"), i.day && longDate(i.day)]
          .filter(Boolean)
          .join(" · ")}
      </small>
    </li>
  ));
  const apply =
    me().role !== "viewer" && !t.applied
      ? form("apply-template", <input type="hidden" name="id" defaultValue={key} />, tr("Añadir al viaje"))
      : "";
  modal(
    t.name,
    <>
      <ul className="checklist-items">{rows}</ul>
      {t.applied ? <p>{tr("Aplicada a este viaje.")}</p> : ""}
      {apply}
      {button("remove-template", tr("Eliminar plantilla"), "text-btn", key)}
    </>
  );
}
export function checklistDialog(kind: string, item?: ChecklistItem) {
  const options = [["", tr("Sin asignar")], ...currentTrip().members.map((p) => [p.id, p.name])];
  const newTitle = kind === "task" ? tr("Nueva tarea") : tr("Añadir al equipaje");
  const key = item?.id || crypto.randomUUID();
  modal(
    item ? tr("Editar preparativo") : newTitle,
    <>
      {form(
        "checklist",
        <>
          <input type="hidden" name="id" defaultValue={key} />
          <input type="hidden" name="kind" defaultValue={kind} />
          <input type="hidden" name="version" defaultValue={item?.version ?? 0} />
          {control(
            "name",
            kind === "task" ? tr("Tarea") : tr("Artículo de equipaje"),
            "text",
            item?.name || "",
            true,
            { maxLength: 160 }
          )}
          {control("day", tr("Fecha (opcional)"), "date", item?.day ?? workspace.planDay)}
          <label>
            {tr("Visibilidad")}
            <select name="visibility" defaultValue={item?.shared ? "group" : "private"}>
              <option value="private">{tr("Solo tú")}</option>
              <option value="group">{tr("Grupo")}</option>
            </select>
          </label>
          <label hidden={Boolean(!item?.shared)}>
            {tr("Responsable")}
            <select name="assignee" defaultValue={item?.assignee} disabled={Boolean(!item?.shared)}>
              {options.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </>,
        tr("Guardar preparativo")
      )}
      {item ? button("remove-check", tr("Eliminar preparativo"), "text-btn", item.id) : ""}
    </>
  );
  const visibility = ensure(dialog.querySelector<HTMLInputElement>('[name="visibility"]'));
  const assignee = ensure(dialog.querySelector<HTMLInputElement>('[name="assignee"]'));
  visibility.addEventListener("change", () => {
    assignee.disabled = visibility.value === "private";
    ensure(assignee.closest<HTMLElement>("label")).hidden = assignee.disabled;
  });
}
export async function saveChecklist(data: Fields) {
  const shared = data.visibility === "group";
  const assignee = shared ? data.assignee : "";
  await api(route("/checklist/" + data.id), {
    kind: data.kind,
    name: data.name,
    day: data.day,
    shared,
    assignee,
    version: Number(data.version),
  });
  if (shared && assignee !== currentTrip().me) workspace.mine = false;
  if (workspace.planDay) workspace.planDay = data.day;
  await refresh();
}
export function importChecklistDialog() {
  workspace.checklistPatch = null;
  modal(
    tr("Importar cambios de preparativos"),
    form(
      "checklist-import",
      <label className="full">
        {tr("Archivo de cambios guardado desde la copia HTML")}
        <input type="file" name="file" accept=".json,application/json" required />
      </label>,
      tr("Revisar cambios")
    )
  );
}
export async function reviewChecklist(file: File) {
  let patch;
  if (file.size > 6 * 1024 * 1024) {
    throw new Error(tr("El archivo de cambios supera los 6 MiB."));
  }
  try {
    patch = JSON.parse(await file.text());
  } catch {
    throw new Error(tr("Selecciona un archivo JSON de cambios de preparativos."));
  }
  const review = await api<{ items: { id: string; status: string }[] }>(route("/checklist/review"), patch);
  await refresh();
  const current = new Map(currentTrip().checklist.map((i) => [i.id, i]));
  const rows = review.items.map((change: { id: string; status: string }, index: number) => {
    const item = current.get(change.id);
    if (!item || change.status === "unavailable") {
      return <li>{tr("Elemento eliminado o sin acceso")}</li>;
    }
    const state =
      change.status === "unchanged"
        ? tr("Ya está así")
        : change.status === "conflict"
          ? tr("Ha cambiado en el viaje. Requiere revisión")
          : patch.items[index].done
            ? tr("Marcar como listo")
            : tr("Volver a pendiente");
    return (
      <li key={index}>
        {item.name} · {state}
      </li>
    );
  });
  workspace.checklistPatch = patch;
  modal(
    tr("Revisar cambios de preparativos"),
    <>
      <ul>{rows}</ul>
      {button("apply-checks", tr("Aplicar cambios compatibles"), "primary")}
    </>
  );
}
export async function applyChecklist() {
  const result = await api<{ items: { id: string; status: string }[] }>(
    route("/checklist/reconcile"),
    workspace.checklistPatch
  );
  await refresh();
  workspace.checklistPatch = null;
  const labels: Fields = {
    applied: tr("Actualizado"),
    unchanged: tr("Ya estaba así"),
    conflict: tr("Conflicto. Revisa el elemento en el viaje"),
    unavailable: tr("Eliminado o sin acceso"),
  };
  const names = new Map(currentTrip().checklist.map((i) => [i.id, i.name]));
  modal(
    tr("Resultado de la importación"),
    <ul>
      {result.items.map((item: { id: string; status: string }) => (
        <li key={item.id}>
          {names.get(item.id) || tr("Elemento no disponible")} · {labels[item.status]}
        </li>
      ))}
    </ul>
  );
}

async function updateCheck(item: ChecklistItem, el: HTMLInputElement) {
  el.disabled = true;
  try {
    await api(route("/checklist/" + item.id + "/status"), {
      done: el.checked,
      version: item.version,
    });
    await refresh();
  } catch (error) {
    el.checked = !el.checked;
    await syncVisibleTrip();
    showError(error);
  } finally {
    el.disabled = false;
  }
}
