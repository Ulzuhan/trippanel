import { useMemo, useState } from "react";
import { DeviceLink } from "./device/editor";
import { activateAction } from "./actions";
import { currentTrip, route } from "./workspace";
import type { Booking, Trip } from "./model";
import { form, Action, Icon } from "./ui";
import { modal } from "./dialog";
import { boardingDocuments, documentAudience, type DisplayDoc, localStamp } from "./departures";
import { tr, trn } from "./i18n";
import { hourOf, titleOf, shortDate, types, zoneCity } from "./format";
import { issuedBooking, normalized } from "./timing";
import { Endpoints, mark, point, serviceNumber } from "./Travel";
import { ensure } from "./client";

const states = {
  all: tr("Todos"),
  current: tr("Vigentes"),
  pending: tr("Pendientes"),
  previous: tr("Anteriores"),
  past: tr("Pasados"),
};
type Status = keyof typeof states;
type Pass = {
  booking: Booking;
  snapshot: Booking | null;
  docs: DisplayDoc[];
  state: Status;
  id: string;
  index: string;
};

function audience(d: DisplayDoc) {
  return documentAudience(d) || tr("Según la reserva");
}
function passes(trip: Trip, day: string) {
  const rows: Pass[] = [];
  for (const b of trip.bookings) {
    const docs = boardingDocuments(b);
    const current = docs.filter((d) => !d.previous);
    const add = (snapshot: Booking | null, files: DisplayDoc[], state: Status) => {
      const values = snapshot
        ? [
            titleOf(snapshot),
            snapshot.date,
            snapshot.provider,
            serviceNumber(snapshot),
            types[snapshot.kind],
            point(snapshot),
            point(snapshot, true),
            hourOf(snapshot),
          ]
        : [titleOf(b)];
      rows.push({
        booking: b,
        snapshot,
        docs: files,
        state,
        id: b.id + "/" + (files[0]?.id || ""),
        index: normalized([...values, ...files.map((d) => d.name)].filter(Boolean).join("|")),
      });
    };
    const past = (b.checkOutDate || b.arriveDate || b.date) < day;
    if (current.length) add(b, current, past ? "past" : "current");
    else if (
      !past &&
      b.travelers.includes(trip.me) &&
      (docs.length || ["flight", "ferry", "cruise", "train"].includes(b.kind))
    ) {
      add(b, [], "pending");
    }
    const versions = new Map<number | undefined, DisplayDoc[]>();
    for (const doc of docs.filter((d) => d.previous)) {
      const group = versions.get(doc.issuedRevision) ?? [];
      group.push(doc);
      versions.set(doc.issuedRevision, group);
    }
    for (const [revision, files] of versions)
      add(issuedBooking(b, revision, trip.changes), files, "previous");
  }
  return rows.sort((left, right) => {
    const a = left.snapshot || left.booking,
      b = right.snapshot || right.booking;
    const priority = (r: Pass) => (r.state === "previous" ? 2 : r.state === "past" ? 1 : 0);
    const order = a.date.localeCompare(b.date) || (hourOf(a) || "99").localeCompare(hourOf(b) || "99");
    return priority(left) - priority(right) || (left.state === "past" ? -order : order);
  });
}

function fileLabel(file: DisplayDoc, b: Booking) {
  return file.name || b.private?.attachment || tr("Billete");
}

