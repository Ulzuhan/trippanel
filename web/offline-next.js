// Los horarios y las rutas se pueden leer también en visores sin JavaScript.
// Las fechas UTC las calcula el servidor con la zona del viaje y el cambio de hora.
(() => {
  "use strict";
  const panel = document.querySelector("#offline-next");
  // Algunos visores de Android envían enlaces relativos de content: a otra aplicación.
  // Activar los enlaces solo al abrir directamente el archivo extraído.
  if (location.protocol === "file:") {
    for (const link of document.querySelectorAll("a[data-file]")) link.setAttribute("href", link.dataset.file);
  }
  const events = Array.from(document.querySelectorAll("[data-moments]"), row =>
    JSON.parse(row.dataset.moments).map(([instant, label]) => ({ instant, label, row })),
  ).flat().sort((a, b) => a.instant - b.instant);
  const en = document.documentElement.lang === "en";
  let previous;
  function refresh() {
    const now = Math.floor(Date.now() / 60000);
    const next = events.find(event => event.instant >= now);
    panel.hidden = !next;
    if (!next) return;
    const minutes = next.instant - now;
    const wait = minutes === 0 ? (en ? "now" : "ahora") :
      minutes < 60 ? new Intl.RelativeTimeFormat(en ? "en" : "es").format(minutes, "minute") :
      minutes < 1440 ? (en ? "in " : "en ") + Math.floor(minutes / 60) + " h " +
        String(minutes % 60).padStart(2, "0") + " min" : "";
    panel.querySelector("strong").textContent = [next.label, wait].filter(Boolean).join(" · ");
    if (previous === next) return;
    previous = next;
    panel.querySelector("h2").textContent = next.row.dataset.title;
    panel.querySelector("p").textContent = next.row.querySelector("p").textContent;
    const action = panel.querySelector("a");
    if (location.protocol === "content:") {
      action.hidden = true;
      return;
    }
    const files = [...next.row.querySelectorAll("a[download], a[href^='adjuntos/'], a[href^='#billete-']")];
    const current = files.filter(file => !file.closest("[data-previous]"));
    const only = current.length === 1 ? current[0] : files.length === 1 ? files[0] : null;
    const direct = only?.getAttribute("href").startsWith("adjuntos/");
    action.href = direct ? only.getAttribute("href") :
      "#" + (files.length ? next.row.querySelector('[id^="adjuntos-"]').id : next.row.id);
    action.textContent = direct && only.closest("[data-previous]") ?
      (en ? "Open ticket from before the change" : "Abrir billete anterior al cambio") :
      direct ? (en ? "Open saved ticket" : "Abrir billete guardado") :
      files.length ? (en ? "Go to saved tickets" : "Ir a los billetes guardados") :
      (en ? "View itinerary" : "Ver en la agenda");
  }
  refresh();
  window.setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh);
})();
