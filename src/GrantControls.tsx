import { useLayoutEffect, useRef, useState } from "react";
import { tr } from "./i18n";
import { type Credential, type Fields } from "./model";
import { Action, Icon } from "./ui";
import { asError } from "./client";

const scopeDescriptions: Fields = {
  read: tr("Consultar la agenda, los viajeros y los cambios"),
  contribute: tr(
    "Añadir reservas, importar correos, proponer cambios o cancelaciones y añadir o sustituir tus documentos eligiendo con qué viajeros compartirlos",
  ),
  review: tr("Aprobar cambios y cancelaciones en TripPanel"),
};

type Props = {
  grant: Credential;
  single: boolean;
  global: boolean;
  remove: string;
  onReduce: (button: HTMLButtonElement, scopes: string[]) => Promise<void>;
};

export function GrantControls({ grant: k, single, global, remove, onReduce }: Props) {
  const [mode, setMode] = useState<"list" | "reduce" | "revoke">("list");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const effective = k.effectiveScopes || k.scopes;
  const [selection, setSelection] = useState(effective);
  const panel = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const open = (button: HTMLButtonElement, target: "reduce" | "revoke") => {
    origin.current = button;
    setMode(target);
    setError("");
    setSelection(effective);
  };
  useLayoutEffect(() => {
    if (mode === "list") origin.current?.focus({ preventScroll: true });
    else panel.current?.focus();
  }, [mode]);
  const apply = async (button: HTMLButtonElement) => {
    setBusy(true);
    try {
      await onReduce(button, selection);
    } catch (cause) {
      setError(asError(cause).message);
    } finally {
      setBusy(false);
    }
  };
  const active = k.status === "active" || k.status === "limited";
  const canReduce = single && !global && active && k.scopes.length > 1 && effective.length > 0;
  const action = single && !global ? "revoke-assistant" : "revoke-account-assistant";
  const description = "access-" + k.id;
  return (
    <div className="tp-grant-controls">
      <div className="actions">
        {canReduce && (
          <button
            type="button"
            data-id={k.id}
            aria-describedby={description}
            aria-expanded={mode === "reduce"}
            onClick={(e) => (mode === "reduce" ? setMode("list") : open(e.currentTarget, "reduce"))}
            disabled={busy}
          >
            <Icon name="settings" />
            {tr("Reducir permisos")}
          </button>
        )}
        {active || k.status === "suspended" ? (
          <button
            type="button"
            className="tp-grant-remove"
            data-id={k.id}
            aria-describedby={description}
            aria-expanded={mode === "revoke"}
            onClick={(e) => (mode === "revoke" ? setMode("list") : open(e.currentTarget, "revoke"))}
            disabled={busy}
          >
            {remove}
          </button>
        ) : (
          <Action action={action} id={k.id} label={remove} description={description} />
        )}
      </div>
      {mode !== "list" && (
        <div ref={panel} tabIndex={-1} className={"tp-grant-panel " + mode} role="group" aria-label={k.label}>
          {mode === "reduce" ? (
            <>
              <strong>{tr("Permisos que conservará {name}", { name: k.label })}</strong>
              <p>
                {tr(
                  "Solo se aplica a este viaje. Para recuperar un permiso eliminado tendrás que volver a autorizar al asistente.",
                )}
              </p>
              {effective.map((scope) => (
                <label key={scope} className="check">
                  <input
                    type="checkbox"
                    checked={selection.includes(scope)}
                    disabled={busy}
                    onChange={(e) =>
                      setSelection(
                        e.target.checked ? [...selection, scope] : selection.filter((s) => s !== scope),
                      )
                    }
                  />
                  {scopeDescriptions[scope]}
                </label>
              ))}
              {!selection.length ? <p>{tr("Para quitar todos los permisos, revoca la conexión.")}</p> : null}
              <div className="actions">
                <button type="button" onClick={() => setMode("list")} disabled={busy}>
                  {tr("Cancelar")}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !selection.length || selection.length >= k.scopes.length}
                  onClick={(e) => apply(e.currentTarget)}
                >
                  {tr("Guardar permisos")}
                </button>
              </div>
              {error && <p role="alert">{error}</p>}
            </>
          ) : (
            <>
              <strong>{tr("Revocar el acceso de {name}", { name: k.label })}</strong>
              <p>
                {global
                  ? tr(
                      "Esta clave dejará de funcionar en todos tus viajes. Las demás conexiones se mantendrán.",
                    )
                  : tr(
                      "Esta conexión dejará de funcionar en este viaje. Se conservarán las reservas, los documentos y los demás asistentes.",
                    )}
              </p>
              <div className="actions">
                <button type="button" onClick={() => setMode("list")}>
                  {tr("Cancelar")}
                </button>
                <Action
                  action={action}
                  id={k.id}
                  className="tp-confirm-revoke"
                  label={tr("Confirmar revocación")}
                  description={description}
                />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
