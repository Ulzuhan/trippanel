import { useState, type SubmitEvent } from "react";
import { createRoot } from "react-dom/client";

import { tr } from "./i18n";
const labels = {
  read: tr("Consultar nombres de viajeros, horarios y cambios"),
  contribute: tr("Añadir reservas, importar correos, proponer cambios o cancelaciones y añadir o sustituir tus documentos eligiendo con qué viajeros compartirlos"),
  review: tr("Aprobar cambios y cancelaciones en TripPanel"),
};
type Scope = keyof typeof labels;
interface ConsentProps {
  client: string;
  personal?: boolean;
  redirect: string;
  confirm: string;
  provider: boolean;
  signedIn: boolean;
  trips: { id: string; title: string; day: string; name: string; demo: boolean; allowed: Scope[] }[];
  scopes: Scope[];
  retryUrl: string;
}

function Consent({
  client,
  personal,
  redirect,
  confirm,
  provider,
  signedIn,
  trips,
  scopes,
  retryUrl,
}: ConsentProps) {
  const [trip, setTrip] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const selected = trips.find((t) => t.id === trip);
  const choose = signedIn && trips.length > 0;
  // The server canonicalizes scopes alphabetically. Present them from least to most privilege.
  const requested = (["read", "contribute", "review"] as const).filter((scope) => scopes.includes(scope));
  async function decide(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const allow = event.nativeEvent.submitter?.getAttribute("value");
    if (!allow || pending) return;
    const form = event.currentTarget;
    const grants = new FormData(form).getAll("scopes");
    if (allow === "yes" && !grants.length) {
      setError(tr("Elige un permiso o deniega el acceso."));
      form.querySelector<HTMLInputElement>('input[name="scopes"]:enabled')?.focus();
      return;
    }
    setPending(true);
    try {
      const response = await fetch(location.href, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allow, scopes: grants, confirm, trip: choose ? trip : undefined }),
      });
      const data: { url?: string } = await response.json();
      if (!response.ok || !data.url) throw new Error();
      location.replace(data.url);
    } catch {
      setPending(false);
      setError(
        tr("No se pudo conectar. Recarga para revisar los permisos.")
      );
    }
  }
  return (
    <main className="panel stack mcp-consent">
      <div className="brand">
        <span className="mark" aria-hidden="true" /> TripPanel
      </div>
      <h1>{tr("Conectar asistente")}</h1>
      <div>
        <strong>
          <bdi>{personal && !signedIn ? (tr("Asistente personal")) : client}</bdi>
        </strong>
        {personal && signedIn && (
          <p>
            {tr("Tú elegiste este nombre. Comprueba la dirección de retorno en tu asistente antes de continuar.")}
          </p>
        )}
        <p className="metadata">
          {tr("Dirección de retorno")} · <bdi dir="ltr">{redirect}</bdi>
        </p>
      </div>
      {!choose && (
        <ul>
          {requested.map((scope) => (
            <li key={scope}>{labels[scope]}</li>
          ))}
        </ul>
      )}
      <p>
        {tr("Un viaje durante una hora. Revoca el acceso en Mis viajes → Asistentes.")}
      </p>
      <form className="stack" data-confirm={confirm} inert={pending} onSubmit={decide}>
        {choose ? (
          <>
            <div>
              <label htmlFor="trip">{tr("Viaje")}</label>
              <select
                name="trip"
                id="trip"
                required
                value={trip}
                onChange={(event) => {
                  setTrip(event.target.value);
                  setError("");
                }}
              >
                <option value="">{tr("Elige un viaje")}</option>
                {trips.map((t) => (
                  <option key={t.id} data-allowed={t.allowed.join(" ")} value={t.id}>
                    {t.title} · {t.day} · {t.name}
                    {t.demo && (tr(" · Ejemplo"))}
                  </option>
                ))}
              </select>
            </div>
            {/* Changing trips clears all write permissions, including ones shared by both trips. */}
            <fieldset key={trip}>
              <legend>{tr("Permisos solicitados")}</legend>
              <p className="metadata">{tr("Marca solo lo que necesites.")}</p>
              {requested.map((scope) => {
                const allowed = !selected || selected.allowed.includes(scope);
                return (
                  <label className="check" key={scope}>
                    <input
                      type="checkbox"
                      name="scopes"
                      value={scope}
                      disabled={!allowed}
                      defaultChecked={allowed && scope === "read"}
                    />
                    {labels[scope]}
                  </label>
                );
              })}
            </fieldset>
            {provider && (
              <p>
                {tr("Antes de conectar, confirmarás tu identidad en Account.")}
              </p>
            )}
          </>
        ) : signedIn ? (
          <p>
            {tr("No tienes viajes con estos permisos. Crea un viaje o solicita menos permisos en tu asistente.")}
          </p>
        ) : provider ? (
          <button name="allow" value="login">
            {tr("Entrar con Account")}
          </button>
        ) : retryUrl ? (
          <a href={retryUrl}>{tr("Continuar con mi sesión local")}</a>
        ) : (
          <a href="/">{tr("Abre TripPanel y crea un viaje")}</a>
        )}
        <div className="actions">
          {choose && (
            <button className="primary" name="allow" value="yes">
              {tr("Permitir durante una hora")}
            </button>
          )}
          <button name="allow" value="no" formNoValidate>
            {tr("Denegar")}
          </button>
        </div>
      </form>
      <p role="alert">{error}</p>
    </main>
  );
}

const root = document.getElementById("consent");
if (root?.dataset.props) createRoot(root).render(<Consent {...JSON.parse(root.dataset.props)} />);
