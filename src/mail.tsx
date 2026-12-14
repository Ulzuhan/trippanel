import { type Mail, type Booking, type Imap, type Fields } from "./model";
import { sources, shortDate, hourOf, titleOf, listText, receivedStamp, mailStates } from "./format";
import { nameOf, currentTrip, dialog, workspace, route } from "./workspace";
import { legLabel } from "./legs";
import { tr, TripI18n } from "./i18n";
import { ensure, api, asError } from "./client";
import { button, form, control } from "./ui";
import { modal } from "./dialog";
import { refresh } from "./navigation";
import { type Editor } from "./forms";
import { renderInto } from "./dom";
function mailHeadcounts(receipt: Mail) {
  // Compara solo cantidades explícitas de esta fuente privada. No deduce quién viaja.
  const text = receipt.subject + "\n" + receipt.body;
  const counts = new Set<number>();
  const headcount =
    /^(?:(?:número de|n[º°.] de|number of|total de|total)\s+)?(?:viajeros|pasajeros|ocupantes|huéspedes|personas|passengers|guests|travell?ers)\s*[:=]\s*([1-9]\d{0,2})$/iu;
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(headcount);
    if (match) counts.add(Number(match[1]));
  }
  return [...counts].sort((a, b) => a - b).map(String);
}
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
  const seats = booking.private.partySize;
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
function comparePrivateMail(panel: HTMLDetailsElement, receipt: Mail, counts: ReturnType<typeof mailHeadcounts>) {
  const tripId = currentTrip().id;
  const current = () => dialog.open && panel.isConnected && panel.open && workspace.trip?.id === tripId;
  const output = ensure(panel.querySelector<HTMLElement>('[role="status"]'));
  const select = ensure(panel.querySelector<HTMLSelectElement>("select"));
  // La bandeja solo contiene cabeceras. Se lee un segundo mensaje únicamente a petición del titular.
  let version = 0;
  panel.addEventListener("toggle", async () => {
    const request = ++version;
    select.parentElement!.hidden = true;
    select.replaceChildren();
    output.textContent = "";
    if (!current()) return;
    output.textContent = tr("Cargando correos…");
    try {
      const { receipts } = await api<{ receipts: Mail[] }>(route("/mail"));
      if (!current() || request !== version) return;
      const others = receipts.filter(
        (r: Mail) => r.id !== receipt.id && !["discarded", "price-alert", "seat-alert"].includes(r.state)
      );
      output.textContent = others.length ? "" : tr("No hay otro correo de reserva en tu bandeja de este viaje.");
      if (!others.length) return;
      select.add(new Option(tr("Elige un correo"), ""));
      for (const mail of others) {
        select.add(
          new Option(
            [mail.subject || tr("Correo sin asunto"), receivedStamp(mail.received), mailStates[mail.state]].join(
              " · "
            ),
            mail.id
          )
        );
      }
      select.parentElement!.hidden = false;
    } catch (cause) {
      const error = asError(cause);
      if (current() && request === version) output.textContent = error.message;
    }
  });
  select.addEventListener("change", async () => {
    const request = ++version;
    output.textContent = "";
    if (!select.value || !current()) return;
    output.textContent = tr("Cargando correos…");
    try {
      const other = await api<Mail>(route("/mail/" + select.value));
      if (!current() || request !== version) return;
      const compared = mailHeadcounts(other);
      output.textContent = compared.length
        ? tr("Personas en este correo · {first}. En el otro · {second}.", {
            first: listText(counts),
            second: listText(compared),
          })
        : tr("El otro correo no indica una cantidad que podamos comparar.");
      if (compared.length && counts.join() !== compared.join()) {
        output.textContent += " " + tr("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.");
      }
    } catch (cause) {
      const error = asError(cause);
      if (current() && request === version) output.textContent = error.message;
    }
  });
}
export async function mailDialog() {
  const tripId = currentTrip().id;
  const inbox = await api<{ receipts: Mail[]; imap: Imap; available: boolean; address: string }>(route("/mail"));
  if (workspace.trip?.id !== tripId) return;
  const address = inbox.address ? (
    <>
      <label>
        {tr("Dirección personal de este viaje")}
        <input defaultValue={inbox.address} readOnly />
      </label>
      {button("mail-revoke", tr("Revocar dirección"))}
    </>
  ) : inbox.available ? (
    button("mail-enable", tr("Crear dirección de reenvío"))
  ) : (
    <p>{tr("El reenvío directo requiere un dominio de recepción. Puedes importar un archivo de correo.")}</p>
  );
  const items = inbox.receipts.map((r: Mail) => (
    <div key={r.id} className="row">
      <div>
        <strong>{r.subject || tr("Correo sin asunto")}</strong>
        <small>
          {" "}
          · {mailStates[r.state]} · {receivedStamp(r.received)}
        </small>
      </div>
      {button("mail-receipt", tr("Ver correo"), "", r.id, {
        name: [tr("Ver correo"), r.subject || tr("Correo sin asunto"), receivedStamp(r.received)].join(" · "),
      })}
    </div>
  ));
  modal(
    tr("Bandeja de correo"),
    <>
      {address}
      {inbox.imap?.host || inbox.imap?.source ? button("imap", tr("Carpeta de correo")) : ""}
      {form(
        "mail-upload",
        <>
          <label className="full">
            {tr("Correo en formato EML (hasta 4 MiB)")}
            <input type="file" name="file" accept=".eml,message/rfc822" required />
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
        tr("Importar correo")
      )}
      {items}
    </>
  );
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
            { host: settings.host }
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
              {tr("La contraseña se guarda cifrada. La lectura conserva los mensajes y sus marcas en tu buzón.")}
            </p>
          </>,
          tr("Conectar carpeta")
        )}
        {back}
      </>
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
        {source.automatic ? tr("Lectura automática: cada 15 minutos.") : tr("Lectura automática: desactivada.")}
      </p>
      <div className="actions">
        {source.available ? (
          <>
            {button(
              "imap-sync",
              source.status === "more" ? tr("Continuar lectura") : tr("Leer ahora"),
              "primary",
              source.id
            )}
            {button(
              source.automatic ? "imap-stop" : "imap-start",
              source.automatic ? tr("Desactivar lectura automática") : tr("Activar lectura automática"),
              "",
              source.id
            )}
          </>
        ) : (
          ""
        )}
        {button("imap-disconnect", tr("Desconectar carpeta"), "", source.id)}
      </div>
      {back}
    </>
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
export async function mailReceiptDialog(id: string, isCurrent = () => true) {
  const tripId = currentTrip().id;
  const r = await api<Mail & { files: { idx: number; name: string }[] }>(route("/mail/" + id));
  if (workspace.trip?.id !== tripId || !isCurrent()) return false;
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
  const comparison = (
    <div className="full" role="status" aria-atomic="true" data-mail-comparison="">
      {mailComparison(
        r,
        currentTrip().bookings.find((b) => b.id === r.booking)
      )}
    </div>
  );
  const counts = mailHeadcounts(r);
  const compare =
    counts.length && !["price-alert", "seat-alert"].includes(r.state) ? (
      <details data-private-counts="">
        <summary>{tr("Comparar viajeros con otro correo")}</summary>
        <label hidden>
          {tr("Otro correo de este viaje")}
          <select></select>
        </label>
        <p role="status" aria-atomic="true"></p>
      </details>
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
        tr("Preparar reserva nueva")
      )}
      {choices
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
            tr("Vincular a esta reserva")
          )
        : ""}
    </>
  ) : (
    ""
  );
  modal(
    r.subject || tr("Correo sin asunto"),
    <>
      <p>
        <strong>{mailStates[r.state]}</strong> · {receivedStamp(r.received)}
      </p>
      {open ? "" : comparison}
      {r.sender ? (
        <p>
          {r.sender} · {r.verified ? tr("Verificado por el servidor de correo") : tr("Remitente sin verificar")}
        </p>
      ) : (
        ""
      )}
      <section className="evidence">
        <pre>{r.body}</pre>
        {files}
      </section>
      {compare}
      {review}
      {open || ["price-alert", "seat-alert"].includes(r.state)
        ? button("mail-discard", tr("Descartar correo"), "text-btn", id)
        : ""}
      {r.booking
        ? button("detail", r.state === "cancelled" ? tr("Ver historial") : tr("Ver reserva"), "", r.booking)
        : ""}
      {button("mail", tr("Volver a la bandeja"))}
    </>
  );
  if (compare)
    comparePrivateMail(ensure(dialog.querySelector<HTMLDetailsElement>("[data-private-counts]")), r, counts);
  const link = dialog.querySelector<Editor>('[data-form="mail-link"] select');
  link?.addEventListener("change", () => {
    renderInto(
      ensure(dialog.querySelector<HTMLElement>("[data-mail-comparison]")),
      mailComparison(
        r,
        currentTrip().bookings.find((b) => b.id === link.value)
      )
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
          "Esta regla permite aplicar una reprogramación cuando el servidor de correo verifica al proveedor y coinciden el localizador, la fecha, el vuelo y la hora anterior. Deja el remitente vacío para desactivarla."
        )}
      </p>
      {form(
        "mail-rule",
        <>
          <input type="hidden" name="id" defaultValue={id} />
          {control("sender", tr("Remitente autorizado"), "email", sender)}
        </>,
        tr("Guardar regla")
      )}
    </>
  );
}