export function Tickets() {
  const trip = currentTrip(),
    day = localStamp().slice(0, 10);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Status>("all");
  const [size, setSize] = useState(24);
  const all = useMemo(() => passes(trip, day), [trip, day]);
  const term = normalized(query);
  const records = term ? all.filter((r) => r.index.includes(term)) : all;
  const count = (k: Status) => (k === "all" ? records.length : records.filter((r) => r.state === k).length);
  const filtered = filter === "all" ? records : records.filter((r) => r.state === filter);
  return (
    <section className="tp-tickets">
      <div className="tp-pass-tools">
        <label className="tp-search">
          <Icon name="search" />
          <input
            type="search"
            autoComplete="off"
            id="pass-search"
            aria-label={tr("Buscar billetes")}
            placeholder={tr("Destino, vuelo u operador")}
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setSize(24);
            }}
          />
        </label>
        <div role="group" aria-label={tr("Filtrar billetes")} className="tp-filters">
          {(Object.keys(states) as Status[]).map((k) =>
            (k === "pending" || k === "previous") &&
            !all.some((r) => r.state === k) &&
            filter !== k ? null : (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(k);
                  setSize(24);
                }}
              >
                {states[k]} <span>{count(k)}</span>
              </button>
            ),
          )}
        </div>
      </div>
      <div aria-live="polite" className="tp-vh">
        {trn(filtered.length, "1 resultado", "{n} resultados")}
      </div>
      <div className="tp-passes">
        {filtered.slice(0, size).map((row) => {
          const b = row.snapshot || row.booking,
            doc = row.docs[0],
            prev = row.state === "previous";
          const verb = !doc ? tr("Ver reserva") : prev ? tr("Abrir billete anterior") : tr("Abrir billete");
          const title = titleOf(b);
          const date = row.snapshot
            ? [shortDate(b.date, true), hourOf(b)].filter(Boolean).join(" · ")
            : tr("Horario anterior sin verificar");
          return (
            <button
              type="button"
              className="tp-pass"
              key={row.id}
              data-state={row.state}
              data-action={doc ? "ticket" : "detail"}
              data-id={doc ? row.id : row.booking.id}
              onClick={activateAction}
            >
              <span className="tp-pass-top">
                {mark(b)}
                <strong>{(row.snapshot && serviceNumber(b)) || types[b.kind]}</strong>
                <span>
                  {row.state === "current" && row.docs.length === 1 ? (
                    <>
                      <Icon name={doc.travelers?.length === 0 ? "lock" : "users"} />
                      {audience(doc)}
                    </>
                  ) : row.state === "current" ? (
                    trn(row.docs.length, "1 archivo", "{n} archivos")
                  ) : row.state === "pending" ? (
                    tr("Billete pendiente")
                  ) : row.state === "previous" ? (
                    tr("Anterior al cambio")
                  ) : (
                    tr("Pasado")
                  )}
                </span>
              </span>
              <strong className="tp-pass-title" dir="auto">
                {(b.location && b.provider) || title}
              </strong>
              <span className="tp-pass-date">
                <Icon name="calendar" />
                {date}
              </span>
              <span className="tp-tear" />
              <span className="tp-pass-link">
                <Icon name={doc ? "ticket" : "notes"} />
                {verb}
                <Icon name="chevron" />
              </span>
            </button>
          );
        })}
      </div>
      {size < filtered.length && (
        <button className="tp-more" onClick={() => setSize(size + 24)}>
          {tr("Ver más")}
        </button>
      )}
      {!filtered.length && (
        <div className="tp-panel tp-no-pass">
          <Icon name="ticket" />
          <h2>{all.length ? tr("No hay coincidencias") : tr("Aún no tienes billetes")}</h2>
          {all.length ? (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
                setSize(24);
              }}
            >
              {tr("Quitar filtros")}
            </button>
          ) : (
            <p>{tr("Los billetes que añadas o que compartan contigo aparecerán aquí.")}</p>
          )}
        </div>
      )}
      <div className="tp-pass-end">
        <DeviceLink trip={currentTrip()} tickets />
        <Action action="directory" label={tr("Reservas y billetes")} symbol="list" />
        <Action action="offline" label={tr("Guardar copia")} symbol="download" />
      </div>
    </section>
  );
}

