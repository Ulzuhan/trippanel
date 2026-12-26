import { useEffect, useState, useRef, type SubmitEvent } from "react";
import { Icon } from "../Icon";
import { tr, trn } from "../i18n";
import { modal } from "../dialog";
import { workspace, dialog } from "../workspace";
import type { Trip } from "../model";
import {
  age,
  stamp,
  personal,
  preparePack,
  titleOf,
  ticketsFor,
  matchingLocker,
  openPack,
  verify,
  ResponseError,
} from "./pack";
import { deviceURL, remove, supported, unlock, type Locker, type RecordInfo } from "./vault";

export function DeviceLink({
  trip,
  listen = true,
  tickets = false,
}: {
  trip?: Trip;
  listen?: boolean;
  tickets?: boolean;
}) {
  const [record, setRecord] = useState<RecordInfo>();
  const owner = trip?.offlineCopy?.owner;
  const scope = workspace.deviceProfile;
  useEffect(() => {
    if (!scope || !supported()) return;
    let active = true;
    const refresh = () =>
      void matchingLocker(scope).then(
        (l) => {
          if (active) setRecord(owner ? l.records.find((r) => r.owner === owner) : l.records[0]);
        },
        () => {
          if (active) setRecord(undefined);
        },
      );
    refresh();
    if (!listen)
      return () => {
        active = false;
      };
    window.addEventListener("trippanel:device", refresh);
    return () => {
      active = false;
      window.removeEventListener("trippanel:device", refresh);
    };
  }, [scope, owner, listen]);
  if (!record || record.scope !== scope || (owner && record.owner !== owner)) return null;
  const stale = owner && (record.needsReview != null || record.version !== trip?.offlineCopy?.version);
  return (
    <a
      className="tp-available"
      href={deviceURL(owner, tickets)}
      onClick={(e) => {
        e.currentTarget.href = deviceURL(owner, tickets);
      }}
    >
      <Icon name="device" />
      <span>
        {trip ? tr("Abrir copia local") : tr("Viajes sin conexión")}
        {trip && <small>{stale ? tr("Hay cambios en el viaje") : stamp(record.saved)}</small>}
      </span>
      <Icon name="chevron" />
    </a>
  );
}

