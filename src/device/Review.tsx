import { useRef, useEffect, useLayoutEffect, useState, type SubmitEvent, type ReactNode } from "react";
import { tr } from "../i18n";
import { Icon } from "../Icon";
import { Controls, buildPatch, fromBooking, describe, labels } from "../schedule";
import type { Booking, Fields } from "../model";
import {
  request,
  ResponseError,
  routeFor,
  verify,
  titleOf,
  updateDrafts,
  type Draft,
  type Saved,
} from "./pack";

type Value = string | string[];
interface Review {
  version: number;
  changes: { field: string; original: Value; current: Value; edited: Value; conflict: boolean }[];
  proposal?: string;
  status?: string;
}

export function Sheet({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const origin = document.activeElement;
    el.showModal();
    el.querySelector("h2")?.focus();
    // Close before React detaches the dialog. Otherwise the browser loses
    // its native focus target, especially on a keyboard dismissal.
    return () => {
      el.close();
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      className="dv-sheet"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-labelledby="dv-sheet-title"
    >
      <div className="dv-sheet-head">
        <h2 id="dv-sheet-title" tabIndex={-1}>
          {title}
        </h2>
        <button className="round" type="button" onClick={close} aria-label={tr("Cerrar")}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Editor({
  saved,
  booking,
  draft,
  onSave,
  close,
}: {
  saved: Saved;
  booking?: Booking;
  draft?: Draft;
  onSave: (next: Saved) => void;
  close: () => void;
}) {
  const [error, warn] = useState(""),
    [busy, wait] = useState(false);
  const { pack } = saved;
  const original = draft?.original || fromBooking(booking!);
  const kind = draft?.kind || booking!.kind;
  const title = draft?.title || titleOf(booking!);
  async function save(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    wait(true);
    warn("");
    try {
      const source = {
        trip: pack.trip,
        member: pack.member,
        booking: draft?.patch.booking ?? booking!.id,
        version: draft?.patch.version ?? booking!.revision,
      };
      const patch = buildPatch(
        source,
        kind,
        original,
        Object.fromEntries(new FormData(e.currentTarget)) as Fields,
      );
      const drafts = [
        ...pack.drafts.filter((d) => d.patch.booking !== patch.booking),
        { title, kind, original, patch },
      ];
      const updated = await updateDrafts(saved, drafts);
      if (e.target instanceof Element && e.target.isConnected) onSave(updated);
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <Sheet title={tr("Anotar un cambio")} close={close}>
      <form className="dv-form" onSubmit={save} method="dialog">
        <h3>{title}</h3>
        <p>{tr("Se guardará en este dispositivo hasta que lo revises con conexión.")}</p>
        <div className="dv-fields">
          <Controls kind={kind} schedule={{ ...original, ...draft?.patch.edits }} />
        </div>
        <label>
          {tr("Motivo o fuente")}
          <input name="reason" maxLength={160} required defaultValue={draft?.patch.reason} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {tr("Guardar borrador")}
        </button>
      </form>
    </Sheet>
  );
}
interface ItemProps {
  saved: Saved;
  draft: Draft;
  online: boolean;
  edit?: () => void;
  onSave: (next: Saved, notice: string) => void;
}
function DraftRow({ saved, draft, online, edit, onSave }: ItemProps) {
  const { patch, kind, title } = draft;
  const names = labels(kind);
  const [review, setReview] = useState<Review>();
  const [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [choices, choose] = useState<Fields>({});
  const [confirm, ask] = useState(false);
  const host = useRef<HTMLElement>(null);
  const controls = useRef<AbortController | null>(null);
  const fields =
    review?.changes ||
    Object.entries(patch.edits).map(([field, edited]) => ({
      field,
      original: patch.base[field as keyof typeof patch.base]!,
      edited: edited!,
      current: "",
      conflict: false,
    }));
  const conflicts = fields.filter((f) => f.conflict);
  const keepOnly = !!review && fields.every((f) => f.conflict && choices[f.field] === "trip");
  useEffect(() => () => controls.current?.abort(), []);
  useEffect(() => {
    if (!review || !host.current) return;
    const el = host.current;
    const bounds = el.getBoundingClientRect();
    if (bounds.top < 0 || bounds.bottom > window.innerHeight) el.scrollIntoView({ block: "start" });
    el.querySelector<HTMLElement>("fieldset input, .dv-actions .primary")?.focus({ preventScroll: true });
  }, [review]);
  useEffect(() => {
    if (!online) {
      setReview(undefined);
      choose({});
    }
  }, [online]);
  async function finish(message: string) {
    const next = await updateDrafts(
      saved,
      saved.pack.drafts.filter((d) => d.patch.booking !== patch.booking),
    );
    if (host.current?.isConnected) onSave(next, message);
  }
  async function handle(action: "review" | "submit" | "discard") {
    if (busy) return;
    wait(true);
    warn("");
    const ctl = new AbortController();
    controls.current = ctl;
    try {
      if (action === "discard") return await finish(tr("Borrador eliminado."));
      const session = await verify(saved.profile.scope, ctl.signal);
      if (!session.deviceTrips || !Object.hasOwn(session.deviceTrips, saved.record.owner))
        throw new Error(tr("Viaje no disponible."));
      const body = action === "review" ? { patch } : { patch, reviewVersion: review!.version, choices };
      const result = await request<Review>(routeFor(patch.trip) + "/proposals/" + action, {
        body,
        signal: ctl.signal,
      });
      if (!host.current?.isConnected) return;
      if (result.proposal || result.status === "unchanged") {
        return await finish(
          result.status === "unchanged"
            ? tr("Se ha conservado el horario del viaje.")
            : result.status === "applied"
              ? tr("El cambio ya se había aplicado.")
              : result.status === "pending"
                ? tr("Propuesta registrada. Puedes verla en Cambios.")
                : tr("Esta propuesta ya se revisó."),
        );
      }
      choose({});
      setReview(result);
    } catch (e) {
      if (e instanceof ResponseError || action === "submit") {
        setReview(undefined);
        choose({});
      }
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <article ref={host} className="dv-draft panel">
      <div className="dv-line">
        <Icon name={kind} />
        <h3>{title}</h3>
      </div>
      <p dir="auto">{patch.reason}</p>
      {review && !!conflicts.length && (
        <p className="caution" role="status">
          {tr("El horario cambió en el viaje. Elige qué hora conservar.")}
        </p>
      )}
      {review && !fields.length && <p role="status">{tr("El viaje ya tiene este horario.")}</p>}
      {fields.map((change) => (
        <fieldset className="dv-comparison" key={change.field}>
          <legend>{names[change.field]}</legend>
          <div data-review={!!review}>
            <div>
              <small>{tr("Copia original")}</small>
              <strong>{describe(change.original)}</strong>
            </div>
            {review && (
              <div className="live">
                <small>{tr("Viaje actual")}</small>
                <strong>{describe(change.current)}</strong>
              </div>
            )}
            <div className="edit">
              <small>{tr("Tu borrador")}</small>
              <strong>{describe(change.edited)}</strong>
            </div>
          </div>
          {change.conflict && (
            <div className="dv-options">
              {[
                ["trip", tr("Mantener la del viaje")],
                ["file", tr("Proponer la mía")],
              ].map(([value, caption]) => (
                <label key={value}>
                  <input
                    type="radio"
                    value={value}
                    name={patch.booking + "-" + change.field}
                    checked={choices[change.field] === value}
                    onChange={() => choose({ ...choices, [change.field]: value })}
                  />
                  {caption}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      ))}
      {error && <p role="alert">{error}</p>}
      {confirm ? (
        <div className="dv-actions">
          <strong>{tr("¿Eliminar el borrador?")}</strong>
          <button onClick={() => ask(false)}>{tr("Cancelar")}</button>
          <button className="danger" onClick={() => handle("discard")} disabled={busy}>
            {tr("Eliminar")}
          </button>
        </div>
      ) : (
        <div className="dv-actions">
          {review ? (
            <button
              className="primary"
              disabled={!online || busy || conflicts.some((c) => !choices[c.field])}
              onClick={() => handle("submit")}
            >
              {keepOnly ? tr("Conservar horario del viaje") : tr("Enviar propuesta")}
            </button>
          ) : (
            <button className="primary" disabled={!online || busy} onClick={() => handle("review")}>
              <Icon name="sync" />
              {tr("Comparar con el viaje")}
            </button>
          )}
          {edit && (
            <button
              disabled={busy}
              onClick={(e) => {
                e.currentTarget.focus({ preventScroll: true });
                edit();
              }}
            >
              {tr("Editar")}
            </button>
          )}
          <button disabled={busy} onClick={() => ask(true)}>
            {tr("Descartar")}
          </button>
        </div>
      )}
    </article>
  );
}

export function Drafts({
  saved,
  online,
  edit,
  onSave,
}: Omit<ItemProps, "draft" | "edit"> & { edit: (draft: Draft) => void }) {
  return (
    <div className="dv-stack">
      <h2>{tr("Cambios sin enviar")}</h2>
      <p>
        {online
          ? tr(
              "Compara los horarios antes de enviar cada propuesta. La reserva no se modifica automáticamente.",
            )
          : tr("Se conservan en este dispositivo. Cuando tengas conexión podrás comparar las versiones.")}
      </p>
      {!saved.pack.drafts.length && (
        <div className="dv-empty panel">
          <Icon name="check" />
          {tr("Sin borradores pendientes.")}
        </div>
      )}
      {saved.pack.drafts.map((d) => (
        <DraftRow
          key={d.patch.booking}
          draft={d}
          saved={saved}
          online={online}
          onSave={onSave}
          edit={() => edit(d)}
        />
      ))}
    </div>
  );
}
