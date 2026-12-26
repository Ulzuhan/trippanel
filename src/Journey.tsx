import { planFilter, plannedList, planRows, unresolved } from "./itinerary";
import { workspace, currentTrip, me, narrowMap } from "./workspace";
import { supportsPush } from "./push";
import { localStamp, peopleCard } from "./departures";
import { shortDate, longDate } from "./format";
import { render, renderKeepingFocus } from "./navigation";
import { canOrderStops, resetMap, centerMapStop } from "./map";
import { checklistPanel } from "./checklist";
import { ideaList, mapClick } from "./ideas";
import { pointAt } from "./atlas";
import { agenda } from "./agenda";
import { tr, trn, locale } from "./i18n";
import { useEffect, useRef, useLayoutEffect } from "react";
import { Action, Icon } from "./ui";
import type { Mode } from "./model";

type AgendaSelection = ReturnType<typeof planFilter>;

interface MapStop {
  suggested?: string;
  key: string;
  name: string;
  number: number | null;
  day: string;
  hour: string;
  type: string;
  editKey?: string;
  editable?: boolean;
}

// Las vistas cambian la colección de paradas. Las herramientas abren una acción
// sobre el mismo viaje y conservan tanto el ámbito como la fecha seleccionados.
function JourneyNavigation() {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function dismiss(e: Event) {
      if (menu.current?.open && e.target instanceof Node && !menu.current.contains(e.target)) menu.current.open = false;
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, []);
  const mode = (id: Mode, label: string, symbol: string) => (
    <Action
      action="plan-mode"
      label={label}
      id={id}
      symbol={symbol}
      className={workspace.planMode === id ? "active" : ""}
      pressed={workspace.planMode === id}
    />
  );
  const directory = (
    <Action action="directory" label={tr("Reservas")} name={tr("Reservas y billetes")} symbol="ticket" />
  );
  const offline = (
    <Action action="offline" label={tr("Guardar copia")} name={tr("Guardar copia")} symbol="download" />
  );
  return (
    <nav className="journey-nav" aria-label={tr("Contenido de la agenda")}>
      <div className="journey-modes">
        {mode("bookings", tr("Confirmado"), "route")}
        {mode("ideas", tr("Ideas"), "ideas")}
        {!narrowMap.matches && directory}
        {currentTrip().checklist && mode("checklist", tr("Preparativos"), "checklist")}
        {currentTrip().planned?.length
          ? mode("planned", tr("Por confirmar ({n})", { n: currentTrip().planned.length }), "clock")
          : null}
      </div>
      <div className="journey-extras">
        {narrowMap.matches && directory}
        {offline}
        <details
          className="journey-more"
          ref={menu}
          onKeyDown={(e) => {
            if (e.key === "Escape" && e.currentTarget.open) {
              e.preventDefault();
              e.currentTarget.open = false;
              e.currentTarget.querySelector("summary")?.focus();
            }
          }}
          onClickCapture={(e) => {
            if (e.target instanceof Element && e.target.closest("button")) {
              e.currentTarget.querySelector("summary")?.focus();
              e.currentTarget.open = false;
            }
          }}
        >
          <summary aria-label={tr("Más")}>
            <Icon name="more" />
            <span>{tr("Más")}</span>
          </summary>
          <div className="journey-tools">
            {currentTrip().costs ? (
              <Action
                action="costs"
                label={tr("Costes")}
                name={tr("Costes del viaje")}
                symbol="costs"
                id={me().role === "viewer" || currentTrip().tabUpOrigin ? "shared" : "personal"}
              />
            ) : null}
            <Action action="notes-page" label={tr("Notas")} name={tr("Notas del viaje")} symbol="notes" />
            <Action action="jump-group" label={tr("Grupo")} name={tr("Grupo de viaje")} symbol="users" />
          </div>
        </details>
      </div>
    </nav>
  );
}

function TravelPreferences() {
  const { channels } = currentTrip();
  return (
    <details className="panel travel-preferences">
      <summary id="trip-preferences">{tr("Preferencias e integraciones")}</summary>
      <div className="tools-list">
        <Action action="emails" label={tr("Mis avisos por correo")} />
        {channels?.email === false && <p className="metadata">{tr("El correo de salida no está configurado.")}</p>}
        <Action action="device-push" label={tr("Avisos en este dispositivo")} />
        {channels?.push === false ? (
          <p className="metadata">{tr("Web Push está desactivado en esta instalación.")}</p>
        ) : (
          !supportsPush() && (
            <p className="metadata">
              {tr("Este navegador requiere añadir TripPanel a la pantalla de inicio o usar un navegador con Web Push.")}
            </p>
          )
        )}
        <Action action="assistant" label={tr("Conectar un asistente")} />
      </div>
    </details>
  );
}

