import { useMemo, useState } from "react";
import { tr, trn } from "./i18n";
import { Icon } from "./ui";
import { activateAction } from "./actions";
import { api } from "./client";
import { useDialogData } from "./dialog";
import { currentTrip, nameOf, route } from "./workspace";
import { receivedStamp, mailStates, titleOf } from "./format";
import type { MailHeader, Booking, Fields } from "./model";
import {
  type InboxFilter,
  matchesFilter,
  needsReview,
  hasCopies,
  isAlert,
  matchesSearch,
  searchText,
} from "./mailFilters";

export interface InboxPosition {
  filter: InboxFilter;
  query: string;
  limit: number;
  focus?: string;
  scroll?: number;
}

const filters: [InboxFilter, string][] = [
  ["all", tr("Todos")],
  ["pending", tr("Por revisar")],
  ["repeats", tr("Repetidos")],
  ["alerts", tr("Alertas")],
  ["done", tr("Revisados")],
];
const channels: Fields = {
  eml: tr("Archivo EML"),
  forward: tr("Reenvío"),
  imap: "IMAP",
  mcp: tr("Asistente MCP"),
};
export const deliveryLabel = (channel?: string) => (channel && channels[channel]) || tr("Correo");
export const stageLabel = (r: MailHeader) =>
  r.historical ? tr("Versión anterior") : mailStates[r.state] || tr("Correo");
function stageColor(r: MailHeader) {
  if (r.historical) return "quiet";
  if (["conflict", "ambiguous"].includes(r.state)) return "caution";
  if (needsReview(r)) return "pending";
  if (["applied", "automatic", "booked"].includes(r.state)) return "ok";
  if (isAlert(r)) return "watch";
  return "quiet";
}
export function MailState({ item }: { item: MailHeader }) {
  return <span className={"tp-mail-stage " + stageColor(item)}>{stageLabel(item)}</span>;
}

function linked(b?: Booking) {
  return b ? [titleOf(b), b.flightNumber || b.trainNumber].filter(Boolean).join(" · ") : "";
}

const pageSize = 12;

export const latestHeaders = async () => (await api<{ receipts: MailHeader[] }>(route("/mail"))).receipts;
export function Inbox({
  items: received,
  initial,
  remember,
}: {
  items: MailHeader[];
  initial?: InboxPosition;
  remember: (p: InboxPosition) => void;
}) {
  const items = useDialogData(received, latestHeaders);
  const [query, setQuery] = useState(initial?.query || "");
  const [filter, setFilter] = useState<InboxFilter>(initial?.filter || "all");
  const [limit, setLimit] = useState(initial?.limit || pageSize);
  const trip = currentTrip();
  const records = useMemo(() => {
    const bookings = new Map(trip.bookings.filter((b) => b.private).map((b) => [b.id, b]));
    const changes = new Map(trip.changes.map((c) => [c.id, c]));
    return items.map((r) => {
      const booking = bookings.get(r.booking);
      const service = linked(booking);
      // A traveller may still be searching for the code on the old ticket.
      const change = booking && r.change_id ? changes.get(r.change_id) : undefined;
      const numbers = [change?.previous.flightNumber, change?.patch.flightNumber];
      const stamp = receivedStamp(r.lastReceived || r.received);
      const title = r.state === "discarded" ? tr("Correo descartado") : r.subject || tr("Correo sin asunto");
      const source = deliveryLabel(r.lastOrigin || r.origin);
      return {
        r,
        title,
        source,
        stamp,
        service,
        needle: searchText(
          [title, source, deliveryLabel(r.origin), stamp, service, ...numbers, stageLabel(r)].join(" "),
        ),
      };
    });
  }, [trip, items]);
  const normalized = searchText(query);
  const matching = useMemo(
    () => records.filter((o) => matchesSearch(o.needle, normalized)),
    [records, normalized],
  );
  const shown = matching.filter((o) => matchesFilter(o.r, filter));
  const clear = () => {
    setQuery("");
    setFilter("all");
    setLimit(pageSize);
  };
  return (
    <>
      <div className="tp-mail-person">
        <Icon name="lock" />
        <span>
          <strong>{tr("Bandeja privada de {name}", { name: nameOf(trip.me) })}</strong>
          <small>{tr("Solo tú puedes abrir estos correos y sus adjuntos.")}</small>
        </span>
      </div>
      {items.length > 0 ? (
        <>
          <label className="tp-mail-search">
            <Icon name="search" />
            <input
              type="search"
              aria-label={tr("Buscar en la bandeja")}
              placeholder={tr("Buscar asunto, trayecto o vuelo")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(pageSize);
              }}
            />
          </label>
          <div className="tp-mail-filters" role="group" aria-label={tr("Filtrar correos")}>
            {filters.map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-filter={key}
                aria-pressed={key === filter}
                onClick={() => {
                  setFilter(key);
                  setLimit(pageSize);
                }}
              >
                {label} <span>{matching.filter(({ r }) => matchesFilter(r, key)).length}</span>
              </button>
            ))}
          </div>
          <span className="tp-sr" role="status">
            {trn(shown.length, "Un correo encontrado", "{n} correos encontrados")}
          </span>
          {!shown.length && (
            <div className="tp-mail-empty">
              <p>{tr("Ningún correo coincide con estos filtros.")}</p>
              <button type="button" onClick={clear}>
                {tr("Quitar filtros")}
              </button>
            </div>
          )}
          <div className="tp-mail-list">
            {shown.slice(0, limit).map(({ r, title, source, stamp, service }) => (
              <button
                key={r.id}
                className="tp-mail-open"
                type="button"
                data-action="mail-receipt"
                data-id={r.id}
                onClick={(e) => {
                  remember({
                    filter,
                    query,
                    limit,
                    focus: r.id,
                    scroll: e.currentTarget.closest("dialog")?.scrollTop,
                  });
                  activateAction(e);
                }}
              >
                <span className="tp-sr">{tr("Ver correo")} · </span>
                <span className={"tp-mail-icon " + stageColor(r)}>
                  <Icon
                    name={
                      hasCopies(r)
                        ? "copy"
                        : isAlert(r)
                          ? "pin"
                          : r.state === "conflict"
                            ? "alert"
                            : "envelope"
                    }
                  />
                </span>
                <span className="tp-mail-lines">
                  <span className="tp-mail-title" dir="auto">
                    {title}
                  </span>
                  <span className="tp-mail-source">
                    {source} · {stamp}
                  </span>
                  {service && <span className="tp-mail-service">{service}</span>}
                </span>
                <span className="tp-mail-tags">
                  <MailState item={r} />
                  {!!r.repeats && (
                    <span className="tp-mail-repeats">
                      {trn(r.repeats, "1 repetición", "{n} repeticiones")}
                    </span>
                  )}
                </span>
                <Icon name="chevron" />
              </button>
            ))}
          </div>
          {shown.length > limit && (
            <button type="button" className="tp-more-mail" onClick={() => setLimit(limit + pageSize)}>
              {tr("Mostrar más correos")}
            </button>
          )}
        </>
      ) : (
        <div className="tp-mail-empty">
          <Icon name="inbox" />
          <strong>{tr("Aún no hay correos en este viaje.")}</strong>
          <p>{tr("Importa una confirmación para compararla con tus reservas.")}</p>
        </div>
      )}
    </>
  );
}
