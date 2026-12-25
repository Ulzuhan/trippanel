import { type Credential, type Fields } from "./model";
import { TripI18n, tr } from "./i18n";
import { button, form, control } from "./ui";
import { ensure, api, asError, feedback } from "./client";
import { copyLinkField } from "./sharing";
import { workspace, dialog, me, currentTrip, route } from "./workspace";
import { modal } from "./dialog";
import { renderInto } from "./dom";
import { GrantControls } from "./GrantControls";
import { AssistantSetup, type PersonalClient } from "./AssistantSetup";
interface AssistantSettings {
  recheckMinutes?: number;
  credentials: Credential[];
  accountCredentials?: Credential[];
  oauth: boolean;
  clients: string[];
  personalClients?: PersonalClient[];
  tripTitle: string;
  role: string;
}
export interface Center extends HTMLElement {
  credentials: Credential[];
  connectionVersion: number;
  tripTitle: string;
  setup: Pick<AssistantSettings, "oauth" | "clients" | "personalClients">;
}
function assistantList(credentials: Credential[], single: boolean, tripTitle: string) {
  if (!credentials.length) return <p className="metadata">{tr("Aún no hay conexiones.")}</p>;
  const day = (stamp: number) =>
    new Date(stamp * 1000).toLocaleString(TripI18n.locale(), { dateStyle: "short", timeStyle: "short" });
  const permission: Fields = {
    read: tr("Lectura de datos"),
    contribute: tr("Aportación"),
    review: tr("Aprobación de cambios"),
    manage: tr("Crear viajes y editar los tuyos"),
    delete: tr("Borrar en dos pasos los viajes que has creado"),
  };
  const here: Fields = {
    ...permission,
    manage: tr("Editar este viaje"),
    delete: tr("Borrar este viaje en dos pasos"),
  };
  const states: Fields = {
    active: tr("Activa"),
    expired: tr("Caducada"),
    suspended: tr("Suspendida"),
    limited: tr("Acceso limitado"),
  };
  return credentials.map((k) => {
    // La hora del dispositivo puede diferir de la que valida los accesos.
    const status = k.status;
    const inactive = status === "suspended" || status === "expired";
    const oauth = k.kind === "oauth";
    const global = single ? k.accountWide : !k.trip;
    const scope = global
      ? tr("Todos tus viajes")
      : single
        ? tripTitle
        : k.tripTitle || tr("Viaje no disponible");
    const contextual = single && global && !inactive;
    const rights = (inactive ? k.scopes : k.effectiveScopes || k.scopes)
      .map((key) => (contextual ? here : permission)[key])
      .join(" · ");
    const rightsTitle = inactive
      ? tr("Permisos anteriores")
      : contextual
        ? tr("Permisos en este viaje")
        : tr("Permisos actuales");
    const expiry =
      status === "expired"
        ? tr("Caducó el {date}", { date: day(k.expires) })
        : tr("Caduca el {date}", { date: day(k.expires) });
    const used = k.used ? tr("Último uso el {date}", { date: day(k.used) }) : tr("Sin uso registrado");
    const recovery =
      k.recovery === "membership"
        ? tr("Pide una invitación para recuperar el acceso al viaje.")
        : k.recovery === "registration"
          ? tr("Pide al administrador que revise el registro de este asistente.")
          : oauth
            ? tr("Para reconectar, vuelve a autorizar desde tu asistente.")
            : tr("Para reconectar, crea una clave nueva.");
    const remove =
      status === "expired"
        ? tr("Quitar")
        : global && single
          ? tr("Revocar en todos los viajes")
          : tr("Revocar");

    return (
      <div key={k.id} className="row connection">
        <div className="row-body" id={`access-${k.id}`}>
          <strong>{k.label}</strong>{" "}
          <span className={`pill ${status === "active" ? "" : "amber"}`}>{states[status]}</span>
          <small>
            {oauth ? "OAuth" : tr("Clave manual")} · {scope}
          </small>
          <small>
            {rightsTitle} · {rights || tr("Sin permisos")}
          </small>
          <small>
            {expiry} · {used}
          </small>
          {k.checked && !inactive && (
            <small>{tr("Última validación en Account · {date}", { date: day(k.checked) })}</small>
          )}
          {status === "limited" ? (
            <small>{tr("Tu papel en el viaje limita los permisos concedidos.")}</small>
          ) : (
            ""
          )}
          {inactive ? <small>{recovery}</small> : ""}
          {status === "suspended" && k.recovery ? (
            <small>{tr("Revoca esta conexión si quieres impedir que vuelva a activarse.")}</small>
          ) : (
            ""
          )}
        </div>
        {oauth && inactive && !k.recovery
          ? button("reconnect-oauth", tr("Reconectar"), "", k.id, { description: "access-" + k.id })
          : null}
        <GrantControls
          key={JSON.stringify([k.id, k.scopes, k.effectiveScopes, k.status])}
          grant={k}
          single={single}
          global={global}
          remove={remove}
          onReduce={(el, scopes) =>
            reduceConnection(ensure(el.closest<Center>(".assistant-center")), k, scopes)
          }
        />
      </div>
    );
  });
}
function credentialForm(single: boolean) {
  const choices = [
    [
      "read",
      single
        ? tr("Consultar viajeros, horarios y cambios")
        : tr("Consultar tus viajes, viajeros, horarios y cambios"),
    ],
    [
      "contribute",
      tr(
        "Añadir reservas, importar correos, proponer cambios o cancelaciones y añadir o sustituir tus documentos eligiendo con qué viajeros compartirlos",
      ),
    ],
    ["review", tr("Aprobar cambios y cancelaciones en TripPanel")],
  ];
  if (!single)
    choices.push(
      ["manage", tr("Crear viajes y editar los tuyos")],
      ["delete", tr("Borrar en dos pasos los viajes que has creado")],
    );
  return form(
    single ? "credential" : "account-credential",
    <>
      {control("label", tr("Nombre del asistente"), "text", "", true, { maxLength: 80 })}
      <fieldset className="full">
        <legend>{tr("Permisos")}</legend>
        {choices.map(([scope, label]) => (
          <label key={scope} className="check">
            <input type="checkbox" name="scopes" value={scope} defaultChecked={Boolean(scope === "read")} />
            {label}
          </label>
        ))}
        {single ? (
          ""
        ) : (
          <p className="metadata">
            {tr(
              "Si permites borrar, el asistente puede completar ambos pasos sin otra confirmación en la web.",
            )}
          </p>
        )}
        <p role="alert" data-permissions-error=""></p>
      </fieldset>
    </>,
    tr("Crear credencial"),
  );
}
function updateManualPermissions(center: Center, role: string, title: string) {
  center.tripTitle = title;
  ensure(center.querySelector<HTMLElement>("[data-manual-scope]")).textContent = tr(
    "Solo para {title} · 30 días",
    { title },
  );
  for (const input of center.querySelectorAll<HTMLInputElement>('input[name="scopes"]')) {
    const allowed =
      input.value === "read" ||
      role === "reviewer" ||
      (input.value === "contribute" && role === "contributor");
    if (!allowed) {
      if (input === document.activeElement)
        ensure(center.querySelector<HTMLInputElement>('input[value="read"]')).focus();
      input.checked = false;
    }
    input.disabled = !allowed;
    ensure(input.closest<HTMLElement>("label")).hidden = !allowed;
  }
}
function oauthNotice(enabled: boolean, clients: string[]) {
  if (!enabled)
    return (
      <section className="oauth-setup">
        <h3>{tr("OAuth sin configurar")}</h3>
        <p>
          {tr(
            "El administrador debe registrar tu asistente y su dirección de retorno. Mientras tanto, puedes usar una clave manual.",
          )}
        </p>
        <details>
          <summary>{tr("Información para el administrador")}</summary>
          <p>
            {tr(
              "Configura TRIPPANEL_MCP_CLIENTS en el servidor con el identificador del cliente y su URL de retorno exacta.",
            )}
          </p>
          <code>{location.origin + "/mcp"}</code>
        </details>
      </section>
    );
  return (
    <section className="oauth-setup">
      <h3>{tr("Conectar con OAuth")}</h3>
      {clients?.length ? (
        <p className="metadata">
          {tr("Clientes registrados")} · {clients.join(", ")}
        </p>
      ) : (
        ""
      )}
      <p>{tr("Añade esta URL en tu asistente como servidor MCP y elige OAuth.")}</p>
      {copyLinkField(tr("URL del servidor"), tr("Copiar URL"), "mcp", location.origin + "/mcp")}
      <p role="status" data-copy-status=""></p>
      <p>
        {tr(
          "Elige un viaje y revisa los permisos en TripPanel. El acceso dura una hora. Para renovarlo, vuelve a conectar desde el asistente.",
        )}
      </p>
      {!workspace.trips.length ? (
        <p>
          <strong>{tr("Primero crea un viaje o acepta una invitación.")}</strong>
        </p>
      ) : (
        ""
      )}
    </section>
  );
}
function renderSetup(center: Center) {
  const host = ensure(center.querySelector<HTMLElement>("[data-setup-host]"));
  const { oauth, clients, personalClients } = center.setup;
  const single = center.dataset.path !== "/api/credentials";
  const focused = host.contains(document.activeElement);
  // Keep the same React root across window focus and background refreshes.
  renderInto(
    host,
    personalClients ? (
      <AssistantSetup
        clients={clients}
        personal={personalClients}
        credentials={center.credentials}
        single={single}
        hasTrip={single || !!workspace.trips.length}
        refresh={() => updateConnections(center)}
        changed={(client, remove) => {
          if (!center.isConnected || !dialog.open || !center.setup.personalClients) return;
          ++center.connectionVersion;
          const others = center.setup.personalClients.filter((c) => c.id !== client.id);
          center.setup.personalClients = remove ? others : [client, ...others];
          if (remove) {
            center.credentials = center.credentials.filter((c) => c.clientId !== client.id);
            renderConnections(center);
          }
          renderSetup(center);
        }}
      />
    ) : (
      oauthNotice(oauth, clients)
    ),
  );
  if (focused && !host.contains(document.activeElement))
    host.querySelector<HTMLElement>("summary, [data-link], button")?.focus({ preventScroll: true });
}
export function connectionWarning(message: string) {
  const center = dialog.open && dialog.querySelector<Center>(".assistant-center");
  if (!center) return;
  ++center.connectionVersion;
  center.dataset.stale = "true";
  ensure(center.querySelector<HTMLElement>("[data-connections-warning]")).textContent = message;
}
async function reduceConnection(center: Center, k: Credential, scopes: string[]) {
  const path = ensure(center.dataset.path);
  if (path === "/api/credentials" || k.accountWide || !dialog.open || !center.isConnected) return;
  const result = await api<{ scopes: string[] }>(path + "/" + k.id + "/reduce", {
    previous: k.scopes,
    scopes,
    confirmed: true,
  });
  if (!dialog.open || !center.isConnected) return;
  ++center.connectionVersion;
  // A slower pre-edit response must not restore rights on screen. Never
  // overwrite a concurrent reduction or suspension with a broader snapshot.
  center.credentials = center.credentials.map((c) => {
    if (c.id !== k.id) return c;
    const remaining = c.scopes.filter((s) => result.scopes.includes(s));
    return {
      ...c,
      scopes: remaining,
      effectiveScopes: (c.effectiveScopes || c.scopes).filter((s) => remaining.includes(s)),
    };
  });
  const status = ensure(center.querySelector<HTMLElement>("[data-connections-status]"));
  status.textContent = tr("Permisos reducidos en este viaje.");
  status.focus();
  renderConnections(center);
  await updateConnections(center);
}
export async function updateConnections(center: Center, removeId?: string | undefined) {
  const path = ensure(center.dataset.path);
  const single = path !== "/api/credentials";
  const status = ensure(center.querySelector<HTMLElement>("[data-connections-status]"));
  if (removeId) {
    const account = center.credentials.find((k) => k.id === removeId)?.accountWide;
    const result = await api<{ provider?: string }>(
      (account ? "/api/credentials" : path) + "/" + removeId + "/revoke",
      {},
    );
    if (!dialog.open || !center.isConnected) return;
    // El POST ya confirmó la baja. Descartar lecturas en vuelo y no depender
    // de una segunda petición para retirar la conexión de la pantalla.
    ++center.connectionVersion;
    center.credentials = center.credentials.filter((k) => k.id !== removeId);
    status.textContent =
      result.provider === "closed"
        ? tr("Acceso revocado en TripPanel. Account confirmó el cierre de esta sesión.")
        : result.provider === "unconfirmed"
          ? tr(
              "Acceso revocado en TripPanel. Account no ha confirmado el cierre de la sesión delegada. Retirar la autorización completa en Account afectaría a tus otras sesiones.",
            )
          : tr("Conexión eliminada.");
  } else {
    const version = ++center.connectionVersion;
    let response;
    try {
      response = await api<AssistantSettings>(path);
    } catch (cause) {
      const error = asError(cause);
      if (!dialog.open || !center.isConnected || version !== center.connectionVersion) return;
      if (single && error.status === 404) {
        modal(tr("Viaje no disponible"), button("assistants", tr("Asistentes de todos tus viajes")));
        return;
      }
      connectionWarning(tr("No se ha podido actualizar el estado de las conexiones."));
      return;
    }
    if (!dialog.open || !center.isConnected || version !== center.connectionVersion) return;
    const {
      credentials,
      accountCredentials = [],
      oauth,
      clients,
      personalClients,
      tripTitle,
      role,
    } = response;
    ensure(center.querySelector<HTMLElement>("[data-connections-warning]")).textContent = "";
    delete center.dataset.stale;
    center.credentials = credentials.concat(accountCredentials);
    if (single) {
      updateManualPermissions(center, role ?? me().role, tripTitle ?? currentTrip().title);
      const hint = center.querySelector<HTMLElement>("[data-grant-context]");
      if (hint) hint.textContent = tr("Permisos en este viaje") + " · " + center.tripTitle;
    }
    center.setup = { oauth, clients, personalClients };
  }
  renderSetup(center);
  renderConnections(center, removeId);
  return true;
}
function renderConnections(center: Center, removeId?: string) {
  const list = ensure(center.querySelector<HTMLElement>("[data-connections]"));
  const status = ensure(center.querySelector<HTMLElement>("[data-connections-status]"));
  const single = center.dataset.path !== "/api/credentials";
  const focused =
    document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
      ? document.activeElement
      : null;
  // Reconcile in the same React tree, including the first refresh. Editing
  // survives focus changes unless the server changes the grant itself.
  renderInto(list, assistantList(center.credentials, single, center.tripTitle));
  if (removeId || (focused && !focused.isConnected)) {
    const next =
      focused?.dataset.id &&
      [...list.querySelectorAll<HTMLButtonElement>("button")].find(
        (el) => el.dataset.id === focused.dataset.id,
      );
    if (next) next.focus({ preventScroll: true });
    else status.focus();
  }
}
export async function assistantsCenter(single: boolean) {
  const generation = workspace.loadGeneration,
    context = workspace.trip?.id;
  const previous = dialog.firstElementChild,
    opened = dialog.open;
  const path = single ? route("/credentials") : "/api/credentials";
  const {
    credentials: local,
    recheckMinutes,
    accountCredentials = [],
    oauth,
    clients,
    personalClients,
    tripTitle,
    role,
  } = await api<AssistantSettings>(path);
  const credentials = local.concat(accountCredentials);
  if (
    workspace.trip?.id !== context ||
    workspace.loadGeneration !== generation ||
    opened !== dialog.open ||
    previous !== dialog.firstElementChild
  )
    return;
  const title = tripTitle ?? workspace.trip?.title;
  const existing = (
    <section>
      <h3>{tr("Tus conexiones")}</h3>
      {single && (
        <p className="tp-grant-context" data-grant-context="">
          {tr("Permisos en este viaje")} · {title}
        </p>
      )}
      {workspace.accountMode && recheckMinutes && (
        <p className="tp-grant-hint">
          {tr(
            "La revocación en TripPanel es inmediata. Al usar el asistente se vuelve a validar el acceso con Account cada {n} minutos.",
            { n: recheckMinutes },
          )}
        </p>
      )}
      <p role="status" tabIndex={-1} data-connections-status=""></p>
      <div data-connections="" />
    </section>
  );
  const setup = <div data-setup-host="" />;
  modal(
    single ? tr("Asistentes de este viaje") : tr("Asistentes"),
    <div className="assistant-center" data-path={path}>
      <p role="status" data-connections-warning=""></p>
      {credentials.length ? (
        <>
          {existing}
          {setup}
        </>
      ) : (
        <>
          {setup}
          {existing}
        </>
      )}
      <details className="manual-setup">
        <summary>{tr("Opciones avanzadas · Crear clave manual")}</summary>
        <p>
          <strong data-manual-scope="">
            {single ? "" : tr("Todos tus viajes actuales y futuros · 30 días")}
          </strong>
        </p>
        <p>{tr("El asistente actúa con tu papel en cada viaje. Marca solo lo que necesite.")}</p>
        {workspace.accountMode ? (
          <p>
            {tr(
              "Account te pedirá confirmación. Si se cierra esa sesión o pierdes acceso al grupo, tendrás que crear otra clave.",
            )}
          </p>
        ) : (
          ""
        )}
        {credentialForm(single)}
      </details>
      {single ? button("assistants", tr("Asistentes de todos tus viajes"), "text-btn") : ""}
    </div>,
  );
  const center = ensure(dialog.querySelector<Center>(".assistant-center"));
  Object.assign(center, {
    credentials,
    setup: { oauth, clients, personalClients },
    tripTitle: title,
    connectionVersion: 0,
  });
  renderConnections(center);
  renderSetup(center);
  if (single) updateManualPermissions(center, role ?? me().role, title);
  const manual = ensure(center.querySelector<HTMLDetailsElement>(".manual-setup"));
  manual.addEventListener(
    "change",
    () => (ensure(manual.querySelector<HTMLElement>("[data-permissions-error]")).textContent = ""),
  );
}
export function connectDialog(token: string) {
  modal(
    tr("Conectar por MCP"),
    <>
      <p>
        {tr(
          "En tu cliente MCP selecciona Streamable HTTP y usa estos datos. La credencial solo se muestra al crearla.",
        )}
      </p>
      <label className="tall">
        {tr("URL del servidor")}
        <input defaultValue={location.origin + "/mcp"} readOnly />
      </label>
      <label className="tall">
        {tr("Cabecera Authorization")}
        <input data-assistant-secret="" defaultValue={`Bearer ${token}`} readOnly />
      </label>
    </>,
  );
}
export async function collectAssistant(path: string) {
  try {
    const { token } = await api<{ token: string }>(path, {});
    connectDialog(token);
  } catch (cause) {
    const error = asError(cause);
    feedback(error.message);
  }
}