// La agenda y el mapa comparten el calendario. Los intervalos de coche y
// crucero pueden durar meses y usan el selector de fechas del dispositivo.
function chooseDay(day: string, control: HTMLElement) {
  workspace.planDay = day;
  resetMap();
  renderKeepingFocus(control);
}
function DayControls({ days, intervalCalendar }: Pick<AgendaSelection, "days" | "intervalCalendar">) {
  const target = workspace.planDay || localStamp().slice(0, 10);
  const current = days.findIndex((d) => d >= target);
  const start = Math.max(0, Math.min(days.length - 14, current < 0 ? days.length - 14 : current - 6));
  const scroll = useRef<HTMLDivElement>(null);
  const dates = new Intl.DateTimeFormat(locale(), { weekday: "short", timeZone: "UTC" });
  useLayoutEffect(() => {
    const node = scroll.current;
    const active = node?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (node && active && node.scrollWidth > node.clientWidth) {
      node.scrollLeft = active.offsetLeft - (node.clientWidth - active.offsetWidth) / 2;
    }
  }, [target]);
  return (
    <div className="day-controls">
      <label>
        <span>{tr("Día del viaje")}</span>
        {!intervalCalendar && <Icon name="calendar" />}
        {intervalCalendar ? (
          <input
            key={workspace.planDay}
            id="plan-day"
            onChange={(event) => chooseDay(event.currentTarget.value, event.currentTarget)}
            type="date"
            min={days[0]}
            max={days.at(-1)}
            defaultValue={workspace.planDay}
          />
        ) : (
          <select
            key={workspace.planDay}
            id="plan-day"
            onChange={(event) => chooseDay(event.currentTarget.value, event.currentTarget)}
            defaultValue={workspace.planDay}
          >
            <option value="">{tr("Todos los días")}</option>
            {days.map((day) => (
              <option key={day} value={day}>
                {narrowMap.matches ? shortDate(day, true) : longDate(day)}
              </option>
            ))}
          </select>
        )}
      </label>
      <div className="tp-dates" ref={scroll}>
        <button
          type="button"
          id="jump-all"
          aria-label={tr("Todos los días")}
          aria-pressed={!workspace.planDay}
          onClick={(e) => chooseDay("", e.currentTarget)}
        >
          <Icon name="list" />
          {tr("Todos")}
        </button>
        {days.length > 0 &&
          days.slice(start, start + 14).map((day) => (
            <button
              type="button"
              key={day}
              id={"jump-" + day}
              data-plan-date={day}
              onClick={(event) => chooseDay(day, event.currentTarget)}
              aria-label={shortDate(day, true)}
              aria-pressed={day === workspace.planDay}
            >
              <span>{dates.format(new Date(day + "T12:00Z")).replace(".", "")}</span>{" "}
              <b>{Number(day.slice(-2))}</b>
            </button>
          ))}
      </div>
    </div>
  );
}

function MapPreview() {
  function step(n: number) {
    const visible = workspace.visibleStops.filter((s) => s.number != null);
    const i = visible.findIndex((s) => s.key === workspace.selectedStop);
    if (visible.length) void centerMapStop(visible[(i + n + visible.length) % visible.length].key, false);
  }
  function returnToAgenda() {
    if (narrowMap.matches && workspace.mapOpen) {
      workspace.mapOpen = false;
      render();
    }
    const active = workspace.visibleStops.find((s) => s.key === workspace.selectedStop);
    const row =
      document.querySelector<HTMLElement>("[data-agenda-key].on-map") ||
      [...document.querySelectorAll<HTMLElement>("[data-agenda-key]")].find(
        (el) => el.dataset.agendaKey === (active?.booking || active?.key),
      );
    const action =
      row?.querySelector<HTMLButtonElement>('[data-action="detail"]') ||
      row?.querySelector<HTMLButtonElement>(".map-shortcut");
    action?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
  }
  return (
    <div className="map-preview">
      <div role="status" />
      {workspace.visibleStops.filter((s) => s.number != null).length > 1 && (
        <div className="tp-map-steps">
          <button type="button" aria-label={tr("Parada anterior")} onClick={() => step(-1)}>
            <Icon name="chevron" />
          </button>
          <span className="tp-step-index" aria-hidden="true" />
          <button type="button" aria-label={tr("Parada siguiente")} onClick={() => step(1)}>
            <Icon name="chevron" />
          </button>
        </div>
      )}
      <button type="button" id="back-to-stop" onClick={returnToAgenda}>
        {tr("Ir a la agenda")}
      </button>
    </div>
  );
}