function Manage({ trip, locker, back }: { trip: Trip; locker: Locker; back: () => void }) {
  const prior = locker.records.find((r) => r.owner === trip.offlineCopy?.owner);
  const docs = ticketsFor(trip),
    scope = workspace.deviceProfile;
  const [selection, select] = useState(new Set<string>()),
    [query, filter] = useState("");
  const [step, go] = useState<"key" | "select" | "done" | "remove" | "removed">(prior ? "key" : "select");
  const [replacement, replace] = useState<CryptoKey>();
  const [error, warn] = useState(""),
    [busy, wait] = useState(false),
    [done, progress] = useState(0);
  const ctl = useRef<AbortController | null>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  useEffect(() => {
    heading.current?.focus();
  }, [step]);
  const first = !locker.profile;
  const removeLocal = async () => {
    if (!prior) return;
    try {
      await remove(prior);
      go("removed");
    } catch (e) {
      warn((e as Error).message);
    }
  };
  useEffect(() => () => ctl.current?.abort(), []);
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !form.current) return;
    const element = form.current;
    const phrase = element.querySelector<HTMLInputElement>("[data-phrase]")?.value || "";
    const confirmation = element.querySelector<HTMLInputElement>("[data-repeat]")?.value;
    if (confirmation !== undefined && phrase !== confirmation) {
      warn(tr("Las frases no coinciden."));
      return;
    }
    const controller = new AbortController();
    ctl.current = controller;
    const cancel = () => controller.abort();
    dialog.addEventListener("close", cancel, { once: true });
    warn("");
    wait(true);
    progress(0);
    try {
      if (step === "key" && prior && locker.profile) {
        await verify(scope, controller.signal);
        const key = await unlock(locker.profile, phrase);
        const { pack } = await openPack(locker.profile, key, prior);
        if (!element.isConnected || !dialog.open || controller.signal.aborted) return;
        select(
          new Set(
            docs
              .filter((d) => pack.tickets.some((t) => t.id === d.id && t.version === d.version))
              .map((d) => d.id),
          ),
        );
        replace(key);
        go("select");
      } else {
        await preparePack(trip, scope, locker, replacement || phrase, selection, controller.signal, progress);
        replace(undefined);
        go("done");
      }
    } catch (e) {
      if (!element.isConnected) return;
      const msg =
        e instanceof TypeError || e instanceof ResponseError || (e as Error).name === "Error"
          ? (e as Error).message
          : tr("No se guardó la copia. Revisa el espacio libre e inténtalo de nuevo.");
      warn(controller.signal.aborted ? tr("Se canceló la preparación.") : msg);
    } finally {
      dialog.removeEventListener("close", cancel);
      wait(false);
    }
  }
  const open = (
    <a className="tp-open-local primary" href={deviceURL(trip.offlineCopy?.owner)}>
      {tr("Abrir copia local")} <Icon name="arrow" />
    </a>
  );
  const labels = docs
    .map((d) => {
      const b = trip.bookings.find((b) => b.id === d.booking)!;
      return {
        ...d,
        heading: titleOf(b),
        line: [b.date, b.depart || b.checkIn, b.flightNumber || b.trainNumber, d.name]
          .filter(Boolean)
          .join(" · "),
      };
    })
    .filter((d) => (d.heading + " " + d.line).toLowerCase().includes(query.toLowerCase().trim()));
  const selected = trn(selection.size, "{n} billete seleccionado", "{n} billetes seleccionados");
  return (
    <section className="tp-save">
      <div className="tp-device-splash">
        <span>
          <Icon name={step === "done" ? "check" : "device"} />
        </span>
        <div>
          <h3 tabIndex={-1} ref={heading}>
            {step === "done"
              ? tr("Listo para viajar")
              : step === "removed"
                ? tr("Copia eliminada")
                : step === "remove"
                  ? tr("Eliminar esta copia")
                  : trip.title}
          </h3>
          {step === "done" ? (
            <p>{tr("Agenda, mapa y billetes disponibles en este navegador.")}</p>
          ) : step === "removed" ? (
            <p>{tr("El viaje sigue en TripPanel.")}</p>
          ) : step === "remove" ? (
            <p>{tr("Se borrarán la agenda, los billetes y los borradores locales de este viaje.")}</p>
          ) : (
            <p>
              {trn(personal(trip).length, "{n} reserva personal", "{n} reservas personales")} ·{" "}
              {tr("Mapa de la ruta")}
            </p>
          )}
        </div>
      </div>
      {error && (
        <p className="copy-stale" role="alert" tabIndex={-1} ref={alert}>
          {error}
        </p>
      )}
      {step === "remove" ? (
        <>
          {!!prior?.drafts && <strong>{tr("Hay cambios sin enviar.")}</strong>}
          <div className="actions">
            <button onClick={() => go("key")}>{tr("Cancelar")}</button>
            <button className="danger" onClick={removeLocal}>
              {tr("Eliminar esta copia")}
            </button>
          </div>
        </>
      ) : step === "removed" ? (
        <button onClick={back}>{tr("Volver")}</button>
      ) : step === "done" ? (
        <>
          <strong>{selected}</strong>
          <p>
            {tr(
              "Prueba la copia en modo avión antes de salir. Si usas el icono de inicio, guarda la copia desde ese icono.",
            )}
          </p>
          {open}
        </>
      ) : (
        <>
          {prior && step === "key" && (
            <>
              <div className="tp-saved-row">
                <div>
                  <strong>{tr("Guardado {when}", { when: age(prior.saved) })}</strong>
                  <p>{stamp(prior.saved)}</p>
                </div>
                {open}
              </div>
              {(prior.version !== trip.offlineCopy?.version || prior.needsReview != null) && (
                <p className="copy-stale">{tr("Hay cambios en el viaje")}</p>
              )}
              <p>
                {tr(
                  "Desbloquea para revisar los billetes y actualizar la copia. Se conservarán tus borradores.",
                )}
              </p>
            </>
          )}
          <form key={step} ref={form} onSubmit={submit} autoComplete="off" method="dialog">
            <fieldset disabled={busy}>
              {step === "select" && (
                <>
                  <p>
                    {tr(
                      "Se guardan tus horarios y posiciones confirmadas. Las calles y las indicaciones requieren conexión.",
                    )}
                  </p>
                  {docs.length > 0 && (
                    <div className="tp-choose">
                      <h4>
                        {tr("Billetes opcionales")}{" "}
                        <span>
                          {selection.size} / {docs.length}
                        </span>
                      </h4>
                      {docs.length > 5 && (
                        <input
                          type="search"
                          placeholder={tr("Buscar billete")}
                          aria-label={tr("Buscar billete")}
                          value={query}
                          onChange={(e) => filter(e.currentTarget.value)}
                        />
                      )}
                      <div className="tp-choice-list">
                        {labels.map((d) => (
                          <label key={d.id}>
                            <input
                              type="checkbox"
                              data-ticket=""
                              checked={selection.has(d.id)}
                              onChange={(e) => {
                                const next = new Set(selection);
                                if (e.currentTarget.checked) next.add(d.id);
                                else next.delete(d.id);
                                select(next);
                              }}
                            />
                            <span>
                              <b>{d.heading}</b>
                              <small>{d.line}</small>
                              {d.previous && <small className="copy-stale">{tr("Anterior al cambio")}</small>}
                            </span>
                          </label>
                        ))}
                        {!labels.length && <p>{tr("Sin resultados")}</p>}
                      </div>
                    </div>
                  )}
                </>
              )}
              {!replacement && (
                <label>
                  {first ? tr("Elige una frase para este dispositivo") : tr("Frase de desbloqueo")}
                  <input
                    type="password"
                    autoComplete="off"
                    required
                    minLength={12}
                    maxLength={256}
                    data-phrase=""
                  />
                </label>
              )}
              {first && (
                <>
                  <label>
                    {tr("Repite la frase")}
                    <input
                      type="password"
                      autoComplete="off"
                      required
                      minLength={12}
                      maxLength={256}
                      data-repeat=""
                    />
                  </label>
                  <p className="metadata">
                    {tr(
                      "Usa al menos 12 caracteres. La frase no se envía a TripPanel y no se puede recuperar.",
                    )}
                  </p>
                </>
              )}
              {step === "select" && (
                <p className="metadata">
                  {tr(
                    "Cerrar sesión o cambiar de cuenta elimina las copias locales. Los archivos descargados no se pueden revocar a distancia.",
                  )}
                </p>
              )}
              <button className="primary" type="submit" data-prepare="">
                {busy
                  ? tr("Preparando…")
                  : step === "key"
                    ? tr("Revisar selección")
                    : prior
                      ? tr("Actualizar en este dispositivo")
                      : tr("Guardar en este dispositivo")}
              </button>
            </fieldset>
            {busy && (
              <div className="tp-saved-row">
                <span role="status">
                  {selection.size
                    ? tr("Preparando billetes · {n} de {total}", { n: done, total: selection.size })
                    : tr("Preparando…")}
                </span>
                <button type="button" onClick={() => ctl.current?.abort()}>
                  {tr("Cancelar")}
                </button>
              </div>
            )}
          </form>
          {!busy && (
            <div className="actions">
              <button type="button" className="text-btn" onClick={back}>
                {tr("Volver")}
              </button>
              {prior && step === "key" && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    warn("");
                    go("remove");
                  }}
                >
                  {tr("Eliminar esta copia")}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function DeviceOffer({ trip, back }: { trip: Trip; back: () => void }) {
  const [error, warn] = useState("");
  if (!supported() || !workspace.deviceProfile || !trip.offlineCopy || !personal(trip).length) return null;
  const edit = async () => {
    try {
      const locker = await matchingLocker(workspace.deviceProfile);
      if (dialog.open && workspace.trip === trip)
        modal(tr("Copia para este dispositivo"), <Manage trip={trip} locker={locker} back={back} />);
    } catch (e) {
      warn((e as Error).message);
    }
  };
  return (
    <section className="tp-device-offer">
      <Icon name="device" />
      <div>
        <h3>{tr("En este dispositivo")}</h3>
        <p>{tr("Abre tu agenda, mapa y billetes con una frase, incluso en modo avión.")}</p>
      </div>
      <button type="button" className="primary" data-device-save="" onClick={edit}>
        {tr("Preparar copia")}
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
