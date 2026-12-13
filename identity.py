"""Cliente confidencial de KaiCorp Account y sesiones locales para la versión alojada."""

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass, field
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import store

CALLBACK = "/api/auth/callback"
LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout"
LOOPBACK = {"localhost", "127.0.0.1", "::1"}
GRANT_INFO = b"trippanel/assistant-grant/v1"


def valid_url(value, *, internal=False):
    u = urlsplit(value)
    if (
        not u.hostname
        or u.username is not None
        or u.password is not None
        or u.query
        or u.fragment
        or any(ord(c) <= 32 or c == "\\" for c in value)
        or not (
            u.scheme == "https"
            or (u.scheme == "http" and (internal or u.hostname in LOOPBACK))
        )
    ):
        raise ValueError("Comprueba las URLs de la configuración OIDC.")
    return u


def origin(u):
    return urlunsplit((u.scheme, u.netloc, "", "", ""))


@dataclass(frozen=True)
class Config:
    issuer: str
    client: str
    secret: str = field(repr=False)
    redirect: str
    internal: str
    group: str
    ttl: int
    account_url: str

    @classmethod
    def environment(cls):
        mode = os.environ.get("TRIPPANEL_AUTH_MODE", "")
        configured = any(k.startswith("TRIPPANEL_OIDC_") for k in os.environ)
        if mode in ("", "local") and not configured:
            return None
        if mode not in ("", "account"):
            raise ValueError("Modo de autenticación incompleto o desconocido.")

        def get(name):
            value = os.getenv("TRIPPANEL_OIDC_" + name, "").strip()
            if not value:
                raise ValueError("Falta TRIPPANEL_OIDC_" + name)
            return value

        issuer = get("ISSUER").rstrip("/")
        public = valid_url(issuer)
        redirect = get("REDIRECT_URI")
        callback = valid_url(redirect)
        if callback.path != CALLBACK:
            raise ValueError("La callback debe terminar en " + CALLBACK)
        internal = os.getenv("TRIPPANEL_OIDC_INTERNAL_BASE") or origin(public)
        if valid_url(internal, internal=True).path not in ("", "/"):
            raise ValueError("INTERNAL_BASE debe ser un origen.")
        ttl = int(os.getenv("TRIPPANEL_SESSION_TTL_HOURS", "2"))
        if not 1 <= ttl <= 24:
            raise ValueError("SESSION_TTL_HOURS debe estar entre 1 y 24.")
        account = os.getenv("TRIPPANEL_ACCOUNT_URL", "")
        if account:
            valid_url(account)
        return cls(
            issuer,
            get("CLIENT_ID"),
            get("CLIENT_SECRET"),
            redirect,
            internal.rstrip("/"),
            get("REQUIRED_GROUP"),
            ttl * 3600,
            account,
        )

    @property
    def origin(self):
        return origin(urlsplit(self.redirect))

    @property
    def binding(self):
        return store.digest(json.dumps([self.issuer, self.client, self.group]))

    def cookie(self, name):
        return (
            "__Host-tp_" if self.origin.startswith("https://") else "tp_dev_"
        ) + name


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_json(url, *, form=None, bearer=None):
    headers = {"Accept": "application/json"}
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    raw = urlencode(form).encode() if form is not None else None
    if raw is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    try:
        with build_opener(NoRedirect()).open(
            Request(url, data=raw, headers=headers), timeout=6
        ) as response:
            data = response.read(512 * 1024 + 1)
            if len(data) > 512 * 1024:
                raise ValueError()
            result = json.loads(data)
            if not isinstance(result, dict):
                raise TypeError()
            return result
    except (URLError, OSError, ValueError, TypeError) as exc:
        raise store.Problem(
            503, "Account no pudo completar la verificación. Vuelve a iniciar sesión."
        ) from exc


