import { changeCard, reviewQueue, pendingRows } from "./review";
import { receivedStamp, mailStates } from "./format";
import { currentTrip, me } from "./workspace";
import { tr } from "./i18n";
import type { ReactNode } from "react";
import { Action, Icon } from "./ui";
import type { Change, Mail } from "./model";

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="change-group">
      {title && <h3>{title}</h3>}
      {children}
    </section>
  );
}

function Cards({ items }: { items: Change[] }) {
  // Compartimos las mismas comprobaciones de permisos y revisión que la ficha.
  return items.map((item) => changeCard(item, true, true));
}

function PendingMail({ mail }: { mail: Mail[] }) {
  return (
    <>
      {mail.map((message, index) => {
        const stamp = receivedStamp(message.received);
        return (
          <div key={message.id} className="row">
            <div className="row-body">
              {mailStates[message.state]}
              <small>{stamp}</small>
            </div>
            <Action
              action="mail-receipt"
              id={message.id}
              label={tr("Revisar correo")}
              name={tr("Revisar correo {n} · {date}", { n: index + 1, date: stamp })}
            />
          </div>
        );
      })}
      {currentTrip().moreMail && <Action action="mail" label={tr("Ver todos mis correos")} />}
    </>
  );
}

function History({ conflicts, hasQueue }: { conflicts: Change[]; hasQueue: boolean }) {
  // La respuesta va de más reciente a más antigua. Mantenemos visible el
  // último cambio de cada reserva y el resto se puede desplegar por separado.
  const applied = new Map<string, Change[]>();
  const active = new Set(conflicts.map((c) => c.id));
  const notices: Change[] = [];
  for (const c of currentTrip().changes) {
    if (c.status === "applied") {
      const group = applied.get(c.booking) || [];
      group.push(c);
      applied.set(c.booking, group);
    } else if (c.status !== "pending" && !active.has(c.id)) {
      notices.push(c);
    }
  }
  if (!applied.size && !notices.length)
    return hasQueue ? null : (
      <div className="empty change-empty">
        <Icon name="inbox" />
        <h3>{tr("Todo al día")}</h3>
        <p>{tr("Aquí aparecerán las propuestas y los cambios de tus reservas.")}</p>
      </div>
    );
  return (
    <>
      {hasQueue && <h2 className="tall">{tr("Historial de cambios")}</h2>}
      {applied.size > 0 && (
        <Group title={tr("Cambios confirmados")}>
          {Array.from(applied, ([booking, items]) => (
            <div key={booking} className="change-history">
              <Cards items={items.slice(0, 1)} />
              {items.length > 1 && (
                <details className="past-changes">
                  <summary id={"previous-changes-" + booking}>
                    {tr("Ver cambios anteriores de esta reserva")}
                  </summary>
                  <Cards items={items.slice(1)} />
                </details>
              )}
            </div>
          ))}
        </Group>
      )}
      {notices.length > 0 && (
        <Group title={tr("Avisos, ofertas y discrepancias")}>
          <Cards items={notices} />
        </Group>
      )}
    </>
  );
}

function ChangeTools() {
  const writable = me().role !== "viewer";
  const demo = currentTrip().demo && currentTrip().owner;
  const noForwarding = currentTrip().channels?.forwarding === false;
  return (
    <aside className="stack tp-sources">
      {writable && (
        <section className="panel tp-source-card">
          <h2>
            <Icon name="lock" />
            {tr("Correo del viaje")}
          </h2>
          <p>
            {noForwarding
              ? tr("Importa un archivo EML para revisar el correo. El reenvío directo no está configurado.")
              : tr("Revisa los billetes y cambios que has recibido.")}
          </p>
          <Action action="mail" symbol="inbox" label={tr("Abrir bandeja")} />
        </section>
      )}
      <section className="panel tp-source-card">
        <h2>
          <Icon name="bell" />
          {tr("Avisos de cambios")}
        </h2>
        <p>{tr("Solo se avisa a los viajeros afectados cuando se confirma el cambio.")}</p>
        <Action action="change-alerts" label={tr("Mis avisos de cambios")} />
      </section>
      {writable && (
        <section className="panel stack">
          <h2>{tr("Archivos del viaje")}</h2>
          <Action action="booking-import" label={tr("Importar reservas")} />
          <Action
            action="import-schedule"
            className="text-btn"
            label={tr("Aplicar horario de una copia sin conexión")}
          />
        </section>
      )}
      {demo && (
        <section className="panel subtle">
          <h2>{tr("Buzón de ejemplo")}</h2>
          <p className="tall">
            {currentTrip().nextMessage
              ? tr("Incorpora los mensajes del viaje de Filipinas en orden de llegada.")
              : tr("Los cuatro mensajes ya están en el historial.")}
          </p>
          {currentTrip().nextMessage && (
            <Action
              action="replay"
              className="primary"
              id={currentTrip().nextMessage}
              label={tr("Recibir siguiente mensaje")}
            />
          )}
        </section>
      )}
    </aside>
  );
}

export function Changes() {
  const { proposals, conflicts, mail, total } = reviewQueue();
  const groups: { title: string; content: ReactNode }[] = [];
  if (proposals.length)
    groups.push({
      title: tr("Cambios por revisar"),
      content: <Cards items={proposals} />,
    });
  if (conflicts.length)
    groups.push({
      title: tr("Discrepancias por contrastar"),
      content: <Cards items={conflicts} />,
    });
  if (mail.length || currentTrip().moreMail)
    groups.push({
      title: tr("Correos privados por identificar"),
      content: <PendingMail mail={mail} />,
    });
  if (currentTrip().imports?.length)
    groups.push({
      title: tr("Importaciones por revisar"),
      content: (
        <>
          {pendingRows(currentTrip().imports)}
          {currentTrip().moreImports && <Action action="pending-page" id="2" label={tr("Ver más borradores")} />}
        </>
      ),
    });
  const title =
    groups.length === 1 ? groups[0].title : total ? tr("Pendientes del viaje") : tr("Historial de cambios");
  return (
    <div className="layout changes-layout tp-changes">
      <section className="panel change-list">
        <div className="section-head">
          <h2>
            <Icon name="inbox" />
            {title}
          </h2>
          {me().role !== "viewer" && (
            <Action action="mail" label={tr("Mi bandeja")} symbol="envelope" className="tp-mail-quick" />
          )}
        </div>
        {groups.map((group) => (
          <Group key={group.title} title={groups.length > 1 ? group.title : undefined}>
            {group.content}
          </Group>
        ))}
        <History conflicts={conflicts} hasQueue={total > 0} />
      </section>
      <ChangeTools />
    </div>
  );
}
