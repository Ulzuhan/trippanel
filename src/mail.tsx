import { useState, useRef } from "react";
import { type Mail, type MailHeader, type Booking, type Imap, type Fields } from "./model";
import { sources, shortDate, hourOf, titleOf, listText, receivedStamp } from "./format";
import { nameOf, currentTrip, dialog, workspace, route } from "./workspace";
import { legLabel } from "./legs";
import { tr, trn, TripI18n } from "./i18n";
import { ensure, api, asError } from "./client";
import { button, form, control, Icon, Action } from "./ui";
import { modal, dialogState, useDialogData } from "./dialog";
import { Inbox, deliveryLabel, MailState, stageLabel, latestHeaders } from "./Inbox";
import { isAlert, mailHeadcounts } from "./mailFilters";
import { changeFields, changeMargins, changeReach } from "./review";
import { refresh } from "./navigation";
import { type Editor } from "./forms";
import { renderInto } from "./dom";
function mailComparison(receipt: Mail, booking: Booking | undefined) {
  if (!booking?.private) return "";
  const reference = [
    sources[booking.source],
    nameOf(booking.contributor),
    legLabel(booking),
    shortDate(booking.date, true),
    hourOf(booking) || tr("Hora pendiente"),
    booking.flightNumber || booking.trainNumber,
  ];
  const counts = mailHeadcounts(receipt);
  const people = booking.travelers.length;
  const seats = Number(booking.private.partySize) || 0;
  const discrepancy = counts.some((n) => Number(n) !== (seats || people));
  return (
    <section className={`notice${discrepancy ? " alert" : ""}`}>
      <h3>
        {tr("En la agenda")} · {titleOf(booking)}
      </h3>
      <p>{reference.filter(Boolean).join(" · ")}</p>
      <p>
        {tr("Viajeros")} · {listText(booking.travelers.map(nameOf))}
      </p>
      {seats ? <p>{tr("Plazas en la reserva · {n}", { n: seats })}</p> : ""}
      {discrepancy ? (
        <>
          <p>
            {tr("Viajeros asignados · {actual}. Personas indicadas en el correo · {reported}.", {
              actual: people,
              reported: listText(counts),
            })}
          </p>
          <p>{tr("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.")}</p>
        </>
      ) : (
        ""
      )}
    </section>
  );
}
function PrivateComparison({ receipt, counts }: { receipt: Mail; counts: string[] }) {
  const [headers, setHeaders] = useState<MailHeader[]>([]);
  const [other, setOther] = useState<MailHeader>();
  const [status, setStatus] = useState("");
  const [compared, setCompared] = useState<string[]>([]);
  const version = useRef(0);
  const tripId = currentTrip().id;
  const valid = (panel: HTMLDetailsElement, request: number) =>
    version.current === request &&
    panel.isConnected &&
    panel.open &&
    dialog.open &&
    workspace.trip?.id === tripId;
  const reset = () => {
    setOther(undefined);
    setCompared([]);
    setStatus("");
    return ++version.current;
  };
  async function toggle(panel: HTMLDetailsElement) {
    const request = reset();
    setHeaders([]);
    if (!valid(panel, request)) return;
    setStatus(tr("Cargando correos…"));
    try {
      const { receipts } = await api<{ receipts: MailHeader[] }>(route("/mail"));
      if (!valid(panel, request)) return;
      const candidates = receipts.filter(
        (mail) => mail.id !== receipt.id && mail.state !== "discarded" && !isAlert(mail),
      );
      setHeaders(candidates);
      setStatus(candidates.length ? "" : tr("No hay otro correo de reserva en tu bandeja de este viaje."));
    } catch (cause) {
      if (valid(panel, request)) setStatus(asError(cause).message);
    }
  }
  async function select(input: HTMLSelectElement) {
    const panel = ensure(input.closest("details"));
    const request = reset();
    const next = headers.find((mail) => mail.id === input.value);
    if (!next || !valid(panel, request)) return;
    setOther(next);
    setStatus(tr("Cargando correos…"));
    try {
      // Only open a second original on request. Retain just the comparison.
      const message = await api<Mail>(route("/mail/" + next.id));
      if (!valid(panel, request)) return;
      const numbers = mailHeadcounts(message);
      setCompared(numbers);
      setStatus(
        numbers.length
          ? counts.join() === numbers.join()
            ? tr("Ambos correos indican la misma cantidad.")
            : tr("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.")
          : tr("El otro correo no indica una cantidad que podamos comparar."),
      );
    } catch (cause) {
      if (valid(panel, request)) setStatus(asError(cause).message);
    }
  }
  const source = (item: MailHeader, numbers: string[]) => (
    <div className="tp-count">
      <span dir="auto">{item.subject || tr("Correo sin asunto")}</span>
      <strong>{listText(numbers)}</strong>
      <small>{numbers.length === 1 && numbers[0] === "1" ? tr("Persona") : tr("Personas")}</small>
    </div>
  );
  return (
    <details data-private-counts="" onToggle={(e) => void toggle(e.currentTarget)}>
      <summary>{tr("Comparar viajeros con otro correo")}</summary>
      {headers.length > 0 && (
        <label>
          {tr("Otro correo de este viaje")}
          <select value={other?.id || ""} onChange={(e) => void select(e.currentTarget)}>
            <option value="">{tr("Elige un correo")}</option>
            {headers.map((mail) => (
              <option value={mail.id} key={mail.id}>
                {[
                  mail.subject || tr("Correo sin asunto"),
                  receivedStamp(mail.received),
                  stageLabel(mail),
                ].join(" · ")}
              </option>
            ))}
          </select>
        </label>
      )}
      <div role="status" aria-atomic="true">
        {other && compared.length > 0 && (
          <div className="tp-counts">
            {source(receipt, counts)}
            {source(other, compared)}
          </div>
        )}
        {status && <p>{status}</p>}
      </div>
    </details>
  );
}
// A delayed request must never reopen private mail after leaving a trip,
// closing the dialog or opening a different source.
function activeMailView() {
  const trip = currentTrip().id,
    generation = workspace.loadGeneration;
  const before = dialog.firstElementChild,
    opened = dialog.open;
  return () =>
    workspace.trip?.id === trip &&
    generation === workspace.loadGeneration &&
    dialog.open === opened &&
    before === dialog.firstElementChild;
}

