import { activateAction } from "./actions";
import { languageUrl, tripUrl } from "./navigation";
import { shortDate, zoneCity, roles, tabLabels } from "./format";
import { reviewQueue } from "./review";
import { localStamp } from "./departures";
import { tr, trn, TripI18n } from "./i18n";
import { createRoot, type Root } from "react-dom/client";
import { createPortal, flushSync } from "react-dom";
import { Action, Icon } from "./ui";
import { Cover } from "./Cover";
import { AccountMenu, type AccountState } from "./AccountMenu";
import { Today } from "./Today";
import { Changes } from "./Changes";
import { Journey } from "./Journey";
import type { Tab, Trip, Summary } from "./model";
type Page =
  | { view: "welcome"; invited: boolean }
  | { view: "trips"; items: Summary[] }
  | { view: "airport"; content: React.ReactNode }
  | { view: "trip"; trip: Trip; tab: Tab; role: string };

function Welcome({ invited }: { invited: boolean }) {
  const english = TripI18n.lang === "en";
  const lang = english ? "es" : "en";
  return (
    <section className="welcome">
      <div>
        <h1>{tr("Un viaje, un solo plan.")}</h1>
        <p>
          {tr(
            "Reúne las reservas del grupo y consulta tu próxima salida, el billete y los cambios que te afectan."
          )}
        </p>
        {invited && <p>{tr("Tienes una invitación al viaje. Entra con tu cuenta para canjearla.")}</p>}
        <div className="actions">
          <Action action="new-trip" label={tr("Crear viaje")} className="primary" symbol="plus" />
          <Action action="demo" label={tr("Abrir viaje de ejemplo")} />
        </div>
        <p className="language-switch">
          <a className="language" href={languageUrl(lang)} hrefLang={lang} lang={lang}>
            {english ? "Español" : "English"}
          </a>
        </p>
      </div>
      <div className="sample">
        <Cover seed="preview" eager />
        <p className="kicker">{tr("Así lo ve Alex en el viaje de ejemplo")}</p>
        <div className="ticket">
          <p className="countdown">
            <Icon name="ferry" /> {tr("Llegas en 1 h 45")}
          </p>
          <span className="time">11:50</span>
          <h2>{tr("Muelle de Cebú")}</h2>
          <small>{tr("Ferry desde Tagbilaran")}</small>
        </div>
        <div className="notice alert">
          <strong>{tr("El vuelo a Coron se adelanta a las 13:00")}</strong>
          <p>{tr("Tu margen en Cebú baja de 3 h 05 a 25 min.")}</p>
        </div>
      </div>
    </section>
  );
}

