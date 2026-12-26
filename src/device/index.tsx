import { useState, useEffect, useRef, useMemo, useCallback, type SubmitEvent } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Icon } from "../Icon";
import { tr, trn, lang } from "../i18n";
import { deviceChannel, erase, readLocker, supported, unlock, unavailable, type Locker } from "./vault";
import {
  verify,
  openPack,
  inspect,
  reconcile,
  ResponseError,
  stamp,
  age,
  type Saved,
  type Ticket,
  type Draft,
} from "./pack";
import { Drafts, Editor } from "./Review";
import { Agenda, Tickets, everyStop, DayStrip, RouteMap } from "./Agenda";
import { TicketViewer } from "./TicketViewer";
import type { Booking } from "../model";

const root = document.documentElement;
const home = (dark: boolean) => "/?lang=" + lang + "&kc_theme=" + (dark ? "dark" : "light");
document.title = tr("Viajes sin conexión") + " · TripPanel";
const localLabel = tr("En este dispositivo");
const launch = /^#(agenda|tickets)\/([a-f0-9]{64})$/.exec(location.hash);
const requestedTrip = new URLSearchParams(location.search).get("viaje");
function Header({
  dark,
  theme,
  lock,
  online,
}: {
  dark: boolean;
  theme: () => void;
  lock?: () => void;
  online: boolean;
}) {
  return (
    <header className="dv-head">
      <div>
        <div className="dv-brand">
          <span aria-hidden="true">tp</span>TripPanel
        </div>
        <span className={"dv-connection" + (online ? " available" : "")} role="status">
          <span />
          {online ? tr("Con conexión") : tr("Sin conexión")}
        </span>
        <div className="dv-actions">
          <select
            aria-label={tr("Idioma")}
            value={lang}
            onChange={(e) => {
              const next = e.currentTarget.value;
              try {
                localStorage.setItem("trippanel.device.lang", next);
              } catch {
                /* optional */
              }
              location.replace(
                "/device.html?lang=" + next + "&kc_theme=" + (dark ? "dark" : "light") + (launch?.[0] || ""),
              );
            }}
          >
            {["es", "en", "fr", "de"].map((code) => (
              <option value={code} key={code} lang={code}>
                {code.toUpperCase()}
              </option>
            ))}
          </select>
          <button className="round" aria-label={dark ? tr("Tema claro") : tr("Tema oscuro")} onClick={theme}>
            <Icon name={dark ? "sun" : "moon"} />
          </button>
          {lock && (
            <button className="dv-lock" onClick={lock} aria-label={tr("Bloquear")}>
              <Icon name="lock" />
              <span>{tr("Bloquear")}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
type Section = "agenda" | "map" | "tickets" | "drafts";
type State = "checking" | "current" | "stale" | "unknown";
function Journey({
  saved,
  dark,
  set,
  online,
  mode,
  recheck,
  choose,
  others,
}: {
  saved: Saved;
  dark: boolean;
  set: (next: Saved) => void;
  online: boolean;
  mode: State;
  recheck: () => void;
  choose: (owner: string) => void;
  others: Saved[];
}) {
  const { pack, record } = saved;
  const [tab, show] = useState<Section>(
    (launch?.[1] === "tickets" && launch[2] === record.owner) || location.hash === "#tickets"
      ? "tickets"
      : "agenda",
  );
  const [day, select] = useState(""),
    [point, focus] = useState("");
  const [editor, edit] = useState<{ booking?: Booking; draft?: Draft }>();
  const [ticket, open] = useState<Ticket>();
  const [notice, notify] = useState("");
  const [now, tick] = useState(Date.now());
  const [wide, layout] = useState(() => matchMedia("(min-width:861px)").matches);
  useEffect(() => {
    const mq = matchMedia("(min-width:861px)");
    const update = () => layout(mq.matches);
    mq.addEventListener("change", update);
    update();
    return () => mq.removeEventListener("change", update);
  }, []);
  const stops = useMemo(() => everyStop(pack), [pack.bookings, pack.places]);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const change = (section: Section, key = "") => {
    show(section);
    focus(key);
    notify("");
    const top = nav.current?.getBoundingClientRect().top;
    if (top && top < 0) nav.current?.scrollIntoView({ block: "start" });
  };
  const tripLink = home(dark) + "&viaje=" + encodeURIComponent(pack.trip);
  const removed = record.needsReview != null;
  const stale = mode === "stale" || pack.outdated;
  const revalidate = removed || pack.withdrawn;
  const count = removed ? 0 : pack.tickets.length;
  const tabs: [Section, string, string, number?][] = [
    ["agenda", "calendar", tr("Agenda")],
    ["map", "map", tr("Mapa")],
    ["tickets", "ticket", tr("Billetes"), count],
    ["drafts", "edit", tr("Borradores"), pack.drafts.length],
  ];
  const map = (key: string) => change("map", key);
  return (
    <main className="dv-trip">
      <div className="dv-title">
        <div>
          {!online && (
            <div className="dv-mobile-offline">
              <Icon name="offline" />
              {tr("Sin conexión")}
            </div>
          )}
          {others.length > 1 ? (
            <select
              value={record.owner}
              onChange={(e) => choose(e.currentTarget.value)}
              aria-label={tr("Viajes sin conexión")}
            >
              {others.map((other) => (
                <option value={other.record.owner} key={other.record.owner}>
                  {other.pack.title}
                </option>
              ))}
            </select>
          ) : (
            <span className="dv-eyebrow">
              <Icon name="device" />
              {localLabel}
            </span>
          )}
          <h1 dir="auto">{pack.title}</h1>
          <p className="dv-meta">
            <time dateTime={new Date(record.saved).toISOString()}>
              {tr("Guardado {when}", { when: age(record.saved, now) })} · {stamp(record.saved)}
            </time>
            <span>{pack.timezone}</span>
          </p>
        </div>
        {online && (
          <a className="dv-button" href={tripLink}>
            {tr("Abrir viaje")}
            <Icon name="arrow" />
          </a>
        )}
      </div>
      <div className="dv-status">
        <div className={stale || revalidate ? "caution" : "dv-note"} role="status">
          <Icon
            name={
              stale || revalidate
                ? "alert"
                : mode === "current"
                  ? "check"
                  : mode === "checking"
                    ? "sync"
                    : "offline"
            }
          />
          {revalidate
            ? tr("Los permisos de los billetes han cambiado. Actualiza la copia.")
            : stale
              ? tr("El viaje ha cambiado. Comprueba el horario y guarda una copia nueva.")
              : mode === "current"
                ? tr("La copia está al día.")
                : mode === "checking"
                  ? tr("Comprobando la copia…")
                  : tr("Estás viendo la última copia guardada.")}
          {online && (stale || revalidate) && (
            <a href={tripLink + "&vista=billetes#update-copy"}>{tr("Actualizar copia")}</a>
          )}
        </div>
        {mode === "unknown" && navigator.onLine && (
          <button className="quiet" onClick={recheck}>
            <Icon name="sync" />
            {tr("Reintentar")}
          </button>
        )}
      </div>
      <nav className="dv-tabs" ref={nav} aria-label={tr("Viajes sin conexión")}>
        {tabs.map(([id, symbol, label, count]) => (
          <button
            key={id}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => change(id)}
            data-view={id}
          >
            <span>
              <Icon name={symbol} />
              {!!count && <b>{count}</b>}
            </span>
            {label}
          </button>
        ))}
      </nav>
      {notice && (
        <p role="status" className="dv-success">
          {notice}
        </p>
      )}
      {(tab === "agenda" || tab === "map") && (
        <DayStrip
          stops={stops}
          day={day}
          select={(d) => {
            select(d);
            focus("");
          }}
        />
      )}
      {tab === "map" ? (
        <RouteMap key={day} dark={dark} stops={stops} initial={point} day={day} />
      ) : (
        <div className="dv-layout">
          {tab === "agenda" ? (
            <Agenda
              day={day}
              pack={pack}
              stops={stops}
              filesRemoved={removed}
              open={open}
              map={map}
              edit={(booking) =>
                edit({ booking, draft: pack.drafts.find((d) => d.patch.booking === booking.id) })
              }
            />
          ) : tab === "tickets" ? (
            <Tickets pack={pack} open={open} filesRemoved={removed} />
          ) : (
            <Drafts
              saved={saved}
              online={online}
              edit={(draft) => edit({ draft })}
              onSave={(next, msg) => {
                set(next);
                notify(msg);
              }}
            />
          )}
          {wide && (
            <aside>
              <RouteMap key={day} dark={dark} stops={stops} day={tab === "agenda" ? day : ""} expand={map} />
              {tab !== "drafts" && !!pack.drafts.length && (
                <button className="dv-shortcut" onClick={() => change("drafts")}>
                  <Icon name="edit" />
                  {trn(pack.drafts.length, "{n} cambio sin enviar", "{n} cambios sin enviar")}
                  <Icon name="arrow" />
                </button>
              )}
            </aside>
          )}
        </div>
      )}
      {editor && (
        <Editor
          {...editor}
          saved={saved}
          close={() => edit(undefined)}
          onSave={(next) => {
            set(next);
            edit(undefined);
            change("drafts");
            notify(tr("Borrador guardado en este dispositivo."));
          }}
        />
      )}
      {ticket && !removed && pack.tickets.includes(ticket) && (
        <TicketViewer saved={saved} ticket={ticket} close={() => open(undefined)} />
      )}
      <footer>
        <Icon name="info" />
        {tr("Los archivos descargados no se pueden revocar a distancia.")}
      </footer>
    </main>
  );
}

function Gate({
  locker,
  busy,
  enter,
  reset,
  error,
  dark,
  online,
}: {
  locker?: Locker;
  busy: boolean;
  enter: (key: string) => void;
  reset: () => void;
  error: string;
  dark: boolean;
  online: boolean;
}) {
  const [confirm, ask] = useState(false);
  const phrase = useRef<HTMLInputElement>(null);
  const profile = locker?.profile;
  const active = profile && !profile.blocked && !confirm;
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!busy && phrase.current) {
      enter(phrase.current.value);
      phrase.current.value = "";
    }
  };
  return (
    <main className="dv-gate">
      <section className="dv-pass panel">
        <div className="dv-pass-art" aria-hidden="true">
          <div className="dv-dash" />
          <span>
            <Icon name="flight" />
          </span>
          <div className="dv-dash" />
        </div>
        <div className="dv-gate-body">
          <span className="dv-eyebrow">
            <Icon name="device" />
            {localLabel}
          </span>
          <h1>{confirm ? tr("¿Eliminar todas las copias?") : tr("Viajes sin conexión")}</h1>
          {error && <p role="alert">{error}</p>}
          {confirm ? (
            <>
              <p>
                {tr(
                  "Se borrarán los billetes y borradores de este navegador. Los viajes seguirán en TripPanel.",
                )}
              </p>
              <div className="dv-actions">
                <button onClick={() => ask(false)}>{tr("Cancelar")}</button>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => {
                    ask(false);
                    reset();
                  }}
                >
                  {tr("Eliminar copias")}
                </button>
              </div>
            </>
          ) : (
            <>
              {active ? (
                <form className="dv-form" method="dialog" onSubmit={submit} autoComplete="off">
                  <p>{tr("Consulta tu agenda, mapa y billetes incluso en modo avión.")}</p>
                  <label>
                    {tr("Frase de desbloqueo")}
                    <input
                      ref={phrase}
                      type="password"
                      autoComplete="off"
                      maxLength={256}
                      required
                      disabled={busy}
                    />
                  </label>
                  <button type="submit" className="primary" disabled={busy} data-unlock="">
                    <Icon name="lock" />
                    {busy ? tr("Comprobando…") : tr("Desbloquear")}
                  </button>
                </form>
              ) : (
                <p>
                  {busy
                    ? tr("Comprobando…")
                    : profile?.blocked
                      ? tr("Inicia sesión con la misma cuenta para volver a abrir tus copias.")
                      : tr("Todavía no hay copias en este navegador. Abre un viaje y elige Guardar copia.")}
                </p>
              )}
              {profile && (
                <details>
                  <summary>{tr("¿Has olvidado la frase?")}</summary>
                  <p>
                    {tr("Para elegir otra, elimina las copias de este navegador y guarda el viaje de nuevo.")}
                  </p>
                  <button disabled={busy} className="danger" onClick={() => ask(true)}>
                    {tr("Eliminar copias")}
                  </button>
                </details>
              )}
              {online && (
                <a href={home(dark)}>
                  {tr("Volver a TripPanel")} <Icon name="arrow" />
                </a>
              )}
            </>
          )}
        </div>
      </section>
    </main>
  );
}