function OfflineMap() {
  return (
    <>
      <div className={"atlas-frame" + (me().role !== "viewer" ? " selectable" : "")}>
        <canvas
          className="trip-map"
          id="trip-map"
          onClick={(event) => {
            const point = pointAt(event.currentTarget, event.clientX, event.clientY);
            if (point) mapClick(point);
          }}
          role="img"
          aria-label={tr("Paradas numeradas en el mapa. Consulta la lista inferior.")}
        />
        <div className="atlas-pins" />
      </div>
      <small id="map-status">{tr("Cartografía de Natural Earth · líneas entre paradas")}</small>
      <MapPreview />
      <div className="actions map-tools">
        <Action action="zoom-map" id="in" symbol="plus" label={tr("Acercar")} name={tr("Acercar")} />
        <Action action="zoom-map" id="out" symbol="minus" label={tr("Alejar")} name={tr("Alejar")} />
        <Action action="fit-map" label={tr("Ver todos los puntos")} />
      </div>
      {currentTrip().streetMap && !navigator.onLine && (
        <small role="status">{tr("Sin conexión. Se muestra el mapa de referencia.")}</small>
      )}
      {currentTrip().streetMap && navigator.onLine && (
        <div className="streets-choice">
          <Action action="street-toggle" label={tr("Mostrar calles")} />
          <small>
            {tr("Al abrirlo, {host} recibe tu IP y la zona visible del mapa.", {
              host: currentTrip().streetMap.host,
            })}
          </small>
        </div>
      )}
    </>
  );
}

function StreetMap() {
  return (
    <>
      <div id="street-holder" />
      <small id="street-status" role="status" />
      <MapPreview />
      <div className="actions map-tools">
        <Action action="fit-map" label={tr("Ver todos los puntos")} />
        <Action action="street-toggle" label={tr("Volver al mapa sin conexión")} />
      </div>
    </>
  );
}

