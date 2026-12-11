"use strict";

async function openFlightHistory(filters = { year: "", state: "", page: 1 }) {
  const states = { pending: tr("Por confirmar"), flown: tr("Volé"), missed: tr("No viajé") };
  const options = (selected, includeAll = false) =>
    (includeAll ? '<option value="">' + tr("Todos los estados") + "</option>" : "") +
    Object.entries(states).map(([value, label]) =>
      '<option value="' + value + '"' + (value === selected ? " selected" : "") + ">" + label + "</option>"
    ).join("");

  modal(tr("Mis vuelos"), `<div id="flight-history">
    <p>${tr("Tramos de tus viajes reales cuya hora de salida ya ha pasado. Solo tú ves las marcas y las estadísticas.")}</p>
    <form class="form-grid" role="search" aria-label="${tr("Filtrar historial")}">
      <label>${tr("Año de salida")}<input name="year" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="${tr("Todos")}" value="${esc(filters.year)}"></label>
      <label>${tr("Estado del vuelo")}<select name="state">${options(filters.state, true)}</select></label>
      <div class="actions"><button>${tr("Aplicar filtros")}</button></div></form>
    <div class="tall" data-results aria-live="polite">${tr("Cargando vuelos…")}</div></div>`);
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
    const number = n => n.toLocaleString(TripI18n.locale());
    results.innerHTML = `<h3>${filters.year ? tr("Estadísticas de {year}", { year: esc(filters.year) }) : tr("Estadísticas de todos los años")}</h3>
      <p>${trn(s.flown, "1 tramo volado", "{n} tramos volados", { n: number(s.flown) })} · ${trn(s.trips, "1 viaje", "{n} viajes", { n: number(s.trips) })} · ${trn(s.destinations, "1 destino", "{n} destinos", { n: number(s.destinations) })}</p>
      ${s.flown ? "<p>" + (s.mapped ? tr("{km} km en línea recta · {mapped} de {flown} tramos con ambas coordenadas.", { km: number(s.km), mapped: s.mapped, flown: s.flown }) :
        tr("Añade las coordenadas de salida y llegada a un tramo volado para calcular su distancia en línea recta.")) + "</p>" : ""}
      <h3>${tr("Historial")}</h3>${data.matched ? '<ul class="directory-results">' + records.map((r, i) =>
        `<li><strong>${esc(r.origin)} → ${esc(r.destination)}</strong>
        <small>${esc([r.number, r.day, r.departure, r.zone].filter(Boolean).join(" · "))}</small>
        <small>${esc(r.title)}</small>
        ${r.review ? "<small>" + tr("La reserva cambió desde tu última marca. Revisa el horario.") + "</small>" : ""}
        <div class="actions"><label>${tr("Estado en mi historial")}<select data-mark="${i}">${options(r.state)}</select></label>
        <button type="button" data-booking="${i}">${tr("Ver reserva")}</button></div></li>`
      ).join("") + '</ul>' : "<p>" + (s.total ? tr("Ningún vuelo coincide con el estado elegido.") :
        tr("Todavía no hay vuelos con salida pasada para este período.")) + "</p>"}
      ${data.pages > 1 ? `<nav class="actions" aria-label="${tr("Páginas del historial")}">
        ${data.page > 1 ? '<button type="button" data-page="previous">' + tr("Anterior") + "</button>" : ""}
        <span>${tr("Página {page} de {pages}", { page: data.page, pages: data.pages })}</span>
        ${data.page < data.pages ? '<button type="button" data-page="next">' + tr("Siguiente") + "</button>" : ""}</nav>` : ""}`;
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
        feedback(tr("Estado del vuelo guardado."));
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
      back.textContent = tr("Volver a Mis vuelos");
      back.addEventListener("click", () => openFlightHistory(filters).catch(showError));
      dialog.querySelector("header").after(back);
      back.focus();
    } catch (error) { report(error); }
  });
  await refreshPage();
}
