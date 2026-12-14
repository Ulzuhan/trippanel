import { currentTrip, me } from "./workspace";
import { shortDate, titleOf, hourOf } from "./format";
import { changeFields, changeMargins } from "./review";
import { agenda, dayRail } from "./agenda";
import { personalSchedule, todayTicket, todayStatus, todayNotices, peopleCard } from "./departures";
import { lastCopy, offlineCard } from "./downloads";
import { tr, trn } from "./i18n";
import { Action, Icon } from "./ui";
import type { Booking, Milestone } from "./model";

function ConnectionPreview({ events, day }: { events: Milestone[]; day: string }) {
  const first = events[0];
  if (!first || !currentTrip().connections?.length) return null;
  // Solo mostramos plazos vigentes. El servidor calcula los márgenes en UTC
  // teniendo en cuenta cierres la noche anterior y cambios de hora.
  const due = new Map(
    events.filter((e) => e.key === (e.b.bagDropCloses ? "bagDropCloses" : "depart")).map((e) => [e.b.id, e])
  );
  // Las conexiones de hoy ya aparecen en su sitio en la agenda. Destacamos
  // arriba cualquier riesgo de hoy o la próxima conexión si es otro día.
  const link =
    currentTrip().connections.find((c) => c.impact && due.get(c.departing)?.day === day) ||
    currentTrip().connections.find(
      (c) =>
        due.has(c.departing) &&
        due.get(c.departing)?.day !== day &&
        (c.arriving === first.b.id || c.departing === first.b.id)
    );
  if (!link) return null;
  const end = due.get(link.departing);
  if (!end?.b.from) return null;
  const when = [end.label, end.day !== first.day && shortDate(end.day), end.when].filter(Boolean).join(" ");
  const state = link.impact ? "risk" : link.maximum == null ? "unknown" : "estimated";
  const summary =
    link.impact ||
    link.margin ||
    tr("{minutes} min de margen bruto", { minutes: link.gross }) + " · " + tr("Duración del traslado pendiente.");
  return (
    <div className={`today-connection ${state}`}>
      <Icon name={link.impact ? "alert" : "clock"} />
      <div>
        <strong>{tr("Tu conexión en {place}", { place: end.b.from })}</strong> · {when}
        <small>{summary}</small>
      </div>
    </div>
  );
}

function PendingChanges({ relevant, events }: { relevant: Booking[]; events: Milestone[] }) {
  const assigned = new Map(relevant.map((b) => [b.id, b]));
  const pending = currentTrip().changes.filter(
    (c) => c.kind === "proposal" && c.status === "pending" && assigned.has(c.booking)
  );
  if (!pending.length) return null;
  const current = pending.filter((c) => c.base === assigned.get(c.booking)?.revision);
  const waiting = new Set(current.map((c) => c.booking));
  const first = events.find((e) => waiting.has(e.b.id));
  const change = current.find((c) => c.booking === first?.b.id) || current[0] || pending[0];
  const booking = assigned.get(change.booking);
  if (!booking) return null;
  const diff = changeFields(change, booking)
    .map((f) => [f.label, f.before, "→", f.after].filter(Boolean).join(" "))
    .join(" · ");
  return (
    <section className="notice alert">
      <strong>
        <Icon name="alert" />
        {trn(pending.length, "1 cambio por revisar", "{n} cambios por revisar")}
      </strong>
      <p>
        {titleOf(booking)} · {diff}
      </p>
      {change.base === booking.revision &&
        changeMargins(change, booking).map((m, index) => (
          <p key={index} className={m.worse ? "impact worse" : "impact"}>
            {m.text}
          </p>
        ))}
      <Action action="tab" id="Cambios" className="text-btn" label={tr("Ver cambios por revisar")} />
    </section>
  );
}

function DayPlan({ personal, day, stamp }: { personal: Booking[]; day: string; stamp: string }) {
  const airport = currentTrip().bookings.some(
    (b) =>
      b.private?.attachment ||
      b.private?.documents?.length ||
      (b.travelers.includes(currentTrip().me) && ["flight", "ferry", "train", "cruise"].includes(b.kind))
  );
  return (
    <section className="panel today-journey">
      <div className="section-head">
        <h2>{tr("Mi itinerario")}</h2>
        {airport && <Action action="airport" label={tr("Modo aeropuerto")} className="airport-button" />}
      </div>
      {agenda(personal, day, (rows) => dayRail(rows, day, stamp))}
      <Action action="directory" label={tr("Reservas y billetes")} className="text-btn" />
    </section>
  );
}

export function Today() {
  const { personal, stamp, now, events } = personalSchedule();
  const day = stamp.slice(0, 10);
  const upcoming = new Set(events.map((e) => e.b.id));
  const relevant = personal.filter((b) => {
    const end = b.checkOutDate || b.arriveDate || b.date;
    return upcoming.has(b.id) || end > day || (end === day && (!hourOf(b) || b.kind === "stay"));
  });
  const copy = lastCopy();
  const empty =
    !currentTrip().bookings.length && !currentTrip().planned?.length && me().role !== "viewer" && !copy;
  return (
    <div className="layout today-layout">
      <div className="stack today-next">
        {todayTicket(events[0], stamp, now)}
        <ConnectionPreview events={events} day={day} />
        <PendingChanges relevant={relevant} events={events} />
        <p className="metadata today-clock" data-today-clock={stamp}>
          {todayStatus(stamp)}
        </p>
        {copy?.stale && offlineCard(copy)}
      </div>
      {!empty && <DayPlan personal={personal} day={day} stamp={stamp} />}
      <aside className="stack today-support">
        {todayNotices(relevant)}
        {!empty && !copy?.stale && offlineCard(copy)}
        {peopleCard()}
      </aside>
    </div>
  );
}
