(() => {
  // La copia sin conexión no carga i18n.js en español: allí los textos quedan tal cual.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text, values) => values
    ? text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m)) : text;
  const section = document.getElementById("trip-ideas");
  const withPoints = section.dataset.points === "1";
  section.addEventListener("click", event => {
    const button = event.target.closest("button[data-version],button[data-new]");
    if (!button) return;
    const isNew = button.hasAttribute("data-new");
    const base = {};
    if (!isNew) {
      const item = button.closest("article");
      base.name = item.querySelector("h3").textContent;
      base.day = item.querySelector("time").textContent;
      base.note = item.querySelector("[data-note]").textContent;
      if (withPoints) {
        const point = item.querySelector("[data-lat]");
        base.point = point ? [Number(point.dataset.lat), Number(point.dataset.lon)] : null;
      }
    }
    const id = isNew ? crypto.randomUUID() : button.dataset.id;
    const version = isNew ? 0 : Number(button.dataset.version);
    const form = document.createElement("form");
    form.innerHTML = '<fieldset><legend></legend><p><label>' + tr("Lugar o plan") + ' <input name="name" maxlength="160" required></label></p>' +
      '<p><label>' + tr("Día de la idea") + ' <input type="date" name="day" required></label></p>' +
      '<p><label>' + tr("Nota") + ' <textarea name="note" maxlength="1000" rows="3"></textarea></label></p>' +
      (withPoints ? '<p><label>' + tr("Latitud") + ' <input type="number" name="lat" min="-90" max="90" step="any"></label></p>' +
        '<p><label>' + tr("Longitud") + ' <input type="number" name="lon" min="-180" max="180" step="any"></label></p>' : "") +
      '<button type="submit">' + tr("Guardar archivo de la idea") + '</button><p role="status"></p></fieldset>';
    form.querySelector("legend").textContent = isNew ? tr("Nueva idea personal") : tr("Editar {name}", { name: base.name });
    const controls = form.elements;
    controls.namedItem("name").value = base.name || "";
    controls.day.value = base.day || section.dataset.day;
    controls.note.value = base.note || "";
    if (withPoints && base.point) [controls.lat.value, controls.lon.value] = base.point;
    button.before(form);
    if (!isNew) button.hidden = true;
    controls.namedItem("name").focus();
    form.addEventListener("submit", submit => {
      submit.preventDefault();
      const message = form.querySelector('[role="status"]');
      const values = { name: controls.namedItem("name").value.trim(), day: controls.day.value, note: controls.note.value.trim() };
      if (!values.name) {
        message.textContent = tr("Escribe el nombre de la idea.");
        return;
      }
      if (withPoints) {
        if (Boolean(controls.lat.value) !== Boolean(controls.lon.value)) {
          message.textContent = tr("Completa ambas coordenadas o deja las dos vacías.");
          return;
        }
        values.point = controls.lat.value ? [controls.lat.valueAsNumber, controls.lon.valueAsNumber] : null;
      }
      const edits = {}, previous = {};
      for (const [key, value] of Object.entries(values)) {
        if (isNew || JSON.stringify(base[key]) !== JSON.stringify(value)) {
          edits[key] = value;
          if (!isNew) previous[key] = base[key];
        }
      }
      if (!Object.keys(edits).length) {
        message.textContent = tr("Esta idea sigue igual que en la copia.");
        return;
      }
      const patch = { format: "trippanel-idea-v1", trip: section.dataset.trip, member: section.dataset.member,
        id, version, base: previous, edits };
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(patch)], { type: "application/json" }));
      link.download = "idea-" + id + ".json";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      message.textContent = tr("Archivo preparado. Impórtalo en Ideas cuando vuelvas a tener conexión.");
    });
  });
})();
