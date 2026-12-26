import { useEffect, useRef, useState, useMemo } from "react";
import { Icon } from "../Icon";
import { tr, locale } from "../i18n";
import { draw, markers, prepare, bookingStops, stopsOnDay, type Land } from "../atlas";
import type { Booking, Pin, Stop } from "../model";
import { service, titleOf, type Ticket, type Pack } from "./pack";

export function dayLabel(day: string, long = false) {
  if (!day) return "";
  const d = new Date(day + "T12:00:00Z");
  return Number.isFinite(+d)
    ? d.toLocaleDateString(locale(), {
        weekday: long ? "long" : "short",
        month: long ? "long" : "short",
        day: "numeric",
        timeZone: "UTC",
        year: long ? "numeric" : undefined,
      })
    : day;
}
export function everyStop(pack: Pack) {
  return bookingStops(pack.bookings, pack.places);
}

export function DayStrip({
  stops,
  day,
  select,
}: {
  stops: Stop[];
  day: string;
  select: (day: string) => void;
}) {
  const days = [...new Set(stops.map((s) => s.day))].filter(Boolean).sort();
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = strip.current,
      button = parent?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (parent && button)
      parent.scrollLeft = button.offsetLeft - (parent.clientWidth - button.offsetWidth) / 2;
  }, [day]);
  if (days.length < 2) return null;
  return (
    <div className="dv-days" role="group" aria-label={tr("Día del viaje")} ref={strip}>
      {["", ...days].map((d) => (
        <button key={d} aria-pressed={day === d} onClick={() => select(d)}>
          {d ? dayLabel(d) : tr("Todos los días")}
        </button>
      ))}
    </div>
  );
}
interface MapProps {
  stops: Stop[];
  day: string;
  dark: boolean;
  initial?: string;
  expand?: (key: string) => void;
}
let landData: Land | undefined;
export function RouteMap({ stops, day, dark, initial = "", expand }: MapProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [land, setLand] = useState(landData),
    [failed, error] = useState(false);
  const [pins, publish] = useState<Pin[]>([]);
  const [key, choose] = useState(initial),
    [zoom, size] = useState(1);
  const list = useMemo(() => markers(stopsOnDay(stops, day)), [stops, day]);
  const distinct = new Set(list.flatMap((p) => (p.number ? [p.number] : [])));
  const chosen = list.find((p) => p.key === key);
  const selected = chosen?.number ? chosen : null;
  useEffect(() => {
    if (land || !distinct.size) return;
    const ctl = new AbortController();
    void fetch("/land.json", { signal: ctl.signal })
      .then((r) => r.json())
      .then((raw) => setLand((landData = prepare(raw))))
      .catch(() => {
        if (!ctl.signal.aborted) error(true);
      });
    return () => ctl.abort();
  }, [land, distinct.size]);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !land) return;
    const paint = () =>
      publish(
        draw(el, list, land, { interactive: true, selected, zoom, focus: zoom > 1 ? selected : null, dark }),
      );
    paint();
    const watcher = new ResizeObserver(paint);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [list, land, selected, zoom, dark]);
  const target = (s: string) => {
    if (expand) expand(s);
    else choose(s);
  };
  const change = (s: string) => {
    target(s);
    if (canvas.current && !expand && canvas.current.getBoundingClientRect().top < 0)
      canvas.current.scrollIntoView({ block: "center" });
  };
  return (
    <section className={"dv-map panel" + (expand ? " compact" : "")}>
      <div className="dv-line">
        <Icon name="map" />
        <h2>{tr("Mapa de la ruta")}</h2>
        {expand && (
          <button className="round" onClick={() => expand("")} aria-label={tr("Ampliar mapa")}>
            <Icon name="upRight" />
          </button>
        )}
      </div>
      {!!distinct.size && !failed ? (
        <div className="dv-canvas">
          <canvas
            ref={canvas}
            role="img"
            aria-label={tr("Paradas numeradas en el mapa. Consulta la lista inferior.")}
          />
          {pins.map((pin) => (
            <button
              type="button"
              key={pin.key}
              className="dv-pin"
              aria-pressed={selected?.number === pin.number}
              onClick={() => target(pin.key)}
              aria-label={pin.number + " · " + list.find((p) => p.key === pin.key)?.name}
              style={{ left: pin.cx, top: pin.cy }}
            >
              {pin.number}
            </button>
          ))}
        </div>
      ) : (
        <p className="dv-empty">
          {failed ? tr("No se pudo cargar el mapa. Consulta las paradas.") : tr("Paradas sin ubicación")}
        </p>
      )}
      {!expand && !!distinct.size && !failed && (
        <div className="dv-map-controls">
          <button
            className="round"
            disabled={zoom <= 1}
            aria-label={tr("Alejar")}
            onClick={() => size(zoom / 2)}
          >
            <Icon name="minus" />
          </button>
          <button
            onClick={() => {
              choose("");
              size(1);
            }}
          >
            {tr("Ver toda la ruta")}
          </button>
          <button
            className="round"
            disabled={zoom >= 128}
            aria-label={tr("Acercar")}
            onClick={() => size(zoom * 2)}
          >
            <Icon name="plus" />
          </button>
        </div>
      )}
      {selected && (
        <div className="dv-point" role="status">
          <strong>
            {selected.number} · {selected.name}
          </strong>
          <span>{[selected.type, dayLabel(selected.day), selected.hour].filter(Boolean).join(" · ")}</span>
          <span>
            {selected.lat.toFixed(5)}, {selected.lon.toFixed(5)}
          </span>
          {!!selected.suggested && <small>{selected.suggested}</small>}
        </div>
      )}
      <p className="dv-note">{tr("Mapa de referencia sin calles ni navegación.")}</p>
      {!expand && (
        <ol className="dv-stops">
          {list.map((s) => {
            const info = (
              <>
                <span>{s.number || <Icon name="pin" />}</span>
                <div>
                  <strong>{s.name}</strong>
                  <small>{[s.type, dayLabel(s.day), s.hour].filter(Boolean).join(" · ")}</small>
                  {!s.number && <small>{tr("Sin ubicación")}</small>}
                </div>
              </>
            );
            return (
              <li key={s.key}>
                {s.number ? (
                  <button aria-pressed={key === s.key} onClick={() => change(s.key)}>
                    {info}
                  </button>
                ) : (
                  <div>{info}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function Agenda({
  pack,
  stops,
  day,
  edit,
  open,
  map,
  filesRemoved,
}: {
  pack: Pack;
  stops: Stop[];
  day: string;
  edit: (b: Booking) => void;
  open: (d: Ticket) => void;
  map: (key: string) => void;
  filesRemoved: boolean;
}) {
  const visible = stopsOnDay(stops, day);
  const entries = [...new Set(visible.map((p) => p.booking))].map((id) =>
    pack.bookings.find((b) => b.id === id)!,
  );
  return (
    <div className="dv-events">
      {entries.map((b, i) => {
        const start = b.depart || b.checkIn;
        const first = visible.find((p) => p.booking === b.id)!;
        const origin = visible.find((p) => p.booking === b.id && p.lat != null);
        const docs = filesRemoved ? [] : pack.tickets.filter((t) => t.booking === b.id);
        const pending = pack.drafts.find((d) => d.patch.booking === b.id);
        const info = [
          service(b),
          b.departureTerminal && tr("Terminal de salida") + " " + b.departureTerminal,
          b.arrivalTerminal && tr("Terminal de llegada") + " " + b.arrivalTerminal,
          b.departurePier,
          b.arrivalPier,
          b.platform,
        ].filter(Boolean);
        const previous = i > 0 ? visible.find((p) => p.booking === entries[i - 1].id)?.day : "";
        return (
          <div className="dv-stop" key={b.id}>
            {previous !== first.day && <h2>{dayLabel(first.day, true)}</h2>}
            <article className="dv-event panel">
              <div className="dv-line">
                <span className="dv-kind">
                  <Icon name={b.kind} />
                </span>
                <div className="dv-event-title">
                  <h3 dir="auto">{titleOf(b)}</h3>
                  {!!info.length && <p dir="auto">{info.join(" · ")}</p>}
                </div>
                {origin && (
                  <button
                    className="round"
                    onClick={() => map(origin.key)}
                    aria-label={tr("Ver en el mapa") + " · " + origin.name}
                  >
                    <Icon name="map" />
                  </button>
                )}
              </div>
              <div className="dv-times">
                <div>
                  <strong>{start || "—"}</strong>
                  <small>{dayLabel(b.date)}</small>
                  {b.departureTimezone && <small>{b.departureTimezone}</small>}
                </div>
                {(b.arrive || b.checkOutDate) && (
                  <>
                    <span aria-hidden="true">
                      <Icon name="arrow" />
                    </span>
                    <div>
                      <strong>{b.checkOutDate ? tr("Salida") : b.arrive}</strong>
                      <small>{dayLabel(b.checkOutDate || b.arriveDate || b.date)}</small>
                      {b.arrivalTimezone && <small>{b.arrivalTimezone}</small>}
                    </div>
                  </>
                )}
              </div>
              {b.bagDropCloses && (
                <p>
                  <Icon name="bag" /> {tr("Cierre de equipaje")} · {b.bagDropCloses} {dayLabel(b.bagDropDate)}
                </p>
              )}
              {(docs.length > 0 || b.canPropose) && (
                <div className="dv-actions">
                  {docs.map((d) => (
                    <button
                      key={d.ref}
                      className="tinted"
                      onClick={(e) => {
                        e.currentTarget.focus({ preventScroll: true });
                        open(d);
                      }}
                    >
                      <Icon name="ticket" />
                      {d.name}
                      {d.previous ? " · " + tr("Anterior al cambio") : ""}
                    </button>
                  ))}
                  {b.canPropose && (
                    <button
                      className="quiet"
                      onClick={(e) => {
                        e.currentTarget.focus({ preventScroll: true });
                        edit(b);
                      }}
                    >
                      <Icon name="edit" />
                      {pending ? tr("Editar borrador") : tr("Anotar un cambio")}
                    </button>
                  )}
                </div>
              )}
            </article>
          </div>
        );
      })}
    </div>
  );
}
export function Tickets({
  pack,
  open,
  filesRemoved,
}: {
  pack: Pack;
  open: (d: Ticket) => void;
  filesRemoved: boolean;
}) {
  return (
    <div className="dv-stack">
      <h2>{tr("Billetes")}</h2>
      {filesRemoved ? (
        <p className="caution">{tr("Actualiza la copia para volver a guardar tus billetes.")}</p>
      ) : !pack.tickets.length ? (
        <div className="dv-empty panel">
          <Icon name="ticket" />
          {tr("No seleccionaste billetes al guardar la copia.")}
        </div>
      ) : (
        pack.tickets.map((ticket) => {
          const booking = pack.bookings.find((b) => b.id === ticket.booking)!;
          return (
            <button
              key={ticket.ref}
              className="dv-ticket panel"
              onClick={(e) => {
                e.currentTarget.focus({ preventScroll: true });
                open(ticket);
              }}
            >
              <span className="dv-kind">
                <Icon name="ticket" />
              </span>
              <span>
                <strong>{titleOf(booking)}</strong>
                <small>
                  {[dayLabel(booking.date), booking.depart || booking.checkIn, service(booking)]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
                <span className="dv-file">
                  {ticket.name} · {ticket.mime.split("/")[1].toUpperCase()}
                </span>
                {ticket.previous && <small className="caution">{tr("Anterior al cambio")}</small>}
              </span>
              <Icon name="chevron" />
            </button>
          );
        })
      )}
    </div>
  );
}
