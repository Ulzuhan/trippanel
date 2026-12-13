"""OAuth para clientes públicos de MCP registrados por el operador. Un viaje por concesión."""

import base64
import hashlib
import hmac
import json
import os
import re
from html import escape
from urllib.parse import parse_qs, urlencode, urlsplit

import assistant_api
import identity
import store

RESOURCE = "/.well-known/oauth-protected-resource/mcp"
RESOURCE_ROOT = "/.well-known/oauth-protected-resource"
METADATA = "/.well-known/oauth-authorization-server"
AUTHORIZE = "/oauth/authorize"
TOKEN = "/oauth/token"
REGISTER = "/oauth/register"
PATHS = {RESOURCE, RESOURCE_ROOT, METADATA, AUTHORIZE, TOKEN, REGISTER}
SCOPE = ("read", "contribute", "review")
TTL = 3600
PREFIX = "mcp-consent:"


def unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Campo repetido en la configuración del cliente MCP.")
    return obj


def registrations():
    """No se descargan metadatos ni se aceptan redirecciones elegidas por el visitante."""
    clients = json.loads(os.environ.get("TRIPPANEL_MCP_CLIENTS", "{}"), object_pairs_hook=unique_fields)
    if not isinstance(clients, dict):
        raise ValueError("TRIPPANEL_MCP_CLIENTS debe ser un objeto JSON.")
    for name, uri in clients.items():
        if (not re.fullmatch(r"[a-zA-Z0-9._-]{1,60}", name) or not isinstance(uri, str)
                or not uri.isascii() or any(c in uri for c in "?#*") or not identity.valid_url(uri).path):
            raise ValueError("Comprueba el nombre y el retorno de cada cliente MCP.")
    return clients


def registered_client(data, clients):
    """El cliente puede descubrir su registro público sin modificar la lista del operador."""
    if not isinstance(data, dict):
        return {"error": "invalid_client_metadata"}
    redirects = data.get("redirect_uris")
    if not isinstance(redirects, list) or len(redirects) != 1:
        return {"error": "invalid_redirect_uri"}
    matches = [name for name, uri in clients.items() if uri == redirects[0]]
    if len(matches) != 1:
        return {"error": "invalid_redirect_uri"}
    scope = data.get("scope", "read")
    grants = data.get("grant_types", ["authorization_code"])
    if (data.keys() & {"client_id", "client_secret", "client_assertion", "software_statement"}
            or data.get("token_endpoint_auth_method", "none") != "none"
            or data.get("response_types", ["code"]) != ["code"]
            or grants not in (["authorization_code"], ["authorization_code", "refresh_token"],
                              ["refresh_token", "authorization_code"])
            or not isinstance(scope, str) or not scope.split() or not set(scope.split()) <= set(SCOPE)):
        return {"error": "invalid_client_metadata"}
    # Algunos SDK solicitan también refresh_token por defecto. El registro indica el
    # único tipo concedido y nunca devuelve nombres o enlaces enviados por el cliente.
    return {"client_id": matches[0], "redirect_uris": [clients[matches[0]]],
            "token_endpoint_auth_method": "none", "response_types": ["code"],
            "grant_types": ["authorization_code"], "scope": " ".join(sorted(set(scope.split())))}


def origin(handler):
    return handler.provider.cfg.origin if handler.provider else "http://" + handler.headers["Host"]


def metadata(base, path):
    if path in (RESOURCE, RESOURCE_ROOT):
        return {"resource": base + "/mcp", "authorization_servers": [base],
                "bearer_methods_supported": ["header"], "scopes_supported": SCOPE}
    return {"issuer": base, "authorization_endpoint": base + AUTHORIZE, "token_endpoint": base + TOKEN,
            "registration_endpoint": base + REGISTER,
            "response_types_supported": ["code"], "grant_types_supported": ["authorization_code"],
            "token_endpoint_auth_methods_supported": ["none"], "code_challenge_methods_supported": ["S256"],
            "scopes_supported": SCOPE, "authorization_response_iss_parameter_supported": True}