function TicketView({ b, first, docs }: { b: Booking; first: DisplayDoc; docs: DisplayDoc[] }) {
  const [selected, select] = useState(first.id);
  const file = docs.find((d) => d.id === selected) ?? first;
  const prior = Boolean(file.previous);
  const snapshot = prior ? issuedBooking(b, file.issuedRevision, currentTrip().changes) : b;
  const url = route("/documents/" + encodeURIComponent(file.id));
  const name = fileLabel(file, b);
  const image = /\.(png|jpe?g)$/i.test(name);
  return (
    <div className="tp-ticket-view">
      {docs.length > 1 && (
        <label className="tp-files">
          {tr("Archivo")}
          <select value={selected} onChange={(e) => select(e.currentTarget.value)}>
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {(d.previous ? tr("Anterior al cambio") + " · " : "") + fileLabel(d, b) + " · " + audience(d)}
              </option>
            ))}
          </select>
        </label>
      )}
      {prior && (
        <p className="tp-caution" role="status">
          <Icon name="alert" />
          {tr("Este billete es anterior al cambio. Comprueba el horario con el operador.")}
        </p>
      )}
      <div className="tp-ticket-paper" data-kind={b.kind}>
        {snapshot ? (
          <div className="tp-paper-top">
            <div>
              <Icon name={b.kind} />
              {snapshot.provider || types[b.kind]}
              <strong>{serviceNumber(snapshot)}</strong>
            </div>
            <Endpoints b={snapshot} historical={prior} />
            <small>{zoneCity(currentTrip().timezone)}</small>
          </div>
        ) : (
          <div className="tp-paper-top">{tr("Horario anterior sin verificar")}</div>
        )}
        <div className="tp-paper-detail">
          <div>
            <small>{tr("Archivo")}</small>
            <strong>{name}</strong>
          </div>
          {!prior && b.private?.seat && (
            <div>
              <small>{tr("Coche y asiento")}</small>
              <strong>{b.private.seat}</strong>
            </div>
          )}
          {!prior && b.private?.locator && (
            <div>
              <small>{tr("Localizador")}</small>
              <strong>{b.private.locator}</strong>
            </div>
          )}
        </div>
        <div className="tp-tear" />
        <a
          href={url + "?open=1"}
          target="_blank"
          rel="noopener noreferrer"
          data-boarding=""
          className="tp-original"
        >
          {image && <img src={url + "?open=1"} alt={name} />}
          <span>
            <Icon name="ticket" />
            {tr("Abrir archivo original")} <Icon name="upRight" />
          </span>
        </a>
        <small>
          {currentTrip().demo
            ? tr("Ejemplo sin validez para viajar")
            : tr("Para embarcar, utiliza el documento original.")}
        </small>
      </div>
      <div className="tp-paper-access">
        <Icon name="lock" />
        {tr("Acceso al archivo")} · {audience(file)}
      </div>
      <div className="tp-ticket-actions">
        <a className="button primary" download={name} href={url}>
          <Icon name="download" />
          {image ? tr("Descargar imagen") : tr("Descargar PDF")}
        </a>
        <Action
          action="ticket-detail"
          label={tr("Ver reserva")}
          id={b.id}
          className="text-btn"
          symbol="arrow"
        />
      </div>
    </div>
  );
}

export function ticketDialog(id: string) {
  const [booking, file] = id.split("/");
  const b = ensure(currentTrip().bookings.find((item) => item.id === booking));
  const docs = boardingDocuments(b);
  const first = file ? docs.find((d) => d.id === file) : docs[0];
  if (!first) throw new Error(tr("Los documentos han cambiado. Vuelve a abrir la reserva."));
  modal(tr("Billete"), <TicketView b={b} first={first} docs={docs} />);
}

export function bookerDialog(id: string) {
  const trip = currentTrip();
  const b = ensure(trip.bookings.find((item) => item.id === id && item.canPropose && trip.owner));
  modal(
    tr("Reservado por"),
    <>
      <p className="metadata">
        {tr("Solo tú puedes ver este dato. Puede ser una persona distinta de quien añadió la reserva.")}
      </p>
      {form(
        "booker",
        <>
          <input type="hidden" name="id" value={b.id} />
          <input type="hidden" name="version" value={b.booker?.version ?? 0} />
          <label className="full">
            {tr("Reservado por")}
            <select name="member" defaultValue={b.booker?.member || ""}>
              <option value="">{tr("Sin indicar")}</option>
              {trip.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </>,
        tr("Guardar"),
      )}
    </>,
  );
}
