import { useLayoutEffect, useRef, useState, type SubmitEvent } from "react";
import { api, asError } from "./client";
import { tr } from "./i18n";
import type { Credential } from "./model";

export interface PersonalClient {
  id: string;
  label: string;
  redirect: string;
}
interface Props {
  clients: string[];
  personal: PersonalClient[];
  credentials: Credential[];
  hasTrip: boolean;
  single: boolean;
  refresh: () => Promise<boolean | undefined>;
  changed: (client: PersonalClient, remove: boolean) => void;
}
const endpoint = "/api/credentials/clients";
const server = () => location.origin + "/mcp";
const chatGPTReturn = "https://chatgpt.com/connector_platform_oauth_redirect";

function Copy({ label, value }: { label: string; value: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(tr("Copiado"));
    } catch {
      box.current?.focus();
      box.current?.select();
      setMessage(tr("Texto seleccionado. Usa el comando Copiar de tu dispositivo."));
    }
  }
  return (
    <div className="setup-code">
      <label>
        {label}
        <textarea
          ref={box}
          dir="ltr"
          readOnly
          rows={value.split("\n").length}
          value={value}
          spellCheck={false}
        />
      </label>
      <button type="button" aria-label={tr("Copiar {label}", { label })} onClick={copy}>
        {tr("Copiar")}
      </button>
      <small role="status">{message}</small>
    </div>
  );
}

function ChatGPTSetup({ id }: { id?: string }) {
  const serverSteps = (
    <>
      <p>
        {tr(
          "En ChatGPT, abre Plugins → Añadir → Añadir servidor MCP personalizado. Pega esta URL y elige OAuth."
        )}
      </p>
      <Copy label={tr("URL del servidor")} value={server()} />
      <p>
        {tr(
          "En los ajustes avanzados de OAuth, cambia el registro automático por «User-Defined OAuth Client»."
        )}
      </p>
      <p>{tr("Comprueba que «Callback URL» coincide exactamente con esta dirección.")}</p>
      <code dir="ltr">{chatGPTReturn}</code>
    </>
  );
  return (
    <>
      {location.protocol !== "https:" && (
        <p className="setup-local">
          {tr(
            "ChatGPT necesita una URL HTTPS accesible. Esta dirección local solo sirve para revisar la guía."
          )}
        </p>
      )}

      {id ? (
        <>
          <p>
            {tr(
              "Pega el identificador en «OAuth client ID». Deja el secreto vacío y el método de autenticación en «none»."
            )}
          </p>
          <Copy label={tr("Identificador público (client_id)")} value={id} />
          <p>
            {tr(
              "Para empezar con lectura, deja solo «read» en los permisos predeterminados. Crea el plugin privado y continúa a TripPanel."
            )}
          </p>

          <details>
            <summary>{tr("Revisar servidor y dirección de retorno")}</summary>
            {serverSteps}
          </details>
        </>
      ) : (
        <>
          {serverSteps}
          <p className="metadata">
            {tr("Si es distinta, vuelve y elige «Otro asistente» para introducir la que te muestra ChatGPT.")}
          </p>
        </>
      )}
    </>
  );
}
function Guide({ id, personal }: { id: string; personal?: PersonalClient }) {
  if (personal?.redirect === chatGPTReturn) return <ChatGPTSetup id={id} />;
  if (id === "codex")
    return (
      <>
        <p>
          {tr(
            "Añade este bloque a ~/.codex/config.toml. Si ya existe la sección de TripPanel, actualízala sin duplicarla."
          )}
        </p>
        <Copy
          label={tr("Configuración de Codex")}
          value={`[mcp_servers.trippanel]
url = "${server()}"
[mcp_servers.trippanel.oauth]
callback_port = 48191`}
        />
        <Copy
          label={tr("Iniciar sesión desde la terminal")}
          value="codex mcp login trippanel --scopes read --oauth-client-registration dcr"
        />
      </>
    );
  if (id === "claude-code")
    return (
      <>
        <p>{tr("Ejecuta estos comandos en la terminal, desde el proyecto donde usarás Claude Code.")}</p>
        <Copy
          label={tr("Añadir el servidor")}
          value={`claude mcp add --transport http trippanel ${server()} --client-id claude-code --callback-port 48193`}
        />
        <Copy label={tr("Iniciar sesión desde la terminal")} value="claude mcp login trippanel" />
        <p className="metadata">
          {tr("Claude Code puede pedir más permisos. Puedes dejar marcada solo la lectura.")}
        </p>
        <details>
          <summary>{tr("¿Claude Code pide iniciar sesión otra vez?")}</summary>
          <p>
            {tr(
              "Desde el mismo proyecto y con el mismo perfil, ejecuta «claude mcp get trippanel». En macOS conserva tu carpeta personal y usa CLAUDE_CONFIG_DIR si necesitas separar perfiles."
            )}
          </p>
        </details>
      </>
    );
  return (
    <>
      <p>
        {tr(
          "En tu asistente añade un servidor MCP por HTTP con OAuth. Usa PKCE S256 y deja vacío el secreto de cliente."
        )}
      </p>
      <Copy label={tr("URL del servidor")} value={server()} />
      <Copy label={tr("Identificador público (client_id)")} value={id} />
      {personal && (
        <p className="metadata">
          {tr("Retorno registrado")} · <bdi dir="ltr">{personal.redirect}</bdi>
        </p>
      )}
    </>
  );
}