def params(raw):
    if len(raw) > 8192:
        return {}
    try:
        values = parse_qs(raw, max_num_fields=16, keep_blank_values=True, strict_parsing=True, errors="strict")
    except ValueError:
        return {}
    if any(len(v) != 1 for v in values.values()):
        return {}
    return {k: v[0] for k, v in values.items()}


def valid_request(query, clients, base):
    client = query.get("client_id")
    return (client in clients and clients[client] == query.get("redirect_uri")
            and query.get("response_type") == "code" and query.get("resource") == base + "/mcp"
            and query.get("code_challenge_method") == "S256"
            and re.fullmatch(r"[\w-]{43}", query.get("code_challenge", ""), re.ASCII)
            and 0 < len(query.get("state", "")) <= 1024
            and set() < set(query.get("scope", "read").split()) <= set(SCOPE))


def redirect(query, **values):
    return query["redirect_uri"] + "?" + urlencode({
        **values, "state": query["state"], "iss": query["resource"].removesuffix("/mcp"),
    })


def issue_code(db, query, credential):
    code = store.key()
    # La recogida de claves manuales no puede canjear el código. Nunca guardamos el código en claro.
    db.execute("UPDATE assistant_credentials SET secret=?,expires=unixepoch()+90 WHERE id=?",
               (store.digest(store.key()), credential))
    db.execute("INSERT INTO mcp_grants VALUES (?,?,?,?,?,?,unixepoch()+90)",
               (credential, query["client_id"], query["redirect_uri"], query["resource"],
                query["code_challenge"], store.digest(code)))
    return redirect(query, code=code)


def complete(db, handler, result):
    continuation = result.get("continuation", "")
    if not continuation.startswith(PREFIX):
        return assistant_api.authorized(db, handler.provider.cfg, result)
    query = json.loads(continuation[len(PREFIX):])
    if not valid_request(query, handler.server.mcp_clients, origin(handler)):
        raise store.Problem(403, "Origen no permitido.")
    credential = assistant_api.authorized(db, handler.provider.cfg, result, return_id=True)
    return issue_code(db, query, credential)


def redeem(db, values, clients, base, binding):
    client = values.get("client_id")
    if values.get("grant_type") != "authorization_code":
        return {"error": "unsupported_grant_type"}
    if client not in clients or values.keys() & {"client_secret", "client_assertion", "client_assertion_type"}:
        return {"error": "invalid_client"}
    verifier = values.get("code_verifier", "")
    if not re.fullmatch(r"[a-zA-Z0-9._~-]{43,128}", verifier):
        return {"error": "invalid_grant"}
    row = db.execute("""
        SELECT g.*, c.scopes, m.role FROM mcp_grants g
        JOIN assistant_credentials c ON c.id=g.credential
        JOIN members m ON c.trip=m.trip AND m.session=c.principal
        WHERE g.code=? AND g.expires>unixepoch() AND c.expires>unixepoch()
        AND c.binding=? AND c.suspended IS NULL""", (store.digest(values.get("code", "")), binding)).fetchone()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    if (not row or row["client"] != client or row["redirect"] != clients[client]
            or row["redirect"] != values.get("redirect_uri")
            or row["resource"] != base + "/mcp" or row["resource"] != values.get("resource")
            or not hmac.compare_digest(challenge, row["challenge"])
            or not set(json.loads(row["scopes"])) <= assistant_api.GRANTS[row["role"]]):
        return {"error": "invalid_grant"}
    token = "tpo_" + store.key()
    db.execute("UPDATE mcp_grants SET code=NULL WHERE credential=?", (row["credential"],))
    db.execute("UPDATE assistant_credentials SET secret=?,expires=unixepoch()+? WHERE id=?",
               (store.digest(token), TTL, row["credential"]))
    return {"access_token": token, "token_type": "Bearer", "expires_in": TTL,
            "scope": " ".join(json.loads(row["scopes"]))}


def check_resource(db, handler, credential):
    grant = db.execute("SELECT * FROM mcp_grants WHERE credential=?", (credential,)).fetchone()
    if not grant or (grant["resource"] != origin(handler) + "/mcp"
                  or getattr(handler.server, "mcp_clients", {}).get(grant["client"]) != grant["redirect"]):
        raise store.Problem(401, "Se requiere una credencial de asistente vigente.")


