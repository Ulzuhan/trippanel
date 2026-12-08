(() => {
  // La copia sin conexión no carga i18n.js en español: allí los textos quedan tal cual.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text, values) => values
    ? text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m)) : text;
  const section = document.getElementById("offline-checklist");
  const save = document.getElementById("save-checklist");
  const inputs = [...section.querySelectorAll("input[data-id]")];
  const changed = () =>
    inputs.filter((input) => input.checked !== input.defaultChecked);
  section.addEventListener("change", () => {
    save.disabled = changed().length === 0;
  });
  save.addEventListener("click", () => {
    const items = changed().map((input) => ({
      id: input.dataset.id,
      done: input.checked,
      version: Number(input.dataset.version),
    }));
    const { trip, member } = section.dataset;
    const body = JSON.stringify({
      format: "trippanel-checklist-v1",
      trip,
      member,
      items,
    });
    const url = URL.createObjectURL(
      new Blob([body], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = tr("cambios-preparativos.json");
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
})();
