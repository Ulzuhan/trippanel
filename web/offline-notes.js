(() => {
  // La copia sin conexión no carga i18n.js en español: allí los textos quedan tal cual.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text, values) => values
    ? text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m)) : text;
  const section = document.querySelector("#trip-notes");
  section.addEventListener("input", event => {
    const input = event.target;
    if (!input.matches("textarea")) return;
    input.closest("article").querySelector("button").disabled =
      !input.value.trim() || input.value === input.defaultValue;
  });
  section.addEventListener("click", event => {
    if (!event.target.matches("button")) return;
    const input = event.target.closest("article").querySelector("textarea");
    const { trip, member } = section.dataset;
    const { id, version } = input.dataset;
    const patch = { format: "trippanel-note-v1", trip, member, id, version: Number(version), body: input.value };
    const url = URL.createObjectURL(new Blob([JSON.stringify(patch)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = tr("nota-{id}.json", { id });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
})();