def consent_page(handler, db, query, principal, scopes):
    en = handler.lang == "en"
    title = "Connect assistant" if en else "Conectar asistente"
    limit = ("One trip for one hour. Revoke in My trips → Assistants." if en else
             "Un viaje durante una hora. Revoca el acceso en Mis viajes → Asistentes.")
    labels = {
        "read": "Read traveller names, schedules and changes" if en else "Consultar nombres de viajeros, horarios y cambios",
        "contribute": "Add bookings, import emails, propose changes or cancellations and add or replace your documents, choosing which travellers to share them with" if en else
                      "Añadir reservas, importar correos, proponer cambios o cancelaciones y añadir o sustituir tus documentos eligiendo con qué viajeros compartirlos",
        "review": "Approve changes and cancellations in TripPanel" if en else "Aprobar cambios y cancelaciones en TripPanel",
    }
    choices = [s for s in SCOPE if s in scopes]
    permissions = "<ul>" + "".join(f"<li>{labels[s]}</li>" for s in choices) + "</ul>"
    demo = " · " + ("Example" if en else "Ejemplo")
    trips = [f'<option data-allowed="{" ".join(sorted(assistant_api.GRANTS[r["role"]]))}" value="{escape(r["id"])}">{escape(r["title"])} · {escape(r["day"])} · {escape(r["name"])}{demo if r["demo"] else ""}</option>'
             for r in db.execute("""SELECT t.id,t.title,t.day,t.demo,m.role,m.name FROM trips t JOIN members m
                                   ON m.trip=t.id WHERE m.session=? ORDER BY t.rowid DESC""", (principal,))
             if set(scopes) & assistant_api.GRANTS[r["role"]]]
    decision = ""
    if principal and trips:
        decision = ('<button class="primary" name="allow" value="yes">' +
                    ("Allow for one hour" if en else "Permitir durante una hora") + "</button>")
        permissions = ""
        checks = "".join(
            f'<label class="check"><input type="checkbox" name="scopes" value="{s}"'
            + (" checked" if s == "read" else "") + f">{labels[s]}</label>" for s in choices
        )
        explanation = ("Choose only what you need." if en else "Marca solo lo que necesites.")
        confirmation = ""
        if handler.provider:
            confirmation = ("<p>" + ("You’ll confirm your identity in Account before connecting." if en else
                            "Antes de conectar, confirmarás tu identidad en Account.") + "</p>")
        controls = f"""<div><label for="trip">{'Trip' if en else 'Viaje'}</label><select id="trip" name="trip" required>
        <option value="">{'Choose one trip' if en else 'Elige un viaje'}</option>{''.join(trips)}</select></div>
        <fieldset><legend>{'Permissions requested' if en else 'Permisos solicitados'}</legend>
        <p class="metadata">{explanation}</p>{checks}</fieldset>
        {confirmation}"""
    elif principal:
        controls = "<p>" + ("No eligible trips. Create a trip or request fewer permissions in your assistant." if en else
                            "No tienes viajes con estos permisos. Crea un viaje o solicita menos permisos en tu asistente.") + "</p>"
    elif handler.provider:
        controls = '<button name="allow" value="login">' + ("Sign in with Account" if en else "Entrar con Account") + "</button>"
    elif "retry" in query:
        controls = '<a href="/">' + ("Open TripPanel and create a trip" if en else "Abre TripPanel y crea un viaje") + "</a>"
    else:
        controls = '<a href="/oauth/authorize?retry=1&amp;' + escape(urlencode(query)) + '">' + (
            "Continue with my local session" if en else "Continuar con mi sesión local") + "</a>"
    # Vincula el consentimiento a la sesión que vio los nombres de viajeros y los permisos.
    nonce = session_nonce(handler, query)
    return f"""<!doctype html><html lang="{handler.lang}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>{title} · TripPanel</title>
    <link rel="stylesheet" href="/style.css"><script src="/mcp-consent.js" defer></script>
    <main class="panel stack mcp-consent"><div class="brand"><span class="mark" aria-hidden="true"></span> TripPanel</div>
    <h1>{title}</h1><div><strong>{escape(query['client_id'])}</strong>
    <p class="metadata">{'Return address' if en else 'Dirección de retorno'} · <bdi dir="ltr">{escape(query['redirect_uri'])}</bdi></p></div>
    {permissions}<p>{limit}</p>
    <form class="stack" data-confirm="{nonce}">{controls}
    <div class="actions">{decision}
    <button name="allow" value="no" formnovalidate>{'Decline' if en else 'Denegar'}</button></div></form>
    <p role="alert"></p></main></html>"""


