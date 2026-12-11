"use strict";

let checklistPatch = null;
const listNames = { task: tr("Tareas"), packing: tr("Equipaje") };

function checklistPanel(items) {
  const writable = me().role !== "viewer";
  const sections = Object.entries(listNames).map(([kind, heading]) => {
    const group = items.filter((item) => item.kind === kind);
    const rows = group.map((item) => {
      const scope = item.shared
        ? (item.assignee
          ? tr("Grupo · {name}", { name: nameOf(item.assignee) })
          : tr("Grupo · sin asignar"))
        : tr("Solo tú");
      const meta = [scope, item.day && longDate(item.day)].filter(Boolean).join(
        " · ",
      );
      return `<li><label class="check"><input type="checkbox" data-check-id="${
        esc(item.id)
      }"
        data-version="${item.version}" ${item.done ? "checked" : ""} ${
        writable ? "" : "disabled"
      }>
        <span>${esc(item.name)}<small>${esc(meta)}</small></span></label>${
        writable && item.owner === trip.me
          ? button("edit-check", tr("Editar"), "text-btn", item.id)
          : ""
      }</li>`;
    }).join("");
    const add = kind === "task" ? tr("Añadir tarea") : tr("Añadir al equipaje");
    return `<section><div class="section-head"><h3>${heading}</h3>${
      writable ? button("new-check", add, "primary", kind) : ""
    }</div>${
      rows
        ? '<ul class="checklist-items">' + rows + "</ul>"
        : '<p class="empty">' + tr("La lista está vacía en esta vista.") + "</p>"
    }</section>`;
  }).join("");
  return sections + `<details class="options"><summary>${tr("Plantillas y recuperación")}</summary>
    <p>${tr("Reutiliza una lista guardada o revisa los cambios en JSON de tu copia HTML.")}</p>
    <div class="actions">${button("templates", tr("Mis plantillas"))}${
      writable ? button("import-check", tr("Importar cambios sin conexión")) : ""
    }</div></details>` + passengerGuideLink;
}

async function templatesDialog() {
  const id = trip.id;
  const { templates } = await api(route("/checklist-templates"));
  if (trip?.id !== id) return;
  const rows = templates.map(t => `<li><strong>${esc(t.name)}</strong><small>${trn(t.count, "1 preparativos", "{n} preparativos")}${t.applied ? " · " + tr("Aplicada al viaje") : ""}</small>
    ${button("view-template", tr("Ver plantilla"), "", t.id)}</li>`).join("");
  modal(tr("Mis plantillas"), (rows ? `<ul class="checklist-items">${rows}</ul>` : "<p>" + tr("Aún no tienes plantillas guardadas.") + "</p>") +
    (trip.checklist.length ? button("save-template", tr("Guardar una plantilla")) : ""));
}

function saveTemplateDialog() {
  const options = trip.checklist.map(i => `<label class="check"><input type="checkbox" name="items" value="${esc(i.id)}">
    ${esc(i.name)} · ${esc(listNames[i.kind])} · ${i.shared ? tr("Grupo") : tr("Solo tú")}</label>`).join("");
  modal(tr("Guardar una plantilla"), form("save-template", `<input type="hidden" name="id" value="${crypto.randomUUID()}">` +
    control("name", tr("Nombre de la plantilla"), "text", "", true) +
    `<fieldset class="full"><legend>${tr("Elige hasta 200 preparativos")}</legend>${options}</fieldset>`,
    tr("Guardar plantilla")));
}

async function templateDialog(key) {
  const id = trip.id;
  const t = await api(route("/checklist-templates/" + key));
  if (trip?.id !== id) return;
  const rows = t.items.map(i => `<li>${esc(i.name)}<small>${esc([listNames[i.kind], i.shared ? tr("Grupo · sin asignar") : tr("Solo tú"),
    i.day && longDate(i.day)].filter(Boolean).join(" · "))}</small></li>`).join("");
  const apply = me().role !== "viewer" && !t.applied ? form("apply-template", `<input type="hidden" name="id" value="${esc(key)}">`, tr("Añadir al viaje")) : "";
  modal(t.name, `<ul class="checklist-items">${rows}</ul>` + (t.applied ? "<p>" + tr("Aplicada a este viaje.") + "</p>" : "") +
    apply + button("remove-template", tr("Eliminar plantilla"), "text-btn", key));
}