function Viewer() {
  const [dark, appearance] = useState(root.dataset.theme === "dark");
  const [locker, store] = useState<Locker>(),
    [busy, wait] = useState(true);
  const [error, warn] = useState(""),
    [trips, list] = useState<Saved[]>([]);
  const [active, choose] = useState(""),
    [mode, status] = useState<State>("unknown");
  const [online, connect] = useState(navigator.onLine);
  const round = useRef(0);
  const trip = trips.find((t) => t.record.owner === active) || trips[0];
  const theme = () => {
    root.dataset.theme = dark ? "light" : "dark";
    appearance(!dark);
    try {
      localStorage.setItem("trippanel.device.theme", root.dataset.theme);
      sessionStorage.setItem("trippanel.device.choice", root.dataset.theme);
    } catch {
      /* optional */
    }
    const query = new URLSearchParams(location.search);
    if (query.has("kc_theme")) {
      query.set("kc_theme", root.dataset.theme);
      history.replaceState(null, "", location.pathname + "?" + query + location.hash);
    }
  };
  const lock = useCallback(() => {
    round.current++;
    list([]);
    choose("");
    store(undefined);
    wait(false);
    warn("");
    status("unknown");
  }, []);
  const refresh = useCallback(async () => {
    if (document.hidden) return;
    const turn = ++round.current;
    wait(true);
    try {
      if (!supported()) throw unavailable();
      let data = await readLocker();
      if (data.profile && navigator.onLine) {
        try {
          await verify(data.profile.scope);
          if (turn === round.current) connect(true);
        } catch (e) {
          if (turn === round.current) connect(e instanceof ResponseError && e.status < 500);
        }
        data = await readLocker();
      }
      if (turn === round.current) store(data);
    } catch {
      if (turn === round.current) warn(unavailable().message);
    } finally {
      if (turn === round.current) wait(false);
    }
  }, []);
  const relock = useCallback(() => {
    lock();
    // The session may have changed between the identity check and the
    // trip response. Lock immediately, then recheck before offering a
    // saved profile. Expiry alone still preserves its encrypted drafts.
    void refresh();
  }, [lock, refresh]);
  useEffect(() => {
    const hide = () => flushSync(lock);
    const visibility = () => {
      if (document.hidden) hide();
      else void refresh();
    };
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) {
        lock();
        void refresh();
      }
    };
    const offline = () => {
      connect(false);
      status("unknown");
    };
    const review = () => {
      // A locked file must disappear even if the user has its preview open.
      void readLocker()
        .then(({ records }) =>
          list((now) =>
            now.map((s) => {
              const row = records.find((r) => r.serial === s.record.serial);
              return row?.needsReview != null ? { ...s, record: row } : s;
            }),
          ),
        )
        .catch(relock);
    };
    const online = () => {
      connect(true);
      if (!trips.length) void refresh();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    deviceChannel?.addEventListener("message", relock);
    window.addEventListener("trippanel:identity", relock);
    window.addEventListener("trippanel:review", review);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      deviceChannel?.removeEventListener("message", relock);
      window.removeEventListener("trippanel:identity", relock);
      window.removeEventListener("trippanel:review", review);
    };
  }, [lock, relock, refresh, trips.length]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const enter = async (secret: string) => {
    if (!locker?.profile || busy) return;
    const turn = ++round.current;
    wait(true);
    warn("");
    try {
      const key = await unlock(locker.profile, secret);
      if (navigator.onLine)
        await verify(locker.profile.scope).catch((e) => {
          if (e instanceof ResponseError && e.status < 500) throw e;
          if (turn === round.current) connect(false);
        });
      const latest = await readLocker();
      if (!latest.profile || latest.profile.blocked || latest.profile.scope !== locker.profile.scope)
        throw new Error(tr("La sesión ha cambiado."));
      const opened = await Promise.all(latest.records.map((r) => openPack(latest.profile!, key, r)));
      if (turn === round.current && !document.hidden) {
        const preferred =
          opened.find((t) => t.record.owner === launch?.[2]) ||
          opened.find((t) => t.pack.trip === requestedTrip);
        store(latest);
        choose(preferred?.record.owner || "");
        list(opened);
      }
    } catch (e) {
      if (turn === round.current) warn((e as Error).message);
    } finally {
      if (turn === round.current) wait(false);
    }
  };
  const [tick, repeat] = useState(0);
  useEffect(() => {
    if (!trip) return;
    let ctl = new AbortController();
    const check = async () => {
      ctl.abort();
      ctl = new AbortController();
      const signal = ctl.signal;
      if (!navigator.onLine) {
        connect(false);
        status("unknown");
        return;
      }
      // A periodic check must not invalidate a comparison that is on screen.
      status((previous) => (previous === "unknown" ? "checking" : previous));
      try {
        const current = await inspect(trip.pack, trip.record, signal);
        if (signal.aborted) return;
        const next = await reconcile(trip, current, signal);
        // A cancellation can arrive after the database commit. The latest
        // envelope must still reach this view if it belongs to this trip.
        if (next !== trip) list((now) => now.map((s) => (s.record.serial === trip.record.serial ? next : s)));
        if (signal.aborted) return;
        connect(true);
        status(current.offlineCopy?.version === trip.record.version ? "current" : "stale");
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ResponseError && [401, 403, 404].includes(e.status)) {
          relock();
          return;
        }
        connect(false);
        status("unknown");
      }
    };
    const offline = () => ctl.abort();
    const timer = setInterval(check, 60000);
    window.addEventListener("online", check);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", check);
    void check();
    return () => {
      ctl.abort();
      clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", check);
    };
  }, [trip, tick, relock]);
  const reset = async () => {
    if (!locker?.profile) return;
    try {
      await erase(locker.profile);
      relock();
    } catch (e) {
      warn((e as Error).message);
    }
  };
  return (
    <>
      <Header dark={dark} theme={theme} online={online} lock={trip ? relock : undefined} />
      {trip ? (
        <Journey
          key={trip.record.owner}
          dark={dark}
          saved={trip}
          mode={mode}
          others={trips}
          online={online}
          choose={choose}
          recheck={() => repeat(tick + 1)}
          set={(next) => list((now) => now.map((s) => (s.record.owner === next.record.owner ? next : s)))}
        />
      ) : (
        <Gate
          locker={locker}
          busy={busy}
          error={error}
          dark={dark}
          online={online}
          reset={reset}
          enter={enter}
        />
      )}
    </>
  );
}

createRoot(document.getElementById("device")!).render(<Viewer />);
