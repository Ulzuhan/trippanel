import { Fragment } from "react";
import { simpleSchedule, ProposalCard } from "./Proposals";
import { type Change, type Booking, type Fields, type ImportEntry } from "./model";
import { tr, trn, TripI18n } from "./i18n";
import * as TripAtlas from "./atlas";
import { reservationfields } from "./corrections";
import {
  shortDate,
  listText,
  spanText,
  receivedStamp,
  hourOf,
  labels,
  titleOf,
  subjectText,
  sourceText,
  bodyText,
  bookingActionName,
  sources,
} from "./format";
import { currentTrip, nameOf, me, dialog, route, workspace } from "./workspace";
import { ensure, api } from "./client";
import { legLabel } from "./legs";
import { button, form } from "./ui";
import { type Editor } from "./forms";
import { modal } from "./dialog";
import * as TripSchedule from "./schedule";
interface ScheduleReview {
  proposal: boolean;
  status: string;
  kind: string;
  schedule: Record<string, string | string[]>;
  service: string;
  title: string;
  reason: string;
  staleProposal: boolean;
  changes: { field: string; original: string[]; current: string[]; edited: string[]; conflict: boolean }[];
  version: number;
}
export function changeFields(c: Change, booking: Booking | undefined, localDates = false) {
  const fieldLabels: Record<string, string | undefined> = {
    date: tr("Fecha"),
    checkIn: tr("Entrada"),
    checkOutDate: tr("Salida del alojamiento"),
    flightNumber: tr("Vuelo"),
    bagDropCloses: tr("Cierre de equipaje"),
    bagDropDate: tr("Fecha del cierre de equipaje"),
    ...TripAtlas.timeLabels(booking?.kind),
  };
  if (c.patch.cancelled)
    return [{ key: "cancelled", label: tr("Estado"), before: tr("Activa"), after: tr("Cancelada") }];
  if (booking && c.id.startsWith("review-"))
    Object.assign(fieldLabels, Object.fromEntries(reservationfields(booking)));
  const show = (value: string) =>
    localDates && /^\d{4}-\d\d-\d\d$/.test(value) ? shortDate(value, true) : value || "—";
  return Object.keys(c.patch)
    .filter((k) => (c.previous[k] ?? "") !== (c.patch[k] ?? ""))
    .map((k) => {
      const display = (fields: Fields) =>
        k === "bagDropDate" && !fields[k] && fields.bagDropCloses
          ? tr("Día de salida")
          : (k === "checkIn" || k === "depart") && !fields[k]
            ? tr("Hora pendiente")
            : show(fields[k]);
      return { key: k, label: fieldLabels[k] || "", before: display(c.previous), after: display(c.patch) };
    });
}
export function changeDiff(c: Change, booking: Booking | undefined) {
  return changeFields(c, booking)
    .map((f) => `${f.label ? f.label + " " : ""}${f.before} → ${f.after}`)
    .join(" · ");
}
// Cada fila se lee de corrido («Salida 15:40 → 23:30»): las columnas se alinean con anchos fijos.
export function changeTable(c: Change, booking: Booking | undefined, heads: string[], done: boolean) {
  const fields = changeFields(c, booking);
  if (!fields.length) return "";
  const tight = (value: string) => (/^\d\d:\d\d$/.test(value) ? " tight" : "");
  return (
    <div className={`diff${done ? " done" : ""}`} role="table" aria-label={tr("Qué cambia")}>
      <div className="diff-head" role="row">
        <span className="k" role="cell"></span>{" "}
        <span className="v" role="columnheader">
          {heads[0]}
        </span>{" "}
        <i aria-hidden="true"></i>{" "}
        <span className="v" role="columnheader">
          {heads[1]}
        </span>
      </div>
      {fields.map((f) => (
        <div key={f.label} role="row">
          <span className="k" role="rowheader">
            {f.label}
          </span>{" "}
          <span className={`v was${tight(f.before)}`} role="cell">
            {f.before}
          </span>{" "}
          <i aria-hidden="true">→</i>{" "}
          <span className={`v now${tight(f.after)}`} role="cell">
            {f.after}
          </span>
        </div>
      ))}
    </div>
  );
}
export function changeReach(c: Change, booking: Booking | undefined, applied: boolean, open: boolean) {
  if (!booking || c.kind === "duplicate") return "";
  const group = booking.travelers.length > 1 && booking.travelers.length === currentTrip().members.length;
  const who = group ? tr("todo el grupo") : listText(booking.travelers.map(nameOf));
  if (!Object.keys(c.patch).length || (!open && !applied)) return tr("Reserva de {who}.", { who });
  let text = applied ? tr("Cambió para {who}.", { who }) : tr("Cambia para {who}.", { who });
  const byHour = "depart" in c.patch;
  if (open && (byHour || "date" in c.patch) && booking.depart) {
    const others = [
      ...new Set(
        currentTrip()
          .bookings.filter(
            (b) =>
              b.id !== booking.id &&
              b.kind === booking.kind &&
              b.from === booking.from &&
              b.to === booking.to &&
              b.date === booking.date &&
              b.depart === booking.depart
          )
          .flatMap((b) => b.travelers)
          .filter((id) => !booking.travelers.includes(id))
      ),
    ].map(nameOf);
    if (others.length) {
      const values = { people: listText(others), time: booking.depart, date: shortDate(booking.date) };
      text +=
        " " +
        (others.length > 1
          ? byHour
            ? tr("{people} siguen en la salida de las {time} con otra reserva.", values)
            : tr("{people} siguen en la salida del {date} con otra reserva.", values)
          : byHour
            ? tr("{people} sigue en la salida de las {time} con otra reserva.", values)
            : tr("{people} sigue en la salida del {date} con otra reserva.", values));
    }
  }
  return text;
}
// La diferencia en UTC también cubre cierres la noche anterior y cambios de reloj.
export function changeMargins(c: Change, booking: Booking | undefined): { worse?: boolean; text: string }[] {
  if (!booking) return [];
  const after = { ...booking, ...c.patch };
  return (currentTrip().connections || []).flatMap((link) => {
    const leaves = link.departing === booking.id;
    if (!leaves && link.arriving !== booking.id) return [];
    const departing = ensure(currentTrip().bookings.find((b) => b.id === link.departing));
    const place = departing.from;
    if (c.patch.cancelled) {
      return [{ worse: true, text: tr("Si retiras este tramo, revisa la conexión en {place}.", { place }) }];
    }
    const points = leaves
      ? ["from", "departureTerminal", "departurePier"]
      : ["to", "arrivalTerminal", "arrivalPier"];
    if (points.some((key) => key in c.patch)) {
      return [{ text: tr("Cambia el punto de conexión en {place}. Vuelve a estimar el traslado.", { place }) }];
    }
    if ("date" in c.patch || "arriveDate" in c.patch) {
      return [{ text: tr("Cambia de día: tu conexión en {place} se recalcula al aprobar.", { place }) }];
    }
    const outbound = leaves ? after : departing;
    if (outbound.kind === "flight" && !outbound.bagDropCloses)
      return [{ text: tr("Cierre de equipaje pendiente") }];
    const milestone = (b: Booking) => (leaves ? (b.bagDropCloses ? "bagDropCloses" : "depart") : "arrive");
    const was = currentTrip().bookingInstants?.[booking.id]?.[milestone(booking)];
    const now = currentTrip().proposalInstants?.[c.id]?.[milestone(after)];
    if (was == null || was === now) return [];
    if (now == null)
      return [
        { text: tr("Falta una hora para calcular el margen en {place}. Confírmala con el operador.", { place }) },
      ];
    const gross = link.gross + (leaves ? now - was : was - now) / 60;
    if (gross > 1440) return [];
    if (gross < 0) {
      const values = { place, time: spanText(-gross) };
      return [
        {
          worse: true,
          text: (leaves ? after : departing).bagDropCloses
            ? tr("Llegarías {time} después del cierre de equipaje en {place}. Consulta alternativas.", values)
            : tr("Llegarías {time} después de la salida en {place}. Consulta alternativas.", values),
        },
      ];
    }
    const risk = gross === 0 || (link.maximum != null && gross <= link.maximum);
    const next =
      gross === 0
        ? tr("Sin margen para el traslado. Consulta alternativas.")
        : link.maximum == null
          ? tr("Falta descontar el traslado. Comprueba la ruta.")
          : link.minimum != null && gross < link.minimum
            ? tr("El traslado requiere al menos {minutes} min. Consulta alternativas.", { minutes: link.minimum })
            : risk
              ? tr("El traslado puede tardar hasta {minutes} min. Revisa la ruta.", { minutes: link.maximum })
              : tr("Tras el traslado quedarían al menos {time} según la estimación.", {
                  time: spanText(gross - link.maximum),
                });
    const margin = { place, from: spanText(link.gross), to: spanText(gross) };
    const delta =
      link.gross < 0
        ? tr("Con este cambio tendrías {time} en {place} antes de descontar el traslado.", {
            place,
            time: spanText(gross),
          })
        : gross < link.gross
          ? tr("Tu margen en {place} baja de {from} a {to}.", margin)
          : tr("Tu margen en {place} sube de {from} a {to}.", margin);
    const shortfall =
      link.minimum != null && gross < link.minimum
        ? link.minimum === link.maximum
          ? trn(link.minimum - gross, "Faltaría 1 min.", "Faltarían {n} min.")
          : tr("Faltarían entre {low} y {high} min.", {
              low: link.minimum - gross,
              high: (link.maximum ?? link.minimum) - gross,
            })
        : "";
    return [
      {
        worse: risk || gross < link.gross,
        text: [delta, shortfall, next].filter(Boolean).join(" "),
      },
    ];
  });
}
const marginLines = (c: Change, booking: Booking | undefined) =>
  changeMargins(c, booking).map((m) => (
    <p key={m.text} className={`impact${m.worse ? " worse" : ""}`}>
      {m.text}
    </p>
  ));
