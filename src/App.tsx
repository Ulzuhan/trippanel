import { DeviceLink } from "./device/editor";
import { activateAction } from "./actions";
import { tripUrl } from "./navigation";
import { shortDate, zoneCity, roles, tabLabels } from "./format";
import { reviewQueue } from "./review";
import { localStamp } from "./departures";
import { tr, trn } from "./i18n";
import { createRoot, type Root } from "react-dom/client";
import { createPortal, flushSync } from "react-dom";
import { Action, Icon } from "./ui";
import { Cover } from "./Cover";
import { TripHeader } from "./TripHeader";
import type { AccountState } from "./AccountMenu";
import { Today } from "./Today";
import { Tickets } from "./Tickets";
import { dayBounds, dayDistance, dayLabel } from "./timing";
import { me } from "./workspace";
import { Changes } from "./Changes";
import { Journey } from "./Journey";
import type { Tab, Trip, Summary } from "./model";
type Page =
  | { view: "welcome"; invited: boolean }
  | { view: "trips"; items: Summary[] }
  | { view: "airport"; content: React.ReactNode }
  | { view: "trip"; trip: Trip; tab: Tab; role: string };

function Welcome({ invited }: { invited: boolean }) {
  const [first, last] = tr("Un viaje, un solo plan.").split(", ");
  const features = [
    ["route", tr("Itinerario compartido"), tr("Un plan para todo el grupo, día a día.")],
    ["ticket", tr("Billetes sin conexión"), tr("Guarda una copia antes de salir.")],
    ["clock", tr("Cambios de horario"), tr("Revisa cómo afectan a tus conexiones.")],
  ];
  return (
    <section className="welcome">
      <div className="destination">
        <p className="travel-label"><Icon name="flight" /> {tr("Planificador de viajes")}</p>
        <h1>{first}{last && <>, <span>{last}</span></>}</h1>
        <p className="lead">
          {tr(
            "Reúne las reservas del grupo y consulta tu próxima salida, el billete y los cambios que te afectan."
          )}
        </p>
        {invited && <p className="lead">{tr("Tienes una invitación al viaje. Entra con tu cuenta para canjearla.")}</p>}
        <div className="actions">
          <Action action="new-trip" label={tr("Crear viaje")} className="primary" symbol="plus" />
          <Action action="demo" label={tr("Abrir viaje de ejemplo")} symbol="route" />
        </div>
        <span className="location"><Icon name="pin" /> {tr("Coron, Filipinas")}</span>
      </div>
      <ul className="features">
        {features.map(([symbol, title, description]) => (
          <li key={symbol}>
            <Icon name={symbol} />
            <div><h2>{title}</h2><p>{description}</p></div>
          </li>
        ))}
      </ul>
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
      <DeviceLink />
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
  const { total, more, proposals } = reviewQueue();
  const waitingText = more
    ? tr("Al menos {n} elementos por revisar", { n: total })
    : total === proposals.length
      ? trn(total, "1 cambio por revisar", "{n} cambios por revisar")
      : trn(total, "1 elemento por revisar", "{n} elementos por revisar");
  const icons = { Hoy: "sun", Viaje: "route", Cambios: "inbox", Billetes: "ticket" };
  const tabs = (
    <nav className="tabs" aria-label={tr("Vistas del viaje")}>
      {(["Hoy", "Viaje", "Cambios", "Billetes"] as const).map((name) => {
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
  return tabs;
}

function TripHeading({ trip, tab, role }: Extract<Page, { view: "trip" }>) {
  const stamp = localStamp(),
    day = stamp.slice(0, 10);
  const { first, last } = dayBounds(trip);
  const add = role !== "viewer" && (tab !== "Hoy" || !!trip.bookings.length || !!trip.planned?.length);
  const title =
    tab === "Hoy"
      ? trip.demo
        ? tr("Hoy en {trip}", { trip: trip.title })
        : trip.title
      : tab === "Viaje"
        ? trip.title
        : tab === "Billetes"
          ? tr("Mis billetes")
          : tr("Cambios");
  const position =
    day >= first && day <= last && last > first
      ? tr("Día {n} de {total}", { n: dayDistance(first, day) + 1, total: dayDistance(first, last) + 1 })
      : "";
  const review = reviewQueue();
  return (
    <div className="tp-heading intro">
      <div className="identity">
        <h1 dir="auto">{title}</h1>
        <div className="meta">
          {tab === "Hoy" || tab === "Viaje" ? <Icon name="calendar" /> : null}
          {tab === "Hoy" ? (
            <>
              {dayLabel(day)}
              {position && " · " + position}
            </>
          ) : tab === "Viaje" ? (
            [
              shortDate(first, first.slice(0, 4) !== last.slice(0, 4) || first === last),
              last !== first && shortDate(last, true),
            ]
              .filter(Boolean)
              .join(" – ")
          ) : tab === "Billetes" ? (
            me().name + " · " + trip.title
          ) : (
            trip.title
          )}
          {trip.demo && (
            <span className="tp-demo" title={tr("Viaje de ejemplo")}>
              {tr("Ejemplo")}
            </span>
          )}
        </div>
      </div>
      {tab === "Hoy" ? (
        <div className="tp-clock" title={trip.timezone}>
          <Icon name="clock" />
          <div>
            <strong data-trip-clock="">{stamp.slice(11)}</strong>
            <small>{zoneCity(trip.timezone)}</small>
          </div>
        </div>
      ) : tab === "Cambios" && review.total > 0 ? (
        <span className="tp-wait">
          <Icon name="clock" />
          {review.total}
          {review.more && "+"} · {tr("Por revisar")}
        </span>
      ) : (
        tab === "Viaje" && (
          <span className="tp-zone" title={trip.timezone}>
            <Icon name="clock" />
            {zoneCity(trip.timezone)}
          </span>
        )
      )}
      {(add || trip.owner) && (
        <div className="actions tp-manage">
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
          {!document.getElementById("suite") && <Tabs tab={page.tab} />}
          <TripHeading {...page} />
          {page.tab === "Hoy" ? (
            <Today key={revision} />
          ) : page.tab === "Viaje" ? (
            <Journey key={revision} />
          ) : page.tab === "Billetes" ? (
            <Tickets key={page.trip.id} />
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
  const suite = document.getElementById("suite");
  flushSync(() =>
    root!.render(
      <>
        {suite &&
          createPortal(
            <TripHeader account={account} tabs={page.view === "trip" && <Tabs tab={page.tab} />} />,
            suite,
          )}
        <App page={page} revision={++revision} />
      </>
    )
  );
}

export function unmount() {
  root?.unmount();
  root = undefined;
}