def post_form(url, form, *, bearer=None):
    """POST que distingue un rechazo de Account (4xx) de su ausencia. Estado 0 si no hubo respuesta."""
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
    }
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    try:
        with build_opener(NoRedirect()).open(
            Request(url, data=urlencode(form).encode(), headers=headers), timeout=6
        ) as response:
            status, raw = response.status, response.read(512 * 1024 + 1)
    except HTTPError as exc:
        exc.close()
        return exc.code, None
    except (URLError, OSError, ValueError):
        return 0, None
    try:
        if len(raw) > 512 * 1024:
            raise ValueError()
        result = json.loads(raw) if raw else {}
    except ValueError:
        return status, None
    return status, result if isinstance(result, dict) else None


def grant_cipher(cfg):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=GRANT_INFO)
    return AESGCM(key.derive(cfg.secret.encode()))


def seal_grant(cfg, credential, refresh):
    """Sella el refresh token de una credencial con una clave derivada del secreto del cliente."""
    nonce = os.urandom(12)
    context = json.dumps([credential, cfg.binding]).encode()
    return nonce + grant_cipher(cfg).encrypt(nonce, refresh.encode(), context)


def unseal_grant(cfg, credential, sealed):
    """Devuelve None si el sello no corresponde a esta credencial o a este cliente."""
    from cryptography.exceptions import InvalidTag

    context = json.dumps([credential, cfg.binding]).encode()
    try:
        return grant_cipher(cfg).decrypt(bytes(sealed[:12]), bytes(sealed[12:]), context).decode()
    except (InvalidTag, ValueError, TypeError, UnicodeError):
        return None


def bounded(value, limit=512):
    return (
        isinstance(value, str)
        and 0 < len(value) <= limit
        and all(ord(c) >= 32 for c in value)
    )