function checklistDialog(kind, item) {
  const options = [["", tr("Sin asignar")], ...trip.members.map(p => [p.id, p.name])];
  const newTitle = kind === "task" ? tr("Nueva tarea") : tr("Añadir al equipaje");
  const key = item?.id || crypto.randomUUID();
  modal(
    item ? tr("Editar preparativo") : newTitle,
    form(
      "checklist",
      `<input type="hidden" name="id" value="${esc(key)}">
      <input type="hidden" name="kind" value="${
        esc(kind)
      }"><input type="hidden" name="version" value="${item?.version ?? 0}">` +
        control(
          "name",
          kind === "task" ? tr("Tarea") : tr("Artículo de equipaje"),
          "text",
          item?.name || "",
          true,
          'maxlength="160"',
        ) +
        control("day", tr("Fecha (opcional)"), "date", item?.day ?? planDay) +
        `<label>${tr("Visibilidad")}<select name="visibility">
          <option value="private">${tr("Solo tú")}</option>
          <option value="group" ${item?.shared ? "selected" : ""}>${tr("Grupo")}</option>
        </select></label><label ${item?.shared ? "" : "hidden"}>${tr("Responsable")}
        <select name="assignee" ${item?.shared ? "" : "disabled"}>${
          options.map(([value, label]) => `<option value="${esc(value)}" ${
            value === item?.assignee ? "selected" : ""
          }>${esc(label)}</option>`).join("")
        }</select></label>`,
      tr("Guardar preparativo"),
    ) +
      (item
        ? button("remove-check", tr("Eliminar preparativo"), "text-btn", item.id)
        : ""),
  );
  const visibility = dialog.querySelector('[name="visibility"]');
  const assignee = dialog.querySelector('[name="assignee"]');
  visibility.addEventListener("change", () => {
    assignee.disabled = visibility.value === "private";
    assignee.closest("label").hidden = assignee.disabled;
  });
}

async function saveChecklist(data) {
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
  if (shared && assignee !== trip.me) mine = false;
  if (planDay) planDay = data.day;
  await refresh();
}

function importChecklistDialog() {
  checklistPatch = null;
  modal(
    tr("Importar cambios de preparativos"),
    form(
      "checklist-import",
      '<label class="full">' + tr("Archivo de cambios guardado desde la copia HTML") + '<input type="file" name="file" accept=".json,application/json" required></label>',
      tr("Revisar cambios"),
    ),
  );
}

async function reviewChecklist(file) {
  let patch;
  if (file.size > 6 * 1024 * 1024) {
    throw new Error(tr("El archivo de cambios supera los 6 MiB."));
  }
  try {
    patch = JSON.parse(await file.text());
  } catch {
    throw new Error(tr("Selecciona un archivo JSON de cambios de preparativos."));
  }
  const review = await api(route("/checklist/review"), patch);
  await refresh();
  const current = new Map(trip.checklist.map((i) => [i.id, i]));
  const rows = review.items.map((change, index) => {
    const item = current.get(change.id);
    if (!item || change.status === "unavailable") {
      return "<li>" + tr("Elemento eliminado o sin acceso") + "</li>";
    }
    const state = change.status === "unchanged"
      ? tr("Ya está así")
      : change.status === "conflict"
      ? tr("Ha cambiado en el viaje. Requiere revisión")
      : patch.items[index].done
      ? tr("Marcar como listo")
      : tr("Volver a pendiente");
    return `<li>${esc(item.name)} · ${state}</li>`;
  }).join("");
  checklistPatch = patch;
  modal(
    tr("Revisar cambios de preparativos"),
    "<ul>" + rows + "</ul>" +
      button("apply-checks", tr("Aplicar cambios compatibles"), "primary"),
  );
}

async function applyChecklist() {
  const result = await api(route("/checklist/reconcile"), checklistPatch);
  await refresh();
  checklistPatch = null;
  const labels = {
    applied: tr("Actualizado"),
    unchanged: tr("Ya estaba así"),
    conflict: tr("Conflicto. Revisa el elemento en el viaje"),
    unavailable: tr("Eliminado o sin acceso"),
  };
  const names = new Map(trip.checklist.map((i) => [i.id, i.name]));
  modal(
    tr("Resultado de la importación"),
    "<ul>" +
      result.items.map((item) =>
        `<li>${esc(names.get(item.id) || tr("Elemento no disponible"))} · ${
          labels[item.status]
        }</li>`
      ).join("") + "</ul>",
  );
}
