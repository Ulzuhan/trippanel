import { button, form, control } from "./ui";
import { ensure } from "./client";
import { dialog, currentTrip, route } from "./workspace";
import { tr, TripI18n } from "./i18n";
import { modal } from "./dialog";
import { invitationRoles } from "./format";
export function copyLinkField(label: string, actionLabel: string, id: string, link: string) {
  const field =
    id === "mcp" ? (
      <textarea rows={3} data-link="mcp" readOnly defaultValue={link} />
    ) : (
      <input data-link={id} defaultValue={link} readOnly />
    );
  return (
    <div className="copy-link">
      <label>
        {label}
        {field}
      </label>
      {button("copy-link", actionLabel, "", id)}
    </div>
  );
}
export async function copyDialogLink(id: string) {
  const input = ensure(
    Array.from(dialog.querySelectorAll<HTMLInputElement>("[data-link]")).find((el) => el.dataset.link === id)
  );
  const status = ensure(dialog.querySelector<HTMLElement>("[data-copy-status]"));
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = id === "calendar" ? tr("Enlace del calendario copiado.") : tr("Enlace copiado.");
  } catch {
    if (!input.isConnected) return;
    input.focus();
    input.select();
    status.textContent = tr("Enlace seleccionado. Usa el comando Copiar de tu dispositivo.");
  }
}
export function shareDialog() {
  const path = currentTrip().share ? `${location.origin}/s/${currentTrip().share}` : "";
  modal(
    tr("Compartir viaje"),
    <>
      <section className="share-section share-invite">
        {button("invite", tr("Invitar a una persona"), "", "", { symbol: "users", description: "invite-hint" })}
        <p id="invite-hint">{tr("Envía una invitación de un solo uso y elige qué podrá hacer esa persona.")}</p>
      </section>
      <section className="share-section">
        <h3>{tr("Compartir horarios")}</h3>
        <p>{tr("Quien tenga el enlace podrá consultar las horas del grupo y suscribirse al calendario.")}</p>
        {path ? (
          <>
            {copyLinkField(tr("Enlace de lectura"), tr("Copiar enlace de lectura"), "share", path)}
            {copyLinkField(
              tr("Calendario ICS"),
              tr("Copiar enlace del calendario"),
              "calendar",
              path + "/calendar.ics" + (TripI18n.lang === "es" ? "" : "?lang=" + TripI18n.lang)
            )}
            <p className="metadata" role="status" data-copy-status=""></p>
            <div className="actions">
              <a className="button" target="_blank" rel="noreferrer" href={path}>
                {tr("Abrir resumen")}
              </a>
              {button("share-revoke", tr("Revocar ambos enlaces"))}
            </div>
          </>
        ) : (
          <div className="tall actions">
            <a className="text-btn" href={route("/share/preview")} target="_blank" rel="noreferrer">
              {tr("Ver qué se compartirá")}
            </a>
            {button("share-create", tr("Crear enlace de lectura"), "primary")}
          </div>
        )}
      </section>
    </>
  );
}
export function inviteDialog() {
  const pending = currentTrip().members.filter((m) => !m.joined);
  modal(
    tr("Invitar al viaje"),
    <>
      {form(
        "invite",
        <>
          <label className="full">
            {tr("Persona")}
            <select
              name="member"
              onChange={(event) => {
                const el = event.currentTarget;
                const section = ensure(document.querySelector<HTMLElement>("#new-person"));
                section.hidden = Boolean(el.value);
                ensure(section.querySelector<HTMLInputElement>("input")).required = !el.value;
              }}
            >
              <option value="">{tr("Nueva persona")}</option>
              {pending.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {invitationRoles[m.role]}
                </option>
              ))}
            </select>
          </label>
          <div className="form-grid full" id="new-person">
            {control("name", tr("Nombre"), "text", "", true)}
            <label>
              {tr("Permiso")}
              <select name="role">
                {Object.entries(invitationRoles).map(([role, label]) => (
                  <option key={role} value={role}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>,
        tr("Generar invitación")
      )}
      {button("share", tr("Volver a compartir"), "text-btn")}
    </>
  );
}
