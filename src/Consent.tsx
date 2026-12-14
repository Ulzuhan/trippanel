import { useState, type SubmitEvent } from "react";
import { createRoot } from "react-dom/client";

const en = document.documentElement.lang === "en";
const labels = {
  read: en
    ? "Read traveller names, schedules and changes"
    : "Consultar nombres de viajeros, horarios y cambios",
  contribute: en
    ? "Add bookings, import emails, propose changes or cancellations and add or replace your documents, choosing which travellers to share them with"
    : "Añadir reservas, importar correos, proponer cambios o cancelaciones y añadir o sustituir tus documentos eligiendo con qué viajeros compartirlos",
  review: en
    ? "Approve changes and cancellations in TripPanel"
    : "Aprobar cambios y cancelaciones en TripPanel",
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
      setError(en ? "Choose a permission or decline access." : "Elige un permiso o deniega el acceso.");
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
        en
          ? "Could not connect. Reload to review your permissions."
          : "No se pudo conectar. Recarga para revisar los permisos."
      );
    }
  }
  return (
    <main className="panel stack mcp-consent">
      <div className="brand">
        <span className="mark" aria-hidden="true" /> TripPanel
      </div>
      <h1>{en ? "Connect assistant" : "Conectar asistente"}</h1>
      <div>
        <strong>
          <bdi>{personal && !signedIn ? (en ? "Personal assistant" : "Asistente personal") : client}</bdi>
        </strong>
        {personal && signedIn && (
          <p>
            {en
              ? "You chose this name. Check the return address in your assistant before continuing."
              : "Tú elegiste este nombre. Comprueba la dirección de retorno en tu asistente antes de continuar."}
          </p>
        )}
        <p className="metadata">
          {en ? "Return address" : "Dirección de retorno"} · <bdi dir="ltr">{redirect}</bdi>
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
        {en
          ? "One trip for one hour. Revoke in My trips → Assistants."
          : "Un viaje durante una hora. Revoca el acceso en Mis viajes → Asistentes."}
      </p>
      <form className="stack" data-confirm={confirm} inert={pending} onSubmit={decide}>
        {choose ? (
          <>
            <div>
              <label htmlFor="trip">{en ? "Trip" : "Viaje"}</label>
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
                <option value="">{en ? "Choose one trip" : "Elige un viaje"}</option>
                {trips.map((t) => (
                  <option key={t.id} data-allowed={t.allowed.join(" ")} value={t.id}>
                    {t.title} · {t.day} · {t.name}
                    {t.demo && (en ? " · Example" : " · Ejemplo")}
                  </option>
                ))}
              </select>
            </div>
            {/* Changing trips clears all write permissions, including ones shared by both trips. */}
            <fieldset key={trip}>
              <legend>{en ? "Permissions requested" : "Permisos solicitados"}</legend>
              <p className="metadata">{en ? "Choose only what you need." : "Marca solo lo que necesites."}</p>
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
                {en
                  ? "You’ll confirm your identity in Account before connecting."
                  : "Antes de conectar, confirmarás tu identidad en Account."}
              </p>
            )}
          </>
        ) : signedIn ? (
          <p>
            {en
              ? "No eligible trips. Create a trip or request fewer permissions in your assistant."
              : "No tienes viajes con estos permisos. Crea un viaje o solicita menos permisos en tu asistente."}
          </p>
        ) : provider ? (
          <button name="allow" value="login">
            {en ? "Sign in with Account" : "Entrar con Account"}
          </button>
        ) : retryUrl ? (
          <a href={retryUrl}>{en ? "Continue with my local session" : "Continuar con mi sesión local"}</a>
        ) : (
          <a href="/">{en ? "Open TripPanel and create a trip" : "Abre TripPanel y crea un viaje"}</a>
        )}
        <div className="actions">
          {choose && (
            <button className="primary" name="allow" value="yes">
              {en ? "Allow for one hour" : "Permitir durante una hora"}
            </button>
          )}
          <button name="allow" value="no" formNoValidate>
            {en ? "Decline" : "Denegar"}
          </button>
        </div>
      </form>
      <p role="alert">{error}</p>
    </main>
  );
}

const root = document.getElementById("consent");
if (root?.dataset.props) createRoot(root).render(<Consent {...JSON.parse(root.dataset.props)} />);
