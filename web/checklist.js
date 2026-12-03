"use strict";

let checklistPatch = null;
const listNames = { task: "Tareas", packing: "Equipaje" };

function checklistPanel(items) {
  const writable = me().role !== "viewer";
  const sections = Object.entries(listNames).map(([kind, heading]) => {
    const group = items.filter((item) => item.kind === kind);
    const rows = group.map((item) => {
      const scope = item.shared
        ? (item.assignee
          ? "Grupo · " + nameOf(item.assignee)
          : "Grupo · sin asignar")
        : "Solo tú";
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
          ? button("edit-check", "Editar", "text-btn", item.id)
          : ""
      }</li>`;
    }).join("");
    const add = kind === "task" ? "Añadir tarea" : "Añadir al equipaje";
    return `<section><div class="section-head"><h3>${heading}</h3>${
      writable ? button("new-check", add, "", kind) : ""
    }</div>${
      rows
        ? '<ul class="checklist-items">' + rows + "</ul>"
        : '<p class="empty">La lista está vacía en esta vista.</p>'
    }</section>`;
  }).join("");
  return sections + passengerGuideLink + button("templates", "Mis plantillas") +
    (writable ? button("import-check", "Importar cambios sin conexión") : "");
}

async function templatesDialog() {
  const id = trip.id;
  const { templates } = await api(route("/checklist-templates"));
  if (trip?.id !== id) return;
  const rows = templates.map(t => `<li><strong>${esc(t.name)}</strong><small>${t.count} preparativos${t.applied ? " · Aplicada al viaje" : ""}</small>
    ${button("view-template", "Ver plantilla", "", t.id)}</li>`).join("");
  modal("Mis plantillas", (rows ? `<ul class="checklist-items">${rows}</ul>` : "<p>Aún no tienes plantillas guardadas.</p>") +
    (trip.checklist.length ? button("save-template", "Guardar una plantilla") : ""));
}

function saveTemplateDialog() {
  const options = trip.checklist.map(i => `<label class="check"><input type="checkbox" name="items" value="${esc(i.id)}">
    ${esc(i.name)} · ${esc(listNames[i.kind])} · ${i.shared ? "Grupo" : "Solo tú"}</label>`).join("");
  modal("Guardar una plantilla", form("save-template", `<input type="hidden" name="id" value="${crypto.randomUUID()}">` +
    control("name", "Nombre de la plantilla", "text", "", true) +
    `<fieldset class="full"><legend>Elige hasta 200 preparativos</legend>${options}</fieldset>`,
    "Guardar plantilla"));
}

async function templateDialog(key) {
  const id = trip.id;
  const t = await api(route("/checklist-templates/" + key));
  if (trip?.id !== id) return;
  const rows = t.items.map(i => `<li>${esc(i.name)}<small>${esc([listNames[i.kind], i.shared ? "Grupo · sin asignar" : "Solo tú",
    i.day && longDate(i.day)].filter(Boolean).join(" · "))}</small></li>`).join("");
  const apply = me().role !== "viewer" && !t.applied ? form("apply-template", `<input type="hidden" name="id" value="${esc(key)}">`, "Añadir al viaje") : "";
  modal(t.name, `<ul class="checklist-items">${rows}</ul>` + (t.applied ? "<p>Aplicada a este viaje.</p>" : "") +
    apply + button("remove-template", "Eliminar plantilla", "text-btn", key));
}

function checklistDialog(kind, item) {
  const choice = !item?.shared
    ? "private"
    : item.assignee
    ? "member/" + item.assignee
    : "group";
  const options = [
    ["private", "Solo yo"],
    ["group", "Grupo · sin asignar"],
    ...trip.members.map((p) => ["member/" + p.id, "Grupo · " + p.name]),
  ];
  const newTitle = kind === "task" ? "Nueva tarea" : "Añadir al equipaje";
  const key = item?.id || crypto.randomUUID();
  modal(
    item ? "Editar preparativo" : newTitle,
    form(
      "checklist",
      `<input type="hidden" name="id" value="${esc(key)}">
      <input type="hidden" name="kind" value="${
        esc(kind)
      }"><input type="hidden" name="version" value="${item?.version ?? 0}">` +
        control(
          "name",
          kind === "task" ? "Tarea" : "Artículo de equipaje",
          "text",
          item?.name || "",
          true,
          'maxlength="160"',
        ) +
        control("day", "Fecha (opcional)", "date", item?.day ?? planDay) +
        '<label class="full">Visibilidad y responsable<select name="responsibility">' +
        options.map(([value, label]) =>
          `<option value="${esc(value)}" ${
            value === choice ? "selected" : ""
          }>${esc(label)}</option>`
        ).join("") +
        "</select></label>",
      "Guardar preparativo",
    ) +
      (item
        ? button("remove-check", "Eliminar preparativo", "text-btn", item.id)
        : ""),
  );
}

async function saveChecklist(data) {
  const assignee = data.responsibility.startsWith("member/")
    ? data.responsibility.slice(7)
    : "";
  const shared = data.responsibility !== "private";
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
    "Importar cambios de preparativos",
    form(
      "checklist-import",
      '<label class="full">Archivo de cambios guardado desde la copia HTML<input type="file" name="file" accept=".json,application/json" required></label>',
      "Revisar cambios",
    ),
  );
}

async function reviewChecklist(file) {
  let patch;
  if (file.size > 6 * 1024 * 1024) {
    throw new Error("El archivo de cambios supera los 6 MiB.");
  }
  try {
    patch = JSON.parse(await file.text());
  } catch {
    throw new Error("Selecciona un archivo JSON de cambios de preparativos.");
  }
  const review = await api(route("/checklist/review"), patch);
  await refresh();
  const current = new Map(trip.checklist.map((i) => [i.id, i]));
  const rows = review.items.map((change, index) => {
    const item = current.get(change.id);
    if (!item || change.status === "unavailable") {
      return "<li>Elemento eliminado o sin acceso</li>";
    }
    const state = change.status === "unchanged"
      ? "Ya está así"
      : change.status === "conflict"
      ? "Ha cambiado en el viaje. Requiere revisión"
      : patch.items[index].done
      ? "Marcar como listo"
      : "Volver a pendiente";
    return `<li>${esc(item.name)} · ${state}</li>`;
  }).join("");
  checklistPatch = patch;
  modal(
    "Revisar cambios de preparativos",
    "<ul>" + rows + "</ul>" +
      button("apply-checks", "Aplicar cambios compatibles", "primary"),
  );
}

async function applyChecklist() {
  const result = await api(route("/checklist/reconcile"), checklistPatch);
  await refresh();
  checklistPatch = null;
  const labels = {
    applied: "Actualizado",
    unchanged: "Ya estaba así",
    conflict: "Conflicto. Revisa el elemento en el viaje",
    unavailable: "Eliminado o sin acceso",
  };
  const names = new Map(trip.checklist.map((i) => [i.id, i.name]));
  modal(
    "Resultado de la importación",
    "<ul>" +
      result.items.map((item) =>
        `<li>${esc(names.get(item.id) || "Elemento no disponible")} · ${
          labels[item.status]
        }</li>`
      ).join("") + "</ul>",
  );
}
