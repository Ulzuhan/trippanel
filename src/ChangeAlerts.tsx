import { tr, trn } from "./i18n";
import { api } from "./client";
import { currentTrip, dialog, workspace, route } from "./workspace";
import { Icon, Action } from "./ui";
import { modal, useDialogData } from "./dialog";
import { titleOf, sourceText, receivedStamp } from "./format";
import type { Preferences } from "./model";
import { supportsPush } from "./push";
import { changeFields } from "./review";

type ChannelStatus = "on" | "off" | "unavailable" | "unsupported" | "pending" | "renew" | "unknown";
const statusText: Record<ChannelStatus, string> = {
  on: tr("Activado"),
  off: tr("Desactivado"),
  unavailable: tr("Sin configurar"),
  unsupported: tr("No disponible en este navegador"),
  pending: tr("Falta verificar el correo"),
  renew: tr("Renovar permiso"),
  unknown: tr("No se pudo comprobar"),
};
function summary(p: Preferences): ChannelStatus {
  if (p.state === "pending" || p.state === "renew") return p.state;
  return p.state === "active" && p.changes ? "on" : "off";
}

// Opening the overview must not register a worker or request notification
// permission. Use the existing device only and leave configuration to its form.
async function deviceStatus(path: string): Promise<ChannelStatus> {
  if (!supportsPush()) return "unsupported";
  const device = localStorage.getItem("trippanel.push.device");
  if (!device) return "off";
  const sw = await navigator.serviceWorker.getRegistration("/");
  const subscription = await sw?.pushManager.getSubscription();
  const p = await api<Preferences>(path, { action: "status", device, endpoint: subscription?.endpoint });
  return summary(p);
}

function Channel({
  symbol,
  label,
  status,
  action,
}: {
  symbol: string;
  label: string;
  status: ChannelStatus;
  action?: string;
}) {
  return (
    <div className="tp-channel">
      <span className="tp-mail-icon">
        <Icon name={symbol} />
      </span>
      <div>
        <strong>{label}</strong>
        <span className={"tp-channel-status " + status}>{statusText[status]}</span>
      </div>
      {action && (
        <Action
          action={action}
          className="text-btn"
          label={tr("Configurar")}
          name={tr("Configurar {channel}", { channel: label })}
        />
      )}
    </div>
  );
}

function MyNotices() {
  const trip = useDialogData(currentTrip(), async () => currentTrip());
  const recent = new Set(trip.notices);
  const bookings = new Map([...trip.bookings, ...(trip.cancelled || [])].map((b) => [b.id, b]));
  const mine = trip.changes.flatMap((c) => {
    const b = bookings.get(c.booking);
    return b &&
      b.travelers.includes(trip.me) &&
      recent.has(c.id) &&
      c.status === "applied" &&
      c.base + 1 === b.revision
      ? [{ b, c }]
      : [];
  });
  const waiting = trip.changes.filter((c) => {
    const b = bookings.get(c.booking);
    return (
      c.status === "pending" && b && !b.cancelled && b.revision === c.base && b.travelers.includes(trip.me)
    );
  });
  return (
    <>
      <section className="tp-alert-list">
        <h3>{tr("Cambios confirmados que te afectan")}</h3>
        {!mine.length && <p>{tr("Aún no hay cambios confirmados en tus reservas.")}</p>}
        {mine.map(({ c, b }) => (
          <div className="tp-alert-item" key={c.id}>
            <span>
              <Icon name="check" />
              {titleOf(b)}
            </span>
            <small>
              {sourceText(c.source)} · {tr("Recibido el {date}", { date: receivedStamp(c.received) })}
            </small>
            {changeFields(c, b, true).map((f) => (
              <p key={f.key}>
                {f.label} <b>{f.before}</b> → <b>{f.after}</b>
              </p>
            ))}
            <Action
              action="detail"
              id={b.id}
              className="text-btn"
              label={b.cancelled ? tr("Ver historial") : tr("Ver reserva")}
            />
          </div>
        ))}
      </section>
      {waiting.length > 0 && (
        <div className="tp-pending-notice">
          <span>
            <Icon name="clock" />
            {trn(waiting.length, "Una propuesta pendiente", "{n} propuestas pendientes")}
          </span>
          <p>{tr("El horario y el calendario siguen igual. Solo se avisa al confirmar.")}</p>
          <Action
            action="review-schedule"
            id={waiting[0].id}
            className="text-btn"
            label={tr("Ver en Cambios")}
          />
        </div>
      )}
    </>
  );
}

export async function changeAlerts() {
  const trip = currentTrip(),
    before = dialog.firstElementChild,
    opened = dialog.open;
  const email = trip.channels?.email !== false;
  const push = trip.channels?.push !== false;
  const [mail, device] = await Promise.all([
    email
      ? api<Preferences>(route("/notifications"))
          .then((p) => (p.available ? summary(p) : ("unavailable" as const)))
          .catch(() => "unknown" as const)
      : ("unavailable" as const),
    push ? deviceStatus(route("/device-push")).catch(() => "unknown" as const) : ("unavailable" as const),
  ]);
  if (workspace.trip !== trip || opened !== dialog.open || before !== dialog.firstElementChild) return;
  modal(
    tr("Mis avisos de cambios"),
    <div className="tp-notice-center">
      <p>
        {tr("Los cambios se muestran aquí al confirmarse. El correo y las notificaciones son opcionales.")}
      </p>
      <section className="tp-channel-list">
        <Channel symbol="check" label="TripPanel" status="on" />
        <Channel symbol="envelope" label={tr("Correo")} status={mail} action={email ? "emails" : undefined} />
        <Channel
          symbol="bell"
          label={tr("Este dispositivo")}
          status={device}
          action={push ? "device-push" : undefined}
        />
      </section>
      <MyNotices />
    </div>,
  );
}
