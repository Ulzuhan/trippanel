import { type Fields } from "./model";
import { tr, TripI18n, trn } from "./i18n";
import { modal, setDialogBack } from "./dialog";
import { ensure, showError, api, feedback, asError } from "./client";
import { dialog, workspace } from "./workspace";
import { renderInto } from "./dom";
import { type Editor } from "./forms";
import { loadTrip } from "./navigation";
import { detail } from "./booking";
interface FlightRecord {
  trip: string;
  booking: string;
  origin: string;
  destination: string;
  number: string;
  day: string;
  departure: string;
  zone: string;
  title: string;
  review: boolean;
  state: string;
  version: number;
  revision: number;
}
export async function openFlightHistory(filters = { year: "", state: "", page: 1 }) {
  const states: Fields = { pending: tr("Por confirmar"), flown: tr("Volé"), missed: tr("No viajé") };
  const options = (includeAll = false) => (
    <>
      {includeAll ? <option value="">{tr("Todos los estados")}</option> : ""}
      {Object.entries(states).map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </>
  );

  modal(
    tr("Mis vuelos"),
    <div id="flight-history">
      <p>
        {tr(
          "Tramos de tus viajes reales cuya hora de salida ya ha pasado. Solo tú ves las marcas y las estadísticas."
        )}
      </p>
      <form className="form-grid" role="search" aria-label={tr("Filtrar historial")}>
        <label>
          {tr("Año de salida")}
          <input
            name="year"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{4}"
            maxLength={4}
            placeholder={tr("Todos")}
            defaultValue={filters.year}
          />
        </label>
        <label>
          {tr("Estado del vuelo")}
          <select name="state" defaultValue={filters.state}>
            {options(true)}
          </select>
        </label>
        <div className="actions">
          <button>{tr("Aplicar filtros")}</button>
        </div>
      </form>
      <div className="tall" aria-live="polite" data-results="">
        {tr("Cargando vuelos…")}
      </div>
    </div>
  );
  const root = ensure(dialog.querySelector<HTMLElement>("#flight-history"));
  const results = ensure(root.querySelector<HTMLElement>("[data-results]"));
  let records: FlightRecord[] = [],
    requestNumber = 0;
  const showing = () => root.isConnected && dialog.open;
  const report = (error: unknown) => {
    if (showing()) showError(error);
  };

  async function refreshPage() {
    const seq = ++requestNumber;
    const data = await api<{
      stats: Record<string, number>;
      page: number;
      rows: FlightRecord[];
      matched: number;
      pages: number;
    }>("/api/flight-history?" + new URLSearchParams({ ...filters, page: String(filters.page) }));
    if (seq !== requestNumber || !showing()) return;
    const s = data.stats;
    filters.page = data.page;
    records = data.rows;
    const number = (n: number) => n.toLocaleString(TripI18n.locale());
    renderInto(
      results,
      <>
        <h3>
          {filters.year
            ? tr("Estadísticas de {year}", { year: filters.year })
            : tr("Estadísticas de todos los años")}
        </h3>
        <p>
          {trn(s.flown, "1 tramo volado", "{n} tramos volados", { n: number(s.flown) })} ·{" "}
          {trn(s.trips, "1 viaje", "{n} viajes", { n: number(s.trips) })} ·{" "}
          {trn(s.destinations, "1 destino", "{n} destinos", { n: number(s.destinations) })}
        </p>
        {s.flown ? (
          <p>
            {s.mapped
              ? tr("{km} km en línea recta · {mapped} de {flown} tramos con ambas coordenadas.", {
                  km: number(s.km),
                  mapped: s.mapped,
                  flown: s.flown,
                })
              : tr(
                  "Añade las coordenadas de salida y llegada a un tramo volado para calcular su distancia en línea recta."
                )}
          </p>
        ) : (
          ""
        )}
        <h3>{tr("Historial")}</h3>
        {data.matched ? (
          <ul className="directory-results">
            {records.map((r, i) => (
              <li key={r.booking}>
                <strong>
                  {r.origin} → {r.destination}
                </strong>
                <small>{[r.number, r.day, r.departure, r.zone].filter(Boolean).join(" · ")}</small>
                <small>{r.title}</small>
                {r.review ? (
                  <small>{tr("La reserva cambió desde tu última marca. Revisa el horario.")}</small>
                ) : (
                  ""
                )}
                <div className="actions">
                  <label>
                    {tr("Estado en mi historial")}
                    <select data-mark={i} defaultValue={r.state}>
                      {options()}
                    </select>
                  </label>
                  <button type="button" data-booking={i}>
                    {tr("Ver reserva")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {s.total
              ? tr("Ningún vuelo coincide con el estado elegido.")
              : tr("Todavía no hay vuelos con salida pasada para este período.")}
          </p>
        )}
        {data.pages > 1 ? (
          <nav className="actions" aria-label={tr("Páginas del historial")}>
            {data.page > 1 ? (
              <button type="button" data-page="previous">
                {tr("Anterior")}
              </button>
            ) : (
              ""
            )}
            <span>{tr("Página {page} de {pages}", { page: data.page, pages: data.pages })}</span>
            {data.page < data.pages ? (
              <button type="button" data-page="next">
                {tr("Siguiente")}
              </button>
            ) : (
              ""
            )}
          </nav>
        ) : (
          ""
        )}
      </>
    );
  }

  ensure(root.querySelector<Editor>("form")).addEventListener("submit", (event) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget as HTMLFormElement);
    filters = { year: String(fields.get("year")), state: String(fields.get("state")), page: 1 };
    refreshPage().catch(report);
  });
  root.addEventListener("change", async (event) => {
    if (!(event.target instanceof Element)) return;
    const input = event.target.closest<HTMLSelectElement>("[data-mark]");
    if (!input) return;
    const row = records[Number(input.dataset.mark)];
    input.disabled = true;
    try {
      await api(
        "/api/trips/" +
          encodeURIComponent(row.trip) +
          "/bookings/" +
          encodeURIComponent(row.booking) +
          "/flight-outcome",
        { state: input.value, revision: row.revision, version: row.version }
      );
      if (showing()) {
        await refreshPage();
        feedback(tr("Estado del vuelo guardado."));
      }
    } catch (cause) {
      const error = asError(cause);
      input.value = row.state;
      if (error.status === 409 && showing()) await refreshPage().catch(report);
      report(error);
    } finally {
      input.disabled = false;
    }
  });
  root.addEventListener("click", async (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>("[data-page],[data-booking]");
    if (!button) return;
    try {
      if (button.dataset.page) {
        filters.page += button.dataset.page === "previous" ? -1 : 1;
        await refreshPage();
        return;
      }
      const row = records[Number(button.dataset.booking)];
      await loadTrip(row.trip, "Viaje");
      if (!showing() || workspace.trip?.id !== row.trip) return;
      detail(row.booking);
      setDialogBack(tr("Volver a Mis vuelos"), () => openFlightHistory(filters).catch(showError), true);
    } catch (error) {
      report(error);
    }
  });
  await refreshPage();
}