class Provider:
    def __init__(self, cfg):
        import jwt
        from jwt.algorithms import has_crypto

        if not has_crypto:
            raise RuntimeError("Account requiere PyJWT con soporte criptográfico.")
        self.jwt = jwt
        self.cfg = cfg
        self.cache = {}
        self.lock = threading.Lock()
        self.next_key_refresh = 0
        self._logout_unsupported = False

    def document(self, url):
        with self.lock:
            cached = self.cache.get(url)
            if cached and cached[0] > time.monotonic():
                return cached[1]
        doc = fetch_json(url)
        with self.lock:
            self.cache[url] = (time.monotonic() + 300, doc)
        return doc

    def signing_keys(self, url, kid):
        keys = self.document(url).get("keys", [])
        if isinstance(keys, list) and any(
            isinstance(k, dict) and k.get("kid") == kid for k in keys
        ):
            return keys
        with self.lock:
            if time.monotonic() < self.next_key_refresh:
                return []
            self.next_key_refresh = time.monotonic() + 5
            self.cache.pop(url, None)
        return self.document(url).get("keys", [])

    def endpoints(self):
        cfg = self.cfg
        public = origin(urlsplit(cfg.issuer))
        doc = self.document(
            cfg.internal
            + urlsplit(cfg.issuer).path
            + "/.well-known/openid-configuration"
        )
        if doc.get("issuer") != cfg.issuer:
            raise store.Problem(503, "Account anuncia otro emisor.")
        result = {}
        for key in (
            "authorization_endpoint",
            "token_endpoint",
            "userinfo_endpoint",
            "jwks_uri",
        ):
            try:
                u = valid_url(doc[key], internal=True)
            except (KeyError, ValueError, TypeError, AttributeError):
                raise store.Problem(503, "Discovery de Account incompleto.")
            if origin(u) not in (public, cfg.internal):
                raise store.Problem(
                    503, "Endpoint de Account fuera del origen configurado."
                )
            result[key] = (
                public if key == "authorization_endpoint" else cfg.internal
            ) + u.path
        return result

    def claims(self, token, jwks, *, audience, algorithms, required):
        denied = store.Problem(403, "Account no ha acreditado el acceso solicitado.")
        if not bounded(token, 32768):
            raise denied
        try:
            header = self.jwt.get_unverified_header(token)
            alg = header.get("alg")
            if alg not in algorithms or not bounded(header.get("kid"), 256):
                raise denied
            keys = self.signing_keys(jwks, header["kid"])
            if not isinstance(keys, list):
                raise denied
            keys = [
                k
                for k in keys
                if isinstance(k, dict)
                and k.get("kid") == header["kid"]
                and k.get("alg", alg) == alg
                and k.get("use", "sig") == "sig"
                and (
                    (
                        alg == "ES256"
                        and k.get("kty") == "EC"
                        and k.get("crv") == "P-256"
                    )
                    or (alg == "RS256" and k.get("kty") == "RSA")
                )
            ]
            if len(keys) != 1:
                raise denied
            key = self.jwt.PyJWK.from_dict(keys[0], algorithm=alg).key
            claims = self.jwt.decode(
                token,
                key,
                algorithms=[alg],
                issuer=self.cfg.issuer,
                audience=audience,
                options={"require": required},
            )
            if claims["iss"] != self.cfg.issuer or any(
                type(claims[k]) is not int for k in ("exp", "nbf", "iat") if k in claims
            ):
                raise denied
            return claims
        except (self.jwt.PyJWTError, ValueError, TypeError, KeyError, OverflowError):
            raise denied from None

    def exchange(self, code, pending):
        cfg = self.cfg
        endpoints = self.endpoints()
        tokens = fetch_json(
            endpoints["token_endpoint"],
            form={
                "grant_type": "authorization_code",
                "client_id": cfg.client,
                "client_secret": cfg.secret,
                "code": code,
                "redirect_uri": cfg.redirect,
                "code_verifier": pending["verifier"],
            },
        )
        identity = self.claims(
            tokens.get("id_token"),
            endpoints["jwks_uri"],
            audience=cfg.client,
            algorithms=("RS256", "ES256"),
            required=["exp", "iat", "iss", "sub", "aud", "nonce"],
        )
        sub = identity["sub"]
        if (
            not bounded(sub)
            or identity["nonce"] != pending["nonce"]
            or identity.get("azp", cfg.client) != cfg.client
            or (
                isinstance(identity["aud"], list)
                and len(identity["aud"]) > 1
                and "azp" not in identity
            )
        ):
            raise store.Problem(
                403, "La respuesta de identidad no corresponde a este acceso."
            )
        access = tokens.get("access_token")
        claims = self.access_claims(access, endpoints)
        if (
            claims["sub"] != sub
            or claims["client_id"] != cfg.client
            or not self.in_group(claims)
        ):
            raise store.Problem(
                403, "Esta cuenta necesita acceso al grupo de TripPanel."
            )
        if "at_hash" in identity:
            expected = (
                base64.urlsafe_b64encode(hashlib.sha256(access.encode()).digest()[:16])
                .rstrip(b"=")
                .decode()
            )
            if identity["at_hash"] != expected:
                raise store.Problem(
                    403, "El token de acceso no corresponde a la identidad."
                )
        info = fetch_json(endpoints["userinfo_endpoint"], bearer=access)
        if info.get("sub") != sub:
            raise store.Problem(403, "No se pudo confirmar la identidad con Account.")
        sid = identity.get("sid") or claims.get("session_id") or ""
        refresh = tokens.get("refresh_token")
        return (
            sub,
            sid if bounded(sid) else "",
            min(identity["iat"], claims["iat"]),
            min(identity["exp"], claims["exp"], int(time.time()) + cfg.ttl),
            refresh if bounded(refresh, 4096) else "",
        )

    def access_claims(self, access, endpoints):
        return self.claims(
            access,
            endpoints["jwks_uri"],
            audience="authenticated",
            algorithms=("ES256",),
            required=["iss", "aud", "sub", "exp", "iat", "client_id", "groups"],
        )

    def in_group(self, claims):
        return isinstance(claims["groups"], list) and self.cfg.group in claims["groups"]

    def renew(self, subject, refresh):
        """Renueva una concesión delegada.

        Devuelve (veredicto, refresh nuevo o None, access o None). El veredicto es
        "ok", "denied" (Account rechaza la concesión: se suspende) o "unavailable"
        (Account no responde o la respuesta es dudosa: se conserva). El refresh nuevo
        hay que guardarlo siempre, porque GoTrue ya ha rotado el anterior. El access
        solo se devuelve cuando es de este cliente, para poder cerrar su sesión.
        """
        cfg = self.cfg
        try:
            endpoints = self.endpoints()
        except store.Problem:
            return "unavailable", None, None
        status, tokens = post_form(
            endpoints["token_endpoint"],
            {
                "grant_type": "refresh_token",
                "client_id": cfg.client,
                "client_secret": cfg.secret,
                "refresh_token": refresh,
            },
        )
        # 400 and 403 are about the grant; 401, 404 and 429 are about the client or the service.
        if status in (400, 403):
            return "denied", None, None
        if status != 200 or tokens is None:
            return "unavailable", None, None
        renewed = tokens.get("refresh_token")
        if not bounded(renewed, 4096):
            return "unavailable", None, None
        access = tokens.get("access_token")
        try:
            claims = self.access_claims(access, endpoints)
        except store.Problem:
            return "unavailable", renewed, None
        if claims["client_id"] != cfg.client:
            return "denied", renewed, None
        if claims["sub"] != subject or not self.in_group(claims):
            return "denied", renewed, access
        return "ok", renewed, access

    def logout(self, access):
        """Cierra solo la sesión de ese access token. Sin scope=local, GoTrue cerraría todas."""
        if self._logout_unsupported:
            return False
        status, _ = post_form(
            self.cfg.internal + urlsplit(self.cfg.issuer).path + "/logout?scope=local",
            {},
            bearer=access,
        )
        if status == 403:
            # Desde GoTrue v2.198+, /logout rechaza tokens de cliente OAuth.
            self._logout_unsupported = True
            return False
        return 200 <= status < 300

    def close_grant(self, subject, refresh):
        """Intento sin garantía de cerrar en Account la sesión de una credencial revocada."""
        _, _, access = self.renew(subject, refresh)
        return bool(access) and self.logout(access)

    def start(self, db, continuation, assistant=None):
        cfg = self.cfg
        url = self.endpoints()["authorization_endpoint"]
        state, nonce, verifier, browser = [secrets.token_urlsafe(32) for _ in range(4)]
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM login_attempts WHERE expires<=unixepoch()")
        db.execute(
            """INSERT INTO login_attempts(state,browser,binding,nonce,verifier,continuation,expires)
               VALUES(?,?,?,?,?,?,unixepoch()+600)""",
            (
                store.digest(state),
                store.digest(browser),
                cfg.binding,
                nonce,
                verifier,
                continuation,
            ),
        )
        if assistant:
            principal, trip, label, scopes = assistant
            db.execute(
                "INSERT INTO assistant_authorizations VALUES(?,?,?,?,?)",
                (store.digest(state), principal, trip, label, json.dumps(scopes)),
            )
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode()
        )
        return url + "?" + urlencode(
            {
                "response_type": "code",
                "scope": "openid",
                "client_id": cfg.client,
                "redirect_uri": cfg.redirect,
                "state": state,
                "nonce": nonce,
                "code_challenge_method": "S256",
                "code_challenge": challenge,
            }
        ), browser

    def finish(self, db, state, browser, code):
        if not bounded(state) or not bounded(browser):
            raise store.Problem(400, "El intento de acceso ha caducado.")
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT * FROM login_attempts WHERE state=? AND binding=? AND claimed=0 AND expires>unixepoch()",
            (store.digest(state), self.cfg.binding),
        ).fetchone()
        if not row or not hmac.compare_digest(row["browser"], store.digest(browser)):
            raise store.Problem(
                400, "El intento de acceso no corresponde a este navegador."
            )
        db.execute("UPDATE login_attempts SET claimed=1 WHERE state=?", (row["state"],))
        db.commit()
        if not bounded(code, 4096):
            raise store.Problem(403, "Account no ha autorizado el acceso.")
        sub, sid, issued, expires, refresh = self.exchange(code, row)
        db.execute("BEGIN IMMEDIATE")
        assistant = db.execute(
            "SELECT * FROM assistant_authorizations WHERE state=?", (row["state"],)
        ).fetchone()
        completed = db.execute(
            "DELETE FROM login_attempts WHERE state=? AND claimed=1 AND expires>unixepoch()",
            (row["state"],),
        ).rowcount
        if not completed or expires <= int(time.time()):
            raise store.Problem(
                403, "El intento de acceso ha finalizado. Vuelve a entrar."
            )
        issuer = self.cfg.issuer
        if db.execute(
            """SELECT 1 FROM account_revocations WHERE issuer=? AND client=? AND issued>=?
               AND ((subject=? AND sid='') OR (sid<>'' AND sid=? AND (subject='' OR subject=?)))""",
            (issuer, self.cfg.client, issued, sub, sid, sub),
        ).fetchone():
            raise store.Problem(403, "Account ha cerrado esta sesión.")
        identity = db.execute(
            "SELECT principal FROM account_identities WHERE issuer=? AND subject=?",
            (issuer, sub),
        ).fetchone()
        if assistant:
            if not identity or identity[0] != assistant["principal"]:
                raise store.Problem(
                    403,
                    "Account ha acreditado otra cuenta. Entra con la misma cuenta que usas en TripPanel.",
                )
            if not refresh:
                raise store.Problem(
                    503, "Account no ha entregado un acceso renovable. Inténtalo de nuevo."
                )
            return {
                "assistant": dict(assistant),
                "continuation": row["continuation"],
                "subject": sub,
                "sid": sid,
                "refresh": refresh,
            }
        principal = identity[0] if identity else "account:" + store.key()
        if not identity:
            db.execute("INSERT INTO sessions VALUES(?)", (principal,))
            db.execute(
                "INSERT INTO account_identities VALUES(?,?,?)", (issuer, sub, principal)
            )
        token = store.key()
        db.execute("DELETE FROM account_sessions WHERE expires<=unixepoch()")
        db.execute(
            "INSERT INTO account_sessions VALUES(?,?,?,?,?,?)",
            (store.digest(token), principal, self.cfg.binding, sid, issued, expires),
        )
        return {
            "token": token,
            "ttl": max(0, expires - int(time.time())),
            "continuation": row["continuation"],
        }

    def backchannel(self, db, token):
        endpoints = self.endpoints()
        claims = self.claims(
            token,
            endpoints["jwks_uri"],
            audience=self.cfg.client,
            algorithms=("RS256", "ES256"),
            required=["iss", "aud", "iat", "exp", "events", "jti"],
        )
        sub, sid = claims.get("sub", ""), claims.get("sid", "")
        if (
            not bounded(claims["jti"])
            or (not bounded(sub) and not bounded(sid))
            or (sub != "" and not bounded(sub))
            or (sid != "" and not bounded(sid))
            or "nonce" in claims
            or not isinstance(claims["events"], dict)
            or claims["events"].get(LOGOUT_EVENT) != {}
            or time.time() - claims["iat"] > 300
        ):
            raise store.Problem(400, "Aviso de cierre de sesión no válido.")
        db.execute("BEGIN IMMEDIATE")
        # Keep a barrier for callbacks already exchanging a code when logout arrives.
        db.execute("DELETE FROM account_revocations WHERE received<unixepoch()-86400")
        inserted = db.execute(
            "INSERT OR IGNORE INTO account_revocations VALUES(?,?,?,?,?,?,unixepoch())",
            (self.cfg.issuer, self.cfg.client, claims["jti"], sub, sid, claims["iat"]),
        ).rowcount
        if inserted:
            db.execute(
                """DELETE FROM account_sessions WHERE binding=? AND issued<=? AND (?='' OR sid=?)
                AND principal IN (SELECT principal FROM account_identities WHERE issuer=? AND (?='' OR subject=?))""",
                (self.cfg.binding, claims["iat"], sid, sid, self.cfg.issuer, sub, sub),
            )
            db.execute(
                """UPDATE assistant_credentials SET suspended='cierre',sealed=NULL
                   WHERE binding=? AND suspended IS NULL AND created<=? AND (?='' OR sid=?) AND (?='' OR subject=?)""",
                (self.cfg.binding, claims["iat"], sid, sid, sub, sub),
            )


def active_grant(db, member, cfg):
    return (
        db.execute(
            "SELECT 1 FROM account_sessions WHERE principal=? AND binding=? AND expires>unixepoch() LIMIT 1",
            (member["session"], cfg.binding),
        ).fetchone()
        is not None
    )
