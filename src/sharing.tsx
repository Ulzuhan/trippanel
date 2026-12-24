import { button, form, control, Icon } from "./ui";
import { api, ensure, asError, feedback } from "./client";
import { type Member } from "./model";
import { refresh } from "./navigation";
import { dialog, currentTrip, route } from "./workspace";
import { tr, TripI18n } from "./i18n";
import { modal, dialogStep, setDialogBack } from "./dialog";
import { invitationRoles, roles } from "./format";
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
        {button("invite", tr("Invitar a una persona"), "", "", {
          symbol: "users",
          description: "invite-hint",
        })}
        <p id="invite-hint">
          {tr("Envía una invitación de un solo uso y elige qué podrá hacer esa persona.")}
        </p>
        {button("trip-access", tr("Gestionar accesos"), "", "", { symbol: "settings" })}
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
export function inviteDialog(person = "") {
  const pending = currentTrip().members.filter((m) => !m.joined && !m.withdrawn);
  if (person && !pending.some((m) => m.id === person))
    throw new Error(tr("La reserva ha cambiado. Vuelve a abrirla."));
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
              defaultValue={person}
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
          <div className="form-grid full" id="new-person" hidden={Boolean(person)}>
            {control("name", tr("Nombre"), "text", "", !person)}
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

function accessState(m: Member) {
  if (m.id === currentTrip().me) return tr("Titular");
  if (m.withdrawn) return tr("Acceso retirado");
  if (m.joined) return tr("Con acceso");
  return m.invited ? tr("Invitación pendiente") : tr("Sin invitación");
}

function accessAction(m: Member) {
  if (m.withdrawn) return ["restore", tr("Devolver acceso")];
  if (m.joined) return ["withdraw", tr("Retirar acceso")];
  if (m.invited) return ["cancel", tr("Anular invitación")];
  return ["invite", tr("Invitar")];
}

export function accessDialog(message = "", conflict = false) {
  const trip = currentTrip();
  if (!trip.owner) return;
  // Sort this view only. The original order still controls the group schedule.
  const rank = (m: Member) => (m.id === trip.me ? 0 : m.joined || m.withdrawn ? 1 : m.invited ? 2 : 3);
  const members = [...trip.members].sort((a, b) => rank(a) - rank(b));
  modal(
    tr("Accesos al viaje"),
    <>
      <p className="metadata access-trip">{trip.title}</p>
      {message && (
        <p className={conflict ? "access-conflict" : "access-success"} role="status">
          <Icon name={conflict ? "alert" : "check"} />
          {message}
        </p>
      )}
      <ul className="access-list">
        {members.map((m) => {
          const [action, label] = accessAction(m);
          const mine = m.id === trip.me;
          return (
            <li key={m.id} data-member-state={mine ? "owner" : action}>
              <span className="access-initial" aria-hidden="true">
                {Array.from(m.name)[0]?.toLocaleUpperCase()}
              </span>
              <div className="access-identity">
                <strong>{m.name}</strong>
                <span className="access-status">{accessState(m)}</span>
                <small>
                  {mine
                    ? tr("Gestionas el viaje y sus permisos.")
                    : m.withdrawn
                      ? tr("Sus aportaciones se conservan.")
                      : m.joined
                        ? invitationRoles[m.role]
                        : roles[m.role]}
                </small>
              </div>
              {!mine &&
                button(action === "invite" ? "invite" : "access-confirm", label, "text-btn", m.id, {
                  name: label + " · " + m.name,
                })}
            </li>
          );
        })}
      </ul>
      <div className="actions">
        {button("invite", tr("Invitar a una persona"), "primary", "", { symbol: "plus" })}
      </div>
      <p className="metadata access-legend">
        {tr("El grupo ve el horario. Cada reserva y cada documento tienen sus propios permisos.")}
      </p>
    </>
  );
  setDialogBack(tr("Volver a compartir"), shareDialog);
}

export function confirmAccess(id: string, trigger: HTMLElement) {
  const trip = currentTrip();
  const member = ensure(trip.members.find((m) => m.id === id && m.id !== trip.me));
  const [action, label] = accessAction(member);
  if (!trip.owner || action === "invite" || member.accessVersion === undefined) return;
  const description =
    action === "cancel"
      ? tr("Este enlace dejará de funcionar. Puedes generar otro para la misma persona.")
      : action === "restore"
        ? tr(
            "La misma cuenta recuperará el viaje y los documentos asignados. Sus asistentes con acceso a todos los viajes volverán a verlo. Tendrá que configurar de nuevo los asistentes exclusivos de este viaje y los avisos."
          )
        : tr(
            "Perderá el acceso a este viaje, también desde sus asistentes. Se conservarán sus aportaciones y sus otros viajes."
          );
  dialogStep(
    () =>
      modal(
        label,
        form(
          "trip-access",
          <>
            <input type="hidden" name="member" value={id} />
            <input type="hidden" name="action" value={action} />
            <input type="hidden" name="version" value={member.accessVersion} />
            <input type="hidden" name="trip" value={trip.id} />
            <div className="full access-person">
              <strong>{member.name}</strong>
              <span>{trip.title}</span>
            </div>
            <p className="full">{description}</p>
            {action === "withdraw" && (
              <div className="full access-warning">
                <p>{tr("Las copias ya descargadas se conservan.")}</p>
                {trip.share && (
                  <p>
                    {tr(
                      "El enlace de horarios y el calendario siguen activos. Puedes revocarlos en Compartir."
                    )}
                  </p>
                )}
              </div>
            )}
          </>,
          label
        )
      ),
    tr("Volver a los accesos"),
    trigger
  );
}

export async function submitAccess(element: HTMLFormElement, data: Record<string, string>) {
  const active = () => dialog.open && element.isConnected;
  if (!active() || currentTrip().id !== data.trip) return;
  const msg =
    data.action === "cancel"
      ? tr("Invitación anulada.")
      : data.action === "restore"
        ? tr("Acceso restablecido.")
        : tr("Acceso retirado.");
  let changed = false;
  try {
    await api(route("/access"), { member: data.member, action: data.action, version: Number(data.version) });
  } catch (cause) {
    if (asError(cause).status !== 409) throw cause;
    changed = true;
  }
  if (!active()) return;
  try {
    await refresh();
  } catch {
    if (active()) {
      dialog.close();
      feedback(tr("Vuelve a abrir el grupo para comprobar los permisos."));
    }
    return;
  }
  if (active())
    accessDialog(changed ? tr("Los permisos cambiaron en otra sesión. Revisa el estado actual.") : msg, changed);
}