export function changeCard(c: Change, allowApproval = true, contextual = false) {
  const booking =
    currentTrip().bookings.find((b) => b.id === c.booking) ||
    currentTrip().cancelled?.find((b) => b.id === c.booking);
  const closed = c.status === "declined" || c.status === "closed";
  const applied = c.status === "applied";
  const stale = booking && c.base !== booking.revision && !applied;
  const historical = applied && booking && c.base + 1 < booking.revision;
  const open = booking && c.kind === "proposal" && c.status === "pending" && !stale;
  if (contextual && open && booking && simpleSchedule(c)) {
    return <ProposalCard key={c.id} b={booking} c={c} />;
  }
  const canApprove = allowApproval && open && me().role === "reviewer";
  const conflict =
    allowApproval && c.kind === "conflict" && c.status === "recorded" && booking && !stale && !booking.cancelled;
  const heads = applied
    ? [tr("Antes"), historical ? tr("Confirmado entonces") : tr("Ahora")]
    : [stale ? tr("Al proponerlo") : tr("Vigente"), tr("Propuesto")];
  // En la ficha de la reserva el cambio va en una línea: la ficha ya enseña los valores
  // vigentes y los viajeros.
  const line = allowApproval ? "" : changeDiff(c, booking);
  const table = allowApproval ? changeTable(c, booking, heads, applied) : line && <p className="diff">{line}</p>;
  const reach = allowApproval ? changeReach(c, booking, applied, Boolean(open)) : "";
  const stamp = receivedStamp(c.received);
  const service =
    allowApproval && (open || conflict)
      ? [
          legLabel(booking),
          booking.flightNumber || booking.trainNumber || booking.ship,
          shortDate(booking.date, true),
          hourOf(booking) || tr("Hora pendiente"),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  const next = conflict
    ? tr("Contrasta el aviso con el billete antes de corregir la reserva.")
    : allowApproval && open && !canApprove
      ? tr("Pendiente de aprobación por una persona con permiso de revisión.")
      : canApprove && c.patch.cancelled
        ? tr("Solo se retirará de TripPanel. El proveedor conservará la reserva.")
        : canApprove
          ? tr("La aprobación actualiza TripPanel. La reserva con el proveedor sigue igual.")
          : "";
  return (
    <article
      key={c.id}
      id={contextual ? "proposal-" + c.id : undefined}
      tabIndex={contextual ? -1 : undefined}
      className={`change${open ? " pending" : ""}`}
    >
      <div className="card-top">
        <span
          className={`pill ${
            closed
              ? "gray"
              : applied
                ? ""
                : c.kind === "duplicate"
                  ? "gray"
                  : c.kind === "offer"
                    ? "line"
                    : c.kind === "conflict" || stale
                      ? "red"
                      : "amber"
          }`}
        >
          {c.status === "declined"
            ? tr("Rechazada")
            : closed
              ? tr("Cerrada")
              : applied
                ? c.patch.cancelled
                  ? tr("Cancelada en TripPanel")
                  : historical
                    ? tr("Versión anterior")
                    : tr("Confirmado")
                : stale && c.kind === "proposal"
                  ? tr("Requiere nueva revisión")
                  : labels[c.kind]}
        </span>
        <small>{stamp}</small>
      </div>
      <h3>{contextual && booking ? titleOf(booking) : subjectText(c.subject)}</h3>
      <small>
        {contextual && booking
          ? subjectText(c.subject)
          : booking
            ? titleOf(booking)
            : tr("Reserva por identificar")}
        {service ? " · " + service : ""} · {sourceText(c.source)}
      </small>
      {table}
      {reach ? <p className="reach">{reach}</p> : ""}
      {open ? marginLines(c, booking) : ""}
      {next ? <p className="decision-note">{next}</p> : ""}
      <details>
        <summary id={contextual ? "change-source-" + c.id : undefined}>{tr("Ver fuente")}</summary>
        <p>{bodyText(c.body)}</p>
        {c.receipt ? button("mail-receipt", tr("Abrir mi correo original"), "", c.receipt) : ""}
      </details>
      {conflict ? (
        <>
          {button("detail", tr("Ver reserva"), "", booking.id, {
            name: bookingActionName(titleOf(booking), booking.date),
          })}
          {me().role === "reviewer"
            ? button("resolve-conflict", tr("Cerrar sin cambiar la reserva"), "text-btn", c.id)
            : ""}
        </>
      ) : (
        ""
      )}
      {c.status === "closed" && c.actor ? (
        <small>{tr("Revisada por {name}. La reserva se mantuvo.", { name: nameOf(c.actor) })}</small>
      ) : (
        ""
      )}
      {applied ? (
        <small>
          {c.automatic
            ? tr("Aplicado por la regla de {name}", { name: nameOf(c.actor) })
            : tr("Aprobado por {name}", { name: nameOf(c.actor) })}
          {!historical && currentTrip().notices.includes(c.id) ? " · " + tr("Aviso para ti") : ""}
        </small>
      ) : (
        ""
      )}
      {contextual &&
        c.revisit &&
        me().role === "reviewer" &&
        button(
          "consider-" + c.revisit,
          c.revisit === "undo" ? tr("Deshacer cambio") : tr("Reabrir propuesta"),
          "text-btn",
          c.id,
          { symbol: "undo" },
        )}
      {canApprove ? (
        <div className="actions decision-actions">
          {c.patch.cancelled
            ? button("review-cancellation", tr("Revisar cancelación"), "primary", c.id)
            : button("approve", tr("Aprobar cambio"), "primary", c.id)}
          {button("decline", tr("Rechazar propuesta"), "text-btn", c.id)}
        </div>
      ) : (
        ""
      )}
    </article>
  );
}
export async function reviewSchedule(patch: unknown) {
  const source = dialog.querySelector<Editor>("form"),
    tripId = currentTrip().id;
  const review = await api<ScheduleReview>(route("/proposals/review"), { patch });
  if (workspace.trip?.id !== tripId || !dialog.open || !source?.isConnected) return;
  if (review.proposal) {
    const status =
      review.status === "applied"
        ? tr("Esta propuesta ya está aprobada.")
        : review.status === "closed"
          ? tr("Propuesta cerrada.")
          : tr("Esta propuesta ya está pendiente de aprobación.");
    modal(tr("Revisar horario"), <p>{status}</p>);
    return;
  }
  const labels = TripSchedule.labels(review.kind);
  const show = (value: string | string[]) => TripSchedule.describe(value);
  const current = Object.entries<string | string[]>(review.schedule).map(([key, value]) => (
    <Fragment key={key}>
      <dt>{labels[key]}</dt>
      <dd>{show(value)}</dd>
    </Fragment>
  ));
  const details = (
    <>
      <h3>{[review.service, review.title].filter(Boolean).join(" · ")}</h3>
      <h4>{tr("Horario vigente")}</h4>
      <dl>{current}</dl>
      <p>
        {tr("Motivo")} · {review.reason}
      </p>
      {review.staleProposal ? <p>{tr("Una propuesta anterior de este archivo quedó desactualizada.")}</p> : ""}
    </>
  );
  const rows = review.changes.map(
    (c: { field: string; original: string[]; current: string[]; edited: string[]; conflict: boolean }) => (
      <fieldset key={c.field} className="full">
        <legend>{labels[c.field]}</legend>
        <p>
          {tr("En la copia original")} · {show(c.original)}
        </p>
        <p>
          {tr("En el viaje")} · {show(c.current)}
        </p>
        <p>
          {tr("Propuesto en el archivo")} · {show(c.edited)}
        </p>
        {c.conflict ? (
          <label>
            {tr("Elegir valor de {field}", { field: labels[c.field] })}
            <select name={c.field} required>
              <option value="">{tr("Elige qué conservar")}</option>
              <option value="trip">{tr("Mantener el del viaje")}</option>
              <option value="file">{tr("Proponer el del archivo")}</option>
            </select>
          </label>
        ) : (
          ""
        )}
      </fieldset>
    )
  );
  modal(
    tr("Revisar horario"),
    <>
      {details}
      {rows.length ? (
        form(
          "schedule-submit",
          <>
            {rows}
            <p>{tr("Los horarios y avisos se actualizarán cuando se apruebe la propuesta.")}</p>
          </>,
          tr("Guardar propuesta revisada")
        )
      ) : (
        <p>{tr("El viaje ya contiene el horario del archivo.")}</p>
      )}
    </>
  );
  const editor = dialog.querySelector<Editor>("form");
  if (editor) editor.scheduleReview = { patch, version: review.version };
}
export function pendingRows(entries: ImportEntry[]) {
  return entries.map((d) => {
    const received = new Date(d.created * 1000).toLocaleString(TripI18n.locale(), {
      timeZone: currentTrip().timezone,
      dateStyle: "medium",
      timeStyle: "short",
    });
    const pasted = ["paste", "csv", "ics"].includes(d.ext);
    return (
      <div key={d.id} className="row">
        <span>
          {d.label || sources[d.ext] || d.ext.toUpperCase()} · {received}
        </span>
        {button(pasted ? "review-paste" : "review-import", tr("Revisar"), "", d.id)}
      </div>
    );
  });
}
export function reviewQueue() {
  const proposals = currentTrip().changes.filter((c) => c.kind === "proposal" && c.status === "pending");
  const revisions = new Map(currentTrip().bookings.map((b) => [b.id, b.revision]));
  const conflicts = currentTrip().changes.filter(
    (c) => c.kind === "conflict" && c.status === "recorded" && c.booking && revisions.get(c.booking) === c.base
  );
  const mail = currentTrip().pendingMail || [];
  const total = proposals.length + conflicts.length + mail.length + (currentTrip().imports || []).length;
  return { proposals, conflicts, mail, total, more: currentTrip().moreMail || currentTrip().moreImports };
}