function Choice({
  id,
  label,
  hint,
  choose,
}: {
  id: string;
  label: string;
  hint: string;
  choose: () => void;
}) {
  const shape =
    id === "codex"
      ? "m7 7 5 5-5 5m6 0h5"
      : id === "claude-code"
        ? "M12 3v18M3 12h18M5.6 5.6l12.8 12.8m0-12.8L5.6 18.4"
        : id === "chatgpt:"
          ? "M6 18l-2 3v-6a8 8 0 0 1 8-12 8 8 0 1 1-6 15M8 11h8m-8 3h5"
          : id === "add:"
            ? "M12 5v14M5 12h14"
            : "M9 15l6-6M8 10l-3 3a4 4 0 0 0 6 6l3-3m2-2 3-3a4 4 0 0 0-6-6l-3 3";
  return (
    <button type="button" className="setup-option" data-client={id} onClick={choose}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={shape} />
      </svg>
      <span>
        <bdi>{label}</bdi>
        <small dir="auto">{hint}</small>
      </span>
      <span aria-hidden="true">›</span>
    </button>
  );
}

export function AssistantSetup({ clients, personal, credentials, hasTrip, single, refresh, changed }: Props) {
  const [selected, setSelected] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [checked, setChecked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trust = useRef<HTMLInputElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const previousStep = useRef({ selected, removing });
  // Move focus as React commits the new step. A later frame can interrupt
  // typing, especially when WebKit is busy. Refreshes keep the current focus.
  useLayoutEffect(() => {
    const previous = previousStep.current;
    previousStep.current = { selected, removing };
    if (previous.selected !== selected || (removing && !previous.removing)) {
      heading.current?.focus();
    } else if (previous.removing && !removing) {
      removeButton.current?.focus();
    }
  }, [selected, removing]);
  const registered = personal.find((c) => c.id === selected);
  const add = selected === "add:";
  const chatGPT = selected === "chatgpt:";
  const available = clients.includes(selected) || !!registered;
  const label =
    registered?.label ??
    (selected === "codex" ? "Codex" : selected === "claude-code" ? "Claude Code" : selected);
  // The API returns the most recent connection first. An older session's
  // usage must not be taken as evidence that a new client has connected.
  const active = credentials.find(
    (c) => c.clientId === selected && (c.status === "active" || c.status === "limited")
  );
  const used = !!active?.used;
  const others = clients.filter((id) => id !== "codex" && id !== "claude-code");
  function choose(id: string, message = "") {
    setSelected(id);
    setRemoving(false);
    setNotice(message);
    setError("");
    setChecked(false);
  }
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const client = await api<PersonalClient>(endpoint, {
        label: chatGPT ? "ChatGPT" : fields.get("assistantName"),
        redirect: chatGPT ? chatGPTReturn : fields.get("callback"),
        confirmed: fields.has("trust"),
      });
      changed(client, false);
      choose(client.id, tr("Asistente registrado. Aún tienes que autorizar un viaje."));
    } catch (e) {
      setError(asError(e).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(client: PersonalClient) {
    setBusy(true);
    setError("");
    try {
      await api(endpoint + "/" + encodeURIComponent(client.id) + "/remove", { confirmed: true });
      changed(client, true);
      choose("", tr("Asistente eliminado y accesos revocados."));
    } catch (e) {
      setError(asError(e).message);
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    setBusy(true);
    setNotice("");
    try {
      setChecked(!!(await refresh()));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="oauth-setup setup-guide" aria-labelledby="setup-title">
      <div className="setup-nav">
        {selected ? (
          <button type="button" disabled={busy} onClick={() => choose("")}>
            ‹ {tr("Volver")}
          </button>
        ) : (
          <span>OAuth</span>
        )}
        <span>{tr("1 viaje · 1 hora")}</span>
      </div>
      <h3 id="setup-title" ref={heading} tabIndex={-1}>
        {!selected ? (
          tr("Conecta tu asistente")
        ) : chatGPT ? (
          "ChatGPT"
        ) : add ? (
          tr("Registra tu asistente")
        ) : available ? (
          <bdi>{label}</bdi>
        ) : (
          tr("Asistente no disponible.")
        )}
      </h3>
      <p role="status" className="setup-notice">
        {!active && notice}
      </p>
      {!hasTrip && <p className="metadata">{tr("Primero crea un viaje o acepta una invitación.")}</p>}
      {!selected ? (
        <>
          <p>
            {tr("Elige dónde usar TripPanel. Tú decides qué viaje compartir y qué puede hacer el asistente.")}
          </p>
          <div className="setup-choices">
            {!personal.some((c) => c.redirect === chatGPTReturn) && (
              <Choice
                id="chatgpt:"
                label="ChatGPT"
                hint={tr("Conecta desde ChatGPT en la web")}
                choose={() => choose("chatgpt:")}
              />
            )}
            <Choice
              id="codex"
              label="Codex"
              hint={tr("Configura la terminal de Codex")}
              choose={() => choose("codex")}
            />
            <Choice
              id="claude-code"
              label="Claude Code"
              hint={tr("Conecta desde tu proyecto")}
              choose={() => choose("claude-code")}
            />
            <Choice
              id="add:"
              label={tr("Otro asistente")}
              hint={tr("Registra tu propio cliente MCP")}
              choose={() => choose("add:")}
            />
          </div>
          {personal.length > 0 && (
            <>
              <h4>{tr("Tus asistentes guardados")}</h4>
              {personal.map((c) => (
                <Choice key={c.id} id={c.id} label={c.label} hint={c.redirect} choose={() => choose(c.id)} />
              ))}
            </>
          )}
          {others.length > 0 && (
            <>
              <h4>{tr("Otros clientes registrados")}</h4>
              {others.map((id) => (
                <Choice
                  key={id}
                  id={id}
                  label={id}
                  hint={tr("Ver configuración")}
                  choose={() => choose(id)}
                />
              ))}
            </>
          )}
        </>
      ) : chatGPT ? (
        <>
          <ChatGPTSetup />
          <form onSubmit={submit} className="setup-form">
            <label className="check">
              <input type="checkbox" name="trust" required />
              <span>{tr("He comprobado que el retorno de ChatGPT coincide.")}</span>
            </label>
            <button className="primary" type="submit" disabled={busy}>
              {tr("Registrar y ver configuración")}
            </button>
          </form>
        </>
      ) : add ? (
        <>
          <p>
            {tr(
              "Tu asistente debe admitir MCP por HTTP, OAuth con PKCE S256 y un identificador de cliente público que puedas introducir tú."
            )}
          </p>
          <details>
            <summary>{tr("¿Dónde encuentro el retorno?")}</summary>
            <p>
              {tr(
                "En los ajustes OAuth del asistente, busca «Redirect URI» o «Callback URL». Si solo admite registro automático o exige un secreto, esta opción no es compatible."
              )}
            </p>
            <Copy label={tr("URL del servidor")} value={server()} />
          </details>
          <form onSubmit={submit} className="setup-form" onInput={() => setError("")}>
            <label>
              {tr("Nombre para reconocerlo")}
              <input
                autoComplete="off"
                name="assistantName"
                required
                maxLength={48}
                placeholder={tr("Ej. Agenda de viaje")}
              />
            </label>
            <label>
              {tr("Dirección de retorno exacta")}
              <input
                name="callback"
                onChange={() => {
                  if (trust.current) trust.current.checked = false;
                }}
                type="url"
                required
                maxLength={1024}
                autoComplete="off"
                spellCheck={false}
                dir="ltr"
                placeholder="https://example.com/callback"
                aria-describedby="return-help"
              />
            </label>
            <small id="return-help">
              {tr("Usa HTTPS con ruta o localhost con puerto. No pegues claves, parámetros ni fragmentos.")}
            </small>
            <label className="check">
              <input type="checkbox" name="trust" ref={trust} required />
              <span>
                {tr("He copiado esta dirección desde un asistente de confianza y he comprobado el destino.")}
              </span>
            </label>
            <button className="primary" type="submit" disabled={busy}>
              {tr("Registrar y ver configuración")}
            </button>
          </form>
        </>
      ) : (
        available && (
          <>
            {removing && registered ? (
              <>
                <p>
                  {tr(
                    "Se revocarán sus conexiones en todos tus viajes, incluidos los accesos pendientes. Para volver a usarlo necesitarás otro identificador."
                  )}
                </p>
                <p>
                  <bdi dir="ltr">{registered.redirect}</bdi>
                </p>
                <div className="actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRemoving(false);
                      setError("");
                    }}
                  >
                    {tr("Cancelar")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="setup-danger"
                    onClick={() => remove(registered)}
                  >
                    {tr("Eliminar y revocar")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <h4>1 · {tr("Configura el asistente")}</h4>
                <Guide key={selected} id={selected} personal={registered} />
                <h4>2 · {tr("Autoriza un viaje")}</h4>
                <p>
                  {tr(
                    "Inicia la conexión desde el asistente. En TripPanel elige un viaje, revisa los permisos y confirma. Para renovar el acceso, repite este paso."
                  )}
                </p>
                <h4>3 · {tr("Comprueba el acceso")}</h4>
                <p>{tr("Pídele al asistente que consulte tus viajes en TripPanel. Después vuelve aquí.")}</p>
                <button type="button" className="primary" disabled={busy} onClick={check}>
                  {tr("Comprobar conexión")}
                </button>
                <p role="status" data-verification="" className={used ? "setup-notice" : ""}>
                  {used
                    ? tr("Conexión verificada. TripPanel ha respondido correctamente al asistente.")
                    : active
                      ? tr("Acceso autorizado. Aún no hemos recibido una petición del asistente.")
                      : checked
                        ? single
                          ? tr(
                              "No hay una conexión activa en este viaje. Revisa el viaje elegido al autorizar."
                            )
                          : tr(
                              "Sin conexión activa. Inicia sesión desde el asistente y comprueba el retorno."
                            )
                        : ""}
                  {active?.tripTitle && (
                    <>
                      {" "}
                      · <bdi>{active.tripTitle}</bdi>
                    </>
                  )}
                </p>
                {registered && (
                  <button
                    ref={removeButton}
                    type="button"
                    className="setup-danger"
                    disabled={busy}
                    onClick={() => {
                      setRemoving(true);
                      setNotice("");
                    }}
                  >
                    {tr("Eliminar asistente")}
                  </button>
                )}
              </>
            )}
          </>
        )
      )}
      <p role="alert">{error}</p>
    </section>
  );
}