function StopList({ stops }: { stops: MapStop[] }) {
  const writable = me().role !== "viewer";
  return (
    <ol className="map-stops">
      {stops.map((s) => {
        const located = s.number !== null;
        const facts = [
          s.type,
          s.hour,
          s.suggested && tr("Referencia aproximada"),
          !located && tr("Sin ubicar"),
          !workspace.planDay && shortDate(s.day),
        ];
        return (
          <li key={s.key} data-stop-key={s.key}>
            <div>
              <strong>
                {located && s.number + ". "}
                {s.name}
              </strong>
              <small>{facts.filter(Boolean).join(" · ")}</small>
            </div>
            <div className="map-links">
              {located && <Action action="focus-stop" label={tr("Centrar")} className="text-btn" id={s.key} />}
              {s.editable && writable && (
                <Action
                  action="edit-place"
                  label={located ? tr("Editar punto") : tr("Ubicar")}
                  className="text-btn"
                  id={s.editKey || s.key}
                />
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function MapPanel() {
  if (narrowMap.matches && !workspace.mapOpen) return null;
  const located = workspace.visibleStops.filter((s) => s.number !== null);
  const points = new Set(located.map((stop) => stop.number)).size;
  const pending = workspace.visibleStops.filter((s) => s.number === null);
  const canLocate = me().role !== "viewer" && pending.some((s) => s.editable);
  return (
    <section className="panel map-panel">
      <h2 tabIndex={-1}>{tr("Mapa del viaje")}</h2>
      {!!located.length &&
        me().role !== "viewer" &&
        (workspace.planMode === "ideas" || workspace.visibleStops.some((s) => s.editable)) && (
          <p className="map-instruction">
            {workspace.planMode === "ideas"
              ? tr("Toca el mapa para añadir una idea.")
              : tr("Toca el mapa para colocar una parada.")}
          </p>
        )}
      {!located.length ? (
        <div className="empty no-points">
          {canLocate && <p>{tr("Elige una parada para buscarla o marcarla en el mapa.")}</p>}
          {!canLocate && <p>{tr("Aún no hay puntos en el mapa.")}</p>}
          {canLocate && (
            <Action
              action="edit-place"
              id={pending.find((s) => s.editable)!.key}
              symbol="pin"
              label={tr("Ubicar primera parada")}
            />
          )}
          {workspace.planMode === "ideas" && me().role !== "viewer" && !pending.length && (
            <Action action="idea-map" symbol="pin" label={tr("Crear idea en el mapa")} />
          )}
        </div>
      ) : navigator.onLine && workspace.streetMode && currentTrip().streetMap ? (
        <StreetMap />
      ) : (
        <OfflineMap />
      )}
      {located.length > 0 && (
        <details className="map-index" open={workspace.streetMode}>
          <summary id="map-index-label">
            {points === located.length
              ? tr("Paradas del mapa ({n})", { n: located.length })
              : trn(points, "{stops} paradas en 1 punto", "{stops} paradas en {n} puntos", {
                  stops: located.length,
                })}
          </summary>
          <StopList stops={located} />
        </details>
      )}
      {pending.length > 0 && (
        <details className="map-unlocated" data-trip={currentTrip().id} open={workspace.mapLocationsOpen}>
          <summary id="add-map-locations">{canLocate ? tr("Añadir ubicaciones") : tr("Paradas sin ubicación")}</summary>
          <StopList stops={pending} />
        </details>
      )}
      {canOrderStops() ? (
        <Action action="day-route" className="text-btn" label={tr("Ordenar paradas")} />
      ) : (
        canLocate && <p className="metadata">{tr("Para ordenar las paradas, ubica dos del mismo día.")}</p>
      )}
    </section>
  );
}

function AgendaContent({ selection }: { selection: AgendaSelection }) {
  if (workspace.planMode === "planned") return plannedList();
  if (workspace.planMode === "checklist") return checklistPanel(selection.preparations);
  if (workspace.planMode === "ideas")
    return (
      <>
        {ideaList(selection.ideas)}
        {workspace.mine && !selection.ideas.length && (
          <Action action="filter" label={tr("Ver todas las ideas visibles")} className="text-btn" id="all" />
        )}
      </>
    );
  return agenda(selection.bookings, workspace.planDay, planRows);
}

export function Journey() {
  const selection = planFilter();
  const lists = workspace.planMode === "checklist",
    proposed = workspace.planMode === "planned",
    ideas = workspace.planMode === "ideas";
  const personalLabel = lists ? tr("Mis tareas y equipaje") : ideas ? tr("Mis ideas") : tr("Mi agenda");
  const groupLabel = lists
    ? tr("Preparativos del grupo")
    : ideas
      ? tr("Todas las ideas visibles")
      : tr("Grupo");
  const title = proposed
    ? tr("Itinerario por confirmar")
    : lists
      ? tr("Preparativos del viaje")
      : ideas
        ? tr("Ideas del viaje")
        : tr("Agenda de reservas");
  const showMap = !lists && !proposed;
  return (
    <div className={"journey tp-journey" + (workspace.mapOpen && showMap ? " tp-map-open" : "")}>
      <JourneyNavigation />
      <div className="agenda-toolbar">
        {!proposed && (
          <div className="toggle" role="group" aria-label={tr("A quién mostrar")}>
            <Action
              action="filter"
              label={personalLabel}
              id="mine"
              className={workspace.mine ? "active" : ""}
              pressed={workspace.mine}
            />
            <Action
              action="filter"
              label={groupLabel}
              name={lists || ideas ? groupLabel : tr("Todo el grupo")}
              id="all"
              className={workspace.mine ? "" : "active"}
              pressed={!workspace.mine}
            />
          </div>
        )}
        <div className="when">
          <DayControls days={selection.days} intervalCalendar={selection.intervalCalendar} />
          {narrowMap.matches && showMap && (
            <Action
              action="toggle-map"
              symbol={workspace.mapOpen ? "list" : "map"}
              pressed={workspace.mapOpen}
              label={workspace.mapOpen ? tr("Lista") : tr("Mapa")}
              name={workspace.mapOpen ? tr("Volver a la lista") : tr("Mostrar mapa")}
            />
          )}
        </div>
      </div>
      <div className="journey-columns">
        <section className="panel itinerary">
          <div className="section-head">
            {workspace.planMode === "bookings" ? (
              <h2 className="tp-vh" aria-label={title} />
            ) : (
              <h2>{title}</h2>
            )}
            {workspace.planDay && !proposed && (
              <Action
                action="notes-day"
                label={tr("Notas de este día")}
                name={tr("Notas de este día")}
                symbol="notes"
                className="text-btn tp-notes-day"
                id={workspace.planDay}
              />
            )}
          </div>
          <AgendaContent selection={selection} />
        </section>
        {showMap && <MapPanel />}
        <aside className="stack journey-context">
          {workspace.planMode === "bookings" && unresolved()}
          {peopleCard()}
          {!currentTrip().owner && <Action action="duplicate-trip" label={tr("Duplicar viaje")} />}
          <TravelPreferences />
        </aside>
      </div>
    </div>
  );
}
