"use strict";

async function openFlightHistory(filters = { year: "", state: "", page: 1 }) {
  const states = { pending: "Por confirmar", flown: "Volé", missed: "No viajé" };
  const options = (selected, includeAll = false) =>
    (includeAll ? '<option value="">Todos los estados</option>' : "") +
    Object.entries(states).map(([value, label]) =>
      '<option value="' + value + '"' + (value === selected ? " selected" : "") + ">" + label + "</option>"
    ).join("");

  modal("Mis vuelos", `<div id="flight-history">
    <p>Tramos de tus viajes reales cuya hora de salida ya ha pasado. Solo tú ves las marcas y las estadísticas.</p>
    <form class="form-grid" role="search" aria-label="Filtrar historial">
      <label>Año de salida<input name="year" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Todos" value="${esc(filters.year)}"></label>
      <label>Estado del vuelo<select name="state">${options(filters.state, true)}</select></label>
      <div class="actions"><button>Aplicar filtros</button></div></form>
    <div class="tall" data-results aria-live="polite">Cargando vuelos…</div></div>`);
  const root = dialog.querySelector("#flight-history");
  const results = root.querySelector("[data-results]");
  let records = [], requestNumber = 0;
  const showing = () => root.isConnected && dialog.open;
  const report = error => { if (showing()) showError(error); };

  async function refreshPage() {
    const seq = ++requestNumber;
    const data = await api("/api/flight-history?" + new URLSearchParams(filters));
    if (seq !== requestNumber || !showing()) return;
    const s = data.stats;
    filters.page = data.page;
    records = data.rows;
    const counts = (n, one, many) => n.toLocaleString(TripI18n.locale()) + " " + (n === 1 ? one : many);
    results.innerHTML = `<h3>${filters.year ? "Estadísticas de " + esc(filters.year) : "Estadísticas de todos los años"}</h3>
      <p>${counts(s.flown, "tramo volado", "tramos volados")} · ${counts(s.trips, "viaje", "viajes")} · ${counts(s.destinations, "destino", "destinos")}</p>
      ${s.flown ? "<p>" + (s.mapped ? s.km.toLocaleString(TripI18n.locale()) + " km en línea recta · " + s.mapped + " de " + s.flown + " tramos con ambas coordenadas." :
        "Añade las coordenadas de salida y llegada a un tramo volado para calcular su distancia en línea recta.") + "</p>" : ""}
      <h3>Historial</h3>${data.matched ? '<ul class="directory-results">' + records.map((r, i) =>
        `<li><strong>${esc(r.origin)} → ${esc(r.destination)}</strong>
        <small>${esc([r.number, r.day, r.departure, r.zone].filter(Boolean).join(" · "))}</small>
        <small>${esc(r.title)}</small>
        ${r.review ? "<small>La reserva cambió desde tu última marca. Revisa el horario.</small>" : ""}
        <div class="actions"><label>Mi estado<select data-mark="${i}">${options(r.state)}</select></label>
        <button type="button" data-booking="${i}">Ver reserva</button></div></li>`
      ).join("") + '</ul>' : "<p>" + (s.total ? "Ningún vuelo coincide con el estado elegido." :
        "Todavía no hay vuelos con salida pasada para este período.") + "</p>"}
      ${data.pages > 1 ? `<nav class="actions" aria-label="Páginas del historial">
        ${data.page > 1 ? '<button type="button" data-page="previous">Anterior</button>' : ""}
        <span>Página ${data.page} de ${data.pages}</span>
        ${data.page < data.pages ? '<button type="button" data-page="next">Siguiente</button>' : ""}</nav>` : ""}`;
  }

  root.querySelector("form").addEventListener("submit", event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    filters = { year: fields.get("year"), state: fields.get("state"), page: 1 };
    refreshPage().catch(report);
  });
  root.addEventListener("change", async event => {
    const input = event.target.closest("[data-mark]");
    if (!input) return;
    const row = records[Number(input.dataset.mark)];
    input.disabled = true;
    try {
      await api("/api/trips/" + encodeURIComponent(row.trip) + "/bookings/" +
        encodeURIComponent(row.booking) + "/flight-outcome",
        { state: input.value, revision: row.revision, version: row.version });
      if (showing()) {
        await refreshPage();
        feedback("Estado del vuelo guardado.");
      }
    } catch (error) {
      input.value = row.state;
      if (error.status === 409 && showing()) await refreshPage().catch(report);
      report(error);
    } finally {
      input.disabled = false;
    }
  });
  root.addEventListener("click", async event => {
    const button = event.target.closest("[data-page],[data-booking]");
    if (!button) return;
    try {
      if (button.dataset.page) {
        filters.page += button.dataset.page === "previous" ? -1 : 1;
        await refreshPage();
        return;
      }
      const row = records[Number(button.dataset.booking)];
      await loadTrip(row.trip, "Viaje");
      if (!showing() || trip?.id !== row.trip) return;
      detail(row.booking);
      const back = document.createElement("button");
      back.type = "button";
      back.textContent = "Volver a Mis vuelos";
      back.addEventListener("click", () => openFlightHistory(filters).catch(showError));
      dialog.querySelector("header").after(back);
      back.focus();
    } catch (error) { report(error); }
  });
  await refreshPage();
}