function MyTrips({ items }: { items: Summary[] }) {
  return (
    <section className="panel my-trips">
      <div className="section-head">
        <h1>{tr("Mis viajes")}</h1>
        <div className="actions">
          <Action action="new-trip" label={tr("Crear viaje")} className="primary" symbol="plus" />
          {!!items.length && <Action action="flight-history" label={tr("Mis vuelos")} />}
        </div>
      </div>
      {items.length ? (
        <ul className="my-trip-list">
          {items.map((item) => {
            const metadata = [
              item.date && tr("Inicio del viaje · {date}", { date: shortDate(item.date, true) }),
              item.timezone && zoneCity(item.timezone),
              item.owner ? tr("Organizador") : roles[item.role],
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={item.id}>
                <div className="trip-picture">
                  <Cover seed={item.id} />
                </div>
                <a dir="auto" href={tripUrl(item.id, "Hoy")}>
                  {item.title}
                  <Icon name="chevron" />
                </a>
                {metadata && <p className="metadata">{metadata}</p>}
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          <p className="empty">{tr("Todavía no tienes viajes.")}</p>
          <Action action="demo" label={tr("Abrir viaje de ejemplo")} />
        </>
      )}
    </section>
  );
}

function Tabs({ tab }: { tab: Tab }) {
  const slot = document.getElementById("views");
  const { total, more, proposals } = reviewQueue();
  const waitingText = more
    ? tr("Al menos {n} elementos por revisar", { n: total })
    : total === proposals.length
      ? trn(total, "1 cambio por revisar", "{n} cambios por revisar")
      : trn(total, "1 elemento por revisar", "{n} elementos por revisar");
  const icons = { Hoy: "sun", Viaje: "route", Cambios: "inbox" };
  const tabs = (
    <nav className="tabs" aria-label={tr("Vistas del viaje")}>
      {(["Hoy", "Viaje", "Cambios"] as const).map((name) => {
        const badge = name === "Cambios" && total > 0;
        return (
          <button
            key={name}
            type="button"
            data-action="tab"
            onClick={activateAction}
            data-id={name}
            className={name === tab ? "active" : undefined}
            aria-current={name === tab ? "page" : undefined}
            aria-describedby={badge ? "waiting-summary" : undefined}
          >
            <Icon name={icons[name]} />
            {tabLabels[name]}
            {badge && (
              <span className="count" aria-hidden="true">
                {total}
                {more && "+"}
              </span>
            )}
          </button>
        );
      })}
      {total > 0 && (
        <span id="waiting-summary" hidden>
          {waitingText}
        </span>
      )}
    </nav>
  );
  return slot ? createPortal(tabs, slot) : tabs;
}

function TripHeading({ trip, tab, role }: Extract<Page, { view: "trip" }>) {
  const planning = tab === "Viaje";
  const add = role !== "viewer" && (tab !== "Hoy" || !!trip.bookings.length || !!trip.planned?.length);
  const variant = planning ? "trip-cover" : "trip-compact";
  return (
    <div className={"intro " + variant + (trip.title.length > 36 ? " long-title" : "")}>
      {planning && <Cover seed={trip.id} eager />}
      <div className="identity">
        <h1 dir="auto">{trip.title}</h1>
        <div className="meta">
          {trip.demo && <span className="pill gray">{tr("Viaje de ejemplo")}</span>}
          <span>
            {tab === "Hoy"
              ? shortDate(localStamp().slice(0, 10), true)
              : tr("Inicio del viaje · {date}", { date: shortDate(trip.date, true) })}
          </span>
          <span title={trip.timezone}>
            <Icon name="clock" /> {zoneCity(trip.timezone)}
          </span>
        </div>
      </div>
      {(add || trip.owner) && (
        <div className="actions">
          {add && (
            <Action
              action="add"
              label={tr("Añadir reserva")}
              name={tr("Añadir reserva")}
              symbol="plus"
              className="primary"
            />
          )}
          {trip.owner && (
            <>
              <Action action="share" label={tr("Compartir")} name={tr("Compartir")} symbol="share" />
              <Action action="trip-settings" label={tr("Ajustes")} name={tr("Ajustes")} symbol="settings" />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function App({ page, revision }: { page: Page; revision: number }) {
  switch (page.view) {
    case "welcome":
      return <Welcome invited={page.invited} />;
    case "trips":
      return <MyTrips items={page.items} />;
    case "airport":
      return page.content;
    case "trip":
      return (
        <>
          <Tabs tab={page.tab} />
          <TripHeading {...page} />
          {page.tab === "Hoy" ? (
            <Today key={revision} />
          ) : page.tab === "Viaje" ? (
            <Journey key={revision} />
          ) : (
            <Changes key={revision} />
          )}
        </>
      );
  }
}

// Los controladores del mapa, el historial y la restauración del foco necesitan
// el DOM actualizado al volver. Solo la vista con controles externos se remonta.
let root: Root | undefined;

let revision = 0;

export function render(container: HTMLElement, page: Page, account: AccountState) {
  root ??= createRoot(container);
  const tools = document.getElementById("tools");
  flushSync(() =>
    root!.render(
      <>
        {tools && createPortal(<AccountMenu {...account} />, tools)}
        <App page={page} revision={++revision} />
      </>
    )
  );
}

export function unmount() {
  root?.unmount();
  root = undefined;
}