def session_nonce(handler, query):
    name = handler.provider.cfg.cookie("account") if handler.provider else "tp_session"
    return hmac.new(handler.cookie_value(name).encode(), json.dumps(query, sort_keys=True).encode(), "sha256").hexdigest()


def route(handler, db, path, write):
    clients, base = handler.server.mcp_clients, origin(handler)

    def respond(data, status=200):
        handler.send(status, json.dumps(data), "application/json")

    if path in (METADATA, RESOURCE, RESOURCE_ROOT) and not write:
        return respond(metadata(base, path))
    if path in (REGISTER, TOKEN) and write:
        if "Authorization" in handler.headers:
            return respond({"error": "invalid_client"}, 400)
        expected = "application/json" if path == REGISTER else "application/x-www-form-urlencoded"
        try:
            size = int(handler.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192 or handler.headers.get_content_type() != expected:
                raise ValueError()
            body = handler.rfile.read(size)
            if path == REGISTER:
                data = registered_client(json.loads(body.decode("utf-8"), object_pairs_hook=unique_fields), clients)
                return respond(data, 400 if "error" in data else 201)
            values = params(body.decode("ascii"))
            if not values:
                raise ValueError()
        except (ValueError, RecursionError):
            return respond({"error": "invalid_request"}, 400)
        db.execute("BEGIN IMMEDIATE")
        data = redeem(db, values, clients, base, handler.provider.cfg.binding if handler.provider else "local")
        db.commit()
        return respond(data, 400 if "error" in data else 200)
    query = params(urlsplit(handler.path).query)
    if path != AUTHORIZE or not valid_request(query, clients, base):
        return respond({"error": "invalid_request"}, 400)
    scopes = sorted(set(query.get("scope", "").split()) or {"read"})
    if not write:
        try:
            principal = handler.session(db)
        except store.Problem:
            principal = None
        return handler.send(200, consent_page(handler, db, query, principal, scopes), "text/html; charset=utf-8")
    data = handler.body()
    if handler.headers.get("Origin") != base:
        return respond({"error": "invalid_request"}, 403)
    if data.get("allow") == "no":
        return respond({"url": redirect(query, error="access_denied")})
    if data.get("allow") == "login" and handler.provider:
        url, browser = handler.provider.start(db, AUTHORIZE + "?" + urlencode(query))
        handler.account_cookie("login", browser, 600)
    else:
        if data.get("allow") != "yes" or data.get("confirm") != session_nonce(handler, query):
            return respond({"error": "invalid_request"}, 403)
        db.execute("BEGIN IMMEDIATE")
        principal = handler.session(db)
        trip = store.field(data, "trip", required=True)
        member = store.get_member(db, trip, principal)
        label, scopes = assistant_api.requested(
            {"label": "OAuth · " + query["client_id"], "scopes": data.get("scopes", ["read"])},
            assistant_api.GRANTS[member["role"]] & set(scopes))
        db.execute("DELETE FROM assistant_credentials WHERE id IN (SELECT credential FROM mcp_grants) AND expires<=unixepoch()")
        if handler.provider:
            db.commit()
            url, browser = handler.provider.start(db, PREFIX + json.dumps(query), assistant=(principal, trip, label, scopes))
            handler.account_cookie("login", browser, 600)
        else:
            credential = assistant_api.issue(db, principal, trip, label, scopes)["id"]
            url = issue_code(db, query, credential)
    db.commit()
    return respond({"url": url})