export async function mailDialog() {
  const active = activeMailView();
  const initial = dialog.open ? dialogState().inbox : undefined;
  const inbox = await api<{ receipts: MailHeader[]; imap: Imap; available: boolean; address: string }>(
    route("/mail"),
  );
  if (!active()) return;
  const hasImap = inbox.imap?.host || inbox.imap?.source;
  modal(
    tr("Bandeja de correo"),
    <div className="tp-inbox">
      <div className="tp-mail-actions">
        <details className="tp-add-mail" open={!inbox.receipts.length}>
          <summary>
            <Icon name="plus" />
            {tr("Importar correo EML")}
          </summary>
          {form(
            "mail-upload",
            <>
              <label>
                {tr("Correo en formato EML (hasta 4 MiB)")}
                <input
                  type="file"
                  name="file"
                  accept=".eml,message/rfc822"
                  required
                  onChange={(e) => {
                    const d = e.currentTarget.closest("details");
                    if (d) d.open = true;
                  }}
                />
              </label>
              <label>
                {tr("Guardar como")}
                <select name="alert">
                  <option value="">{tr("Correo de reserva")}</option>
                  <option value="price-alert">{tr("Alerta personal de precio")}</option>
                  <option value="seat-alert">{tr("Alerta personal de asiento")}</option>
                </select>
              </label>
            </>,
            tr("Importar correo"),
          )}
        </details>
        {hasImap && button("imap", tr("Carpeta de correo"))}
        {inbox.available && (
          <details className="tp-forward-mail">
            <summary>
              <Icon name="settings" />
              {tr("Reenvío")}
            </summary>
            {inbox.address ? (
              <>
                <label>
                  {tr("Dirección personal de este viaje")}
                  <input defaultValue={inbox.address} readOnly />
                </label>
                {button("mail-revoke", tr("Revocar dirección"))}
              </>
            ) : (
              button("mail-enable", tr("Crear dirección de reenvío"))
            )}
          </details>
        )}
      </div>
      <Inbox
        items={inbox.receipts}
        initial={initial}
        remember={(p) => {
          dialogState().inbox = p;
        }}
      />
    </div>,
  );
  if (initial?.focus) {
    const row = [...dialog.querySelectorAll<HTMLButtonElement>(".tp-mail-open")].find(
      (el) => el.dataset.id === initial.focus,
    );
    dialog.scrollTop = initial.scroll || 0;
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    } else dialog.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  }
}
function renderImap(settings: Imap) {
  const source = settings.source;
  const back = button("mail", tr("Volver a la bandeja"));
  if (!source) {
    modal(
      tr("Conectar una carpeta de correo"),
      <>
        <p>
          {tr(
            "Proveedor de esta instalación: {host}. TripPanel leerá los mensajes existentes y los nuevos de la carpeta que elijas. Puedes crear una carpeta para este viaje y mover allí tus confirmaciones.",
            { host: settings.host },
          )}
        </p>
        {form(
          "imap-connect",
          <>
            {control("username", tr("Usuario del buzón"), "text", "", true, {
              autoComplete: "off",
              maxLength: 254,
            })}
            {control("password", tr("Contraseña de aplicación del buzón"), "password", "", true, {
              autoComplete: "new-password",
              maxLength: 1024,
            })}
            {control("folder", tr("Nombre de la carpeta"), "text", "", true, { maxLength: 255 })}
            <label className="check full">
              <input type="checkbox" name="automatic" /> {tr("Leer automáticamente cada 15 minutos")}
            </label>
            <p className="full muted">
              {tr(
                "La contraseña se guarda cifrada. La lectura conserva los mensajes y sus marcas en tu buzón.",
              )}
            </p>
          </>,
          tr("Conectar carpeta"),
        )}
        {back}
      </>,
    );
    return;
  }
  const status: Fields = {
    "": tr("Lista para la primera lectura."),
    ok: tr("Lectura al día."),
    more: tr("Quedan correos por leer."),
  };
  const stamp = source.checked ? new Date(source.checked * 1000).toLocaleString(TripI18n.locale()) : "";
  modal(
    tr("Carpeta de correo"),
    <>
      <p>
        <strong>{source.folder}</strong> · {source.username}
      </p>
      <p>
        {source.available
          ? (status[source.status] ?? source.status)
          : tr("El proveedor de esta conexión ya no está disponible.")}
      </p>
      {stamp ? (
        <p>
          {tr("Última lectura: {time} · Procesados: {processed} · Omitidos: {skipped}", {
            time: stamp,
            processed: source.processed,
            skipped: source.skipped,
          })}
        </p>
      ) : (
        ""
      )}
      {source.issue ? <p>{tr("Último correo omitido: {issue}", { issue: source.issue })}</p> : ""}
      <p>
        {source.automatic
          ? tr("Lectura automática: cada 15 minutos.")
          : tr("Lectura automática: desactivada.")}
      </p>
      <div className="actions">
        {source.available ? (
          <>
            {button(
              "imap-sync",
              source.status === "more" ? tr("Continuar lectura") : tr("Leer ahora"),
              "primary",
              source.id,
            )}
            {button(
              source.automatic ? "imap-stop" : "imap-start",
              source.automatic ? tr("Desactivar lectura automática") : tr("Activar lectura automática"),
              "",
              source.id,
            )}
          </>
        ) : (
          ""
        )}
        {button("imap-disconnect", tr("Desconectar carpeta"), "", source.id)}
      </div>
      {back}
    </>,
  );
}
export async function changeImap(data?: Record<string, unknown>) {
  const header = dialog.querySelector<HTMLElement>("header");
  const settings = await api<Imap>(route("/mail/imap"), data);
  if (data?.action === "sync") await refresh();
  if (header?.isConnected && dialog.open) {
    if (data?.action === "disconnect") return mailDialog();
    renderImap(settings);
  }
}
function MailImpact({ r: initial, repeated }: { r: Mail; repeated: boolean }) {
  const r = useDialogData<MailHeader>(initial, async (active) => {
    const fresh = (await latestHeaders()).find((mail) => mail.id === initial.id);
    if (!fresh || !active()) return initial;
    // A second tab can finish or discard a draft. Remove the stale form
    // and, in particular, any original that is no longer retained.
    if (
      fresh.state !== initial.state &&
      (["review", "ambiguous"].includes(initial.state) || fresh.state === "discarded")
    )
      await mailReceiptDialog(fresh.id, active);
    return fresh;
  });
  const trip = currentTrip();
  const change = trip.changes.find((c) => c.id === r.change_id);
  const booking = trip.bookings.find((b) => b.id === r.booking && b.private);
  const pending = !!(
    r.state === "proposal" &&
    !r.historical &&
    change &&
    booking &&
    change.status === "pending" &&
    change.base === booking.revision
  );
  const beforeAfter = pending ? changeFields(change!, booking, true) : [];
  const margins = pending ? changeMargins(change!, booking) : [];
  const bridge =
    change && !r.historical && (pending || (r.state === "conflict" && change.status === "recorded"));
  return (
    <>
      <div className="tp-receipt-top">
        <div className="tp-mail-facts">
          <MailState item={r} />
          <span>
            {deliveryLabel(r.origin)} · {receivedStamp(r.received)}
          </span>
        </div>
        {r.state === "discarded" && repeated && (
          <p role="status">{tr("Este correo ya se había descartado. El contenido sigue eliminado.")}</p>
        )}
        {r.state !== "discarded" && !!(r.repeats || repeated) && (
          <div className="tp-mail-copy" role="status">
            <Icon name="copy" />
            <span>
              <strong>
                {repeated
                  ? tr("Este correo ya estaba en tu bandeja.")
                  : trn(r.repeats || 0, "1 repetición", "{n} repeticiones")}
              </strong>
              {r.lastReceived && (
                <small>
                  {tr("Última recepción · {source} · {date}", {
                    source: deliveryLabel(r.lastOrigin),
                    date: receivedStamp(r.lastReceived),
                  })}
                </small>
              )}
              <small>{tr("Se conserva una sola copia. No se ha creado otra propuesta.")}</small>
            </span>
          </div>
        )}
        {!!r.related && (
          <p>
            {trn(
              r.related,
              "Otro correo tuyo coincide con este cambio. Se conservan los dos originales.",
              "Otros {n} correos tuyos coinciden con este cambio. Se conservan los originales.",
            )}
          </p>
        )}
        {pending && (
          <div className="tp-receipt-plan">
            <strong>{tr("Propuesta pendiente")}</strong>
            {beforeAfter.map((f) => (
              <p key={f.key}>
                <span>{f.label}</span> <b>{f.before}</b> → <b>{f.after}</b>
              </p>
            ))}
            <p>{changeReach(change!, booking, false, true)}</p>
            {margins.map((m) => (
              <p key={m.text} className={m.worse ? "tp-mail-warn" : ""}>
                {m.text}
              </p>
            ))}
            <p>{tr("El horario y el calendario siguen igual. Solo se avisa al confirmar.")}</p>
          </div>
        )}
        {bridge && (
          <Action
            action="review-schedule"
            id={change.id}
            className="primary"
            label={tr("Ver en Cambios")}
            symbol="arrow"
          />
        )}
        {r.historical ? (
          <p>{tr("La reserva ya tiene otra versión. Consulta el horario vigente antes de viajar.")}</p>
        ) : null}
        {isAlert(r) && <p>{tr("Esta alerta es personal. No modifica la reserva.")}</p>}
        {r.state === "ambiguous" && (
          <p>
            {tr("No hemos podido identificar una única reserva. Comprueba el original antes de vincularlo.")}
          </p>
        )}
      </div>
      {booking && (
        <div className="full" role="status" aria-atomic="true" data-mail-comparison="">
          {mailComparison(initial, booking)}
        </div>
      )}
    </>
  );
}
export async function mailReceiptDialog(id: string, isCurrent = () => true, repeated = false) {
  const active = activeMailView();
  const position = dialog.open ? dialogState().inbox : undefined;
  const r = await api<Mail & { files: { idx: number; name: string }[] }>(route("/mail/" + id));
  if (!active() || !isCurrent()) return false;
  const open = ["review", "ambiguous"].includes(r.state);
  const hidden = <input type="hidden" name="id" defaultValue={id} />;
  const files = r.files.map((f: { idx: number; name: string }) => (
    <p key={f.idx}>
      <a href={route(`/mail/${id}/files/${f.idx}`)}>{f.name}</a>
    </p>
  ));
  const choices = currentTrip()
    .bookings.filter((b) => b.private)
    .map((b) => (
      <option key={b.id} value={b.id}>
        {[titleOf(b), legLabel(b), b.date, hourOf(b), b.flightNumber || b.trainNumber, b.private?.locator]
          .filter(Boolean)
          .join(" · ")}
      </option>
    ));
  const select = r.files.length ? (
    <label>
      {tr("Fuente para la reserva")}
      <select name="fileIndex">
        <option value="">{tr("Solo texto del correo")}</option>
        {r.files.map((f: { idx: number; name: string }) => (
          <option key={f.idx} value={f.idx}>
            {f.name}
          </option>
        ))}
      </select>
    </label>
  ) : (
    ""
  );
  const comparison = <div className="full" role="status" aria-atomic="true" data-mail-comparison="" />;
  const counts = mailHeadcounts(r);
  const compare =
    counts.length && !["price-alert", "seat-alert"].includes(r.state) ? (
      <PrivateComparison receipt={r} counts={counts} />
    ) : (
      ""
    );
  const review = open ? (
    <>
      {form(
        "mail-draft",
        <>
          {hidden}
          {select}
        </>,
        tr("Preparar reserva nueva"),
      )}
      {choices.length
        ? form(
            "mail-link",
            <>
              {hidden}
              <label className="full">
                {tr("Reserva existente")}
                <select name="booking" required>
                  <option value="">{tr("Elige una reserva")}</option>
                  {choices}
                </select>
              </label>
              {comparison}
            </>,
            tr("Vincular a esta reserva"),
          )
        : ""}
    </>
  ) : (
    ""
  );
  modal(
    r.subject || tr("Correo sin asunto"),
    <>
      <MailImpact r={r} repeated={repeated} />
      {r.sender ? (
        <p>
          {r.sender} ·{" "}
          {r.verified ? tr("Verificado por el servidor de correo") : tr("Remitente sin verificar")}
        </p>
      ) : (
        ""
      )}
      {r.body && (
        <details className="tp-mail-evidence" open={r.body.length < 550}>
          <summary>{tr("Mensaje original")}</summary>
          <section className="evidence">
            <pre dir="auto">{r.body}</pre>
          </section>
        </details>
      )}
      {files.length > 0 && <div className="tp-mail-files">{files}</div>}
      {compare}
      {review}
      {open || ["price-alert", "seat-alert"].includes(r.state)
        ? button("mail-discard", tr("Descartar correo"), "text-btn", id)
        : ""}
      {[...currentTrip().bookings, ...(currentTrip().cancelled || [])].some((b) => b.id === r.booking)
        ? button("detail", r.state === "cancelled" ? tr("Ver historial") : tr("Ver reserva"), "", r.booking)
        : ""}
      {button("mail", tr("Volver a la bandeja"))}
    </>,
  );
  if (position) dialogState().inbox = position;
  const link = dialog.querySelector<Editor>('[data-form="mail-link"] select');
  link?.addEventListener("change", () => {
    renderInto(
      ensure(dialog.querySelector<HTMLElement>("[data-mail-comparison]")),
      mailComparison(
        r,
        currentTrip().bookings.find((b) => b.id === link.value),
      ),
    );
  });
  return true;
}
export async function mailRuleDialog(id: string) {
  const { sender } = await api<{ sender: string }>(route("/mail-rule/" + id));
  modal(
    tr("Regla de correo"),
    <>
      <p>
        {tr(
          "Esta regla permite aplicar una reprogramación cuando el servidor de correo verifica al proveedor y coinciden el localizador, la fecha, el vuelo y la hora anterior. Deja el remitente vacío para desactivarla.",
        )}
      </p>
      {form(
        "mail-rule",
        <>
          <input type="hidden" name="id" defaultValue={id} />
          {control("sender", tr("Remitente autorizado"), "email", sender)}
        </>,
        tr("Guardar regla"),
      )}
    </>,
  );
}
