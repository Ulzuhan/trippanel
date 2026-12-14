import { type Preferences, type Fields } from "./model";
import { tr } from "./i18n";
import { types } from "./format";
import { api } from "./client";
import { route } from "./workspace";
import { button, form, control } from "./ui";
import { modal } from "./dialog";
export function alertFields(prefs: Preferences) {
  return (
    <>
      <label>
        {tr("Antelación")}
        <select name="lead" defaultValue={prefs.lead ?? 60}>
          {[
            [30, tr("30 minutos")],
            [60, tr("1 hora")],
            [120, tr("2 horas")],
            [1440, tr("1 día")],
          ].map(([n, v]) => (
            <option key={n} value={n}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="full">
        <legend>{tr("Reservas con recordatorio")}</legend>
        {Object.entries(types).map(([k, v]) => (
          <label key={k} className="check">
            <input
              type="checkbox"
              name="kinds"
              value={k}
              defaultChecked={Boolean(!prefs.kinds || prefs.kinds.includes(k))}
            />
            {v}
          </label>
        ))}
      </fieldset>
      <label className="check full">
        <input type="checkbox" name="changes" defaultChecked={Boolean(prefs.changes !== false)} />
        {tr("Avisarme de cambios confirmados en mis reservas")}
      </label>
    </>
  );
}
export async function notificationDialog() {
  const prefs = await api<Preferences>(route("/notifications"));
  const states: Fields = {
    queued: tr("En cola"),
    accepted: tr("Aceptado por el servidor de correo"),
    expired: tr("Ha caducado"),
    failed: tr("El servidor ha rechazado el mensaje"),
    uncertain: tr("Entrega sin confirmar"),
  };
  const summary = prefs.delivery ? (
    <p>
      {tr("Último envío")} · {states[prefs.delivery]}
    </p>
  ) : (
    ""
  );
  const disable = prefs.state !== "off" ? button("disable-emails", tr("Desactivar avisos"), "text-btn") : "";
  if (!prefs.available) {
    modal(
      tr("Avisos por correo"),
      <>
        <p>{tr("El administrador debe configurar el correo de salida en esta instalación.")}</p>
        {disable}
      </>
    );
    return;
  }
  if (prefs.state === "pending") {
    modal(
      tr("Verificar correo"),
      <>
        <p>{tr("Introduce el código enviado a {address}. Caduca en 15 minutos.", { address: prefs.address })}</p>
        {summary}
        {form(
          "verify-email",
          control("code", tr("Código de verificación"), "text", "", true),
          tr("Verificar dirección")
        )}
        {button("resend-email", tr("Solicitar otro código"))}
        {disable}
      </>
    );
    return;
  }
  const active = prefs.state === "active";
  const fields = (
    <>
      {active ? <p className="full">{prefs.address}</p> : control("address", tr("Tu correo"), "email", "", true)}
      {alertFields(prefs)}
    </>
  );
  modal(
    tr("Avisos por correo"),
    <>
      {form(
        active ? "email-prefs" : "email-subscribe",
        fields,
        active ? tr("Guardar preferencias") : tr("Enviar código")
      )}
      {summary}
      {disable}
    </>
  );
}
