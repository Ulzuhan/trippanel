"""Ensayo aislado contra GoTrue. Requiere PostgreSQL local y un binario de Supabase Auth."""

import argparse
import base64
import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
import tempfile
import threading
import time
from contextlib import ExitStack, closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from test_account import Client, identity, p256_jwk, server, store


def call(port, path, data=None, bearer=None, expected=200):
    headers = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{port}"}
    if bearer:
        headers["Authorization"] = "Bearer " + bearer
    with closing(HTTPConnection("127.0.0.1", port, timeout=8)) as conn:
        conn.request(
            "GET" if data is None else "POST",
            path,
            None if data is None else json.dumps(data),
            headers,
        )
        response = conn.getresponse()
        raw = response.read()
        if response.status != expected:
            reason = {}
            if raw and response.headers.get_content_type() == "application/json":
                reason = json.loads(raw)
            raise RuntimeError(
                f"GoTrue {path.split('?')[0]}: HTTP {response.status}, {reason.get('error_code', reason.get('msg', ''))}"
            )
        if expected == 302:
            return response.headers["Location"]
        return json.loads(raw)


def psql(folder, sql):
    subprocess.run(
        ["psql", "-X", "-v", "ON_ERROR_STOP=1", "-h", str(folder), "-U", "postgres", "-d", "postgres"],
        input=sql,
        text=True,
        check=True,
        stdout=subprocess.DEVNULL,
    )


GROUP_HOOK = """
    CREATE OR REPLACE FUNCTION public.group_hook(event jsonb) RETURNS jsonb LANGUAGE sql AS
    $$ SELECT jsonb_set(event, '{claims,groups}', CASE WHEN event #>> '{claims,email}' = '%s'
        THEN '["trippanel"]'::jsonb ELSE '[]'::jsonb END) $$;
"""


def setup_auth(stack, folder, binary, *, issuer=None, portal=None):
    pg = folder / "pg"
    subprocess.run(
        [
            "initdb",
            "-D",
            str(pg),
            "-U",
            "postgres",
            "-A",
            "trust",
            "--no-locale",
            "--encoding=UTF8",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    # The database only accepts connections over a socket inside the private temporary directory.
    subprocess.run(
        [
            "pg_ctl",
            "-D",
            str(pg),
            "-l",
            str(folder / "postgres.log"),
            "-o",
            f"-h '' -k '{folder}'",
            "-w",
            "start",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    stack.callback(
        subprocess.run,
        ["pg_ctl", "-D", str(pg), "-m", "fast", "-w", "stop"],
        stdout=subprocess.DEVNULL,
        check=True,
    )
    sql = """
        CREATE ROLE supabase_auth_admin LOGIN CREATEROLE;
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
        GRANT CREATE ON DATABASE postgres TO supabase_auth_admin;
        ALTER ROLE supabase_auth_admin SET search_path TO auth;
    """ + GROUP_HOOK % "miembro@example.com"
    psql(folder, sql)
    with closing(socket.socket()) as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = issuer or f"http://127.0.0.1:{port}"
    key = ec.generate_private_key(ec.SECP256R1())
    private = p256_jwk(key, private=True)
    private.update(
        kid="account-lab", alg="ES256", use="sig", key_ops=["sign", "verify"]
    )
    db_url = (
        "postgres://supabase_auth_admin@localhost/postgres?sslmode=disable&host="
        + quote(str(folder), safe="")
    )
    settings = {
        "PATH": os.environ["PATH"],
        "DB_NAMESPACE": "auth",
        "PORT": str(port),
        "API_EXTERNAL_URL": origin,
        "GOTRUE_API_HOST": "127.0.0.1",
        "GOTRUE_API_PORT": str(port),
        "GOTRUE_SITE_URL": portal or origin,
        "GOTRUE_DB_DRIVER": "postgres",
        "GOTRUE_DB_DATABASE_URL": db_url,
        "GOTRUE_JWT_KEYS": json.dumps([private]),
        "GOTRUE_JWT_SECRET": secrets.token_urlsafe(48),
        "GOTRUE_JWT_ISSUER": origin,
        "GOTRUE_JWT_VALID_METHODS": "ES256",
        "GOTRUE_JWT_ADMIN_ROLES": "service_role",
        "GOTRUE_JWT_DEFAULT_GROUP_NAME": "authenticated",
        "GOTRUE_JWT_AUD": "authenticated",
        "GOTRUE_OAUTH_SERVER_ENABLED": "true",
        "GOTRUE_OAUTH_SERVER_ISSUER": origin,
        "GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH": "/oauth/consent" if portal else "/consent",
        "GOTRUE_MAILER_OTP_EXP": "3600",
        "GOTRUE_EXTERNAL_EMAIL_ENABLED": "true",
        "GOTRUE_MAILER_AUTOCONFIRM": "true",
        "GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED": "true",
        "GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_URI": "pg-functions://postgres/public/" +
            ("custom_access_token_hook" if portal else "group_hook"),
    }
    log_path = folder / "auth.log"
    log = stack.enter_context(log_path.open("w"))
    auth = subprocess.Popen(
        [str(binary)], cwd=folder, env=settings, stdout=log, stderr=log
    )

    def stop():
        auth.terminate()
        try:
            auth.wait(timeout=8)
        except subprocess.TimeoutExpired:
            auth.kill()
            auth.wait()

    stack.callback(stop)
    for _ in range(160):
        if auth.poll() is not None:
            lines = log_path.read_text().splitlines()
            messages = [
                json.loads(line).get("msg", "")
                for line in lines
                if line.startswith("{")
            ]
            raise RuntimeError("GoTrue no arrancó. " + " ".join(messages[-3:]))
        try:
            call(port, "/health")
            break
        except (OSError, RuntimeError):
            time.sleep(0.1)
    else:
        raise RuntimeError("GoTrue no respondió a la sonda local.")
    def api_key(role):
        return jwt.encode(
            {"role": role, "iss": origin, "aud": "authenticated", "exp": int(time.time()) + 600},
            key, algorithm="ES256", headers={"kid": "account-lab"},
        )

    return port, origin, api_key("service_role"), api_key("anon")


def register_client(port, callback, admin):
    return call(port, "/admin/oauth/clients", {
        "client_name": "TripPanel", "client_uri": callback.removesuffix(identity.CALLBACK),
        "grant_types": ["authorization_code", "refresh_token"], "redirect_uris": [callback],
        "token_endpoint_auth_method": "client_secret_post",
    }, admin, 201)


def run(binary):
    with (
        tempfile.TemporaryDirectory(prefix="tp-oidc-", dir="/tmp") as temp,
        ExitStack() as stack,
    ):
        folder = Path(temp)
        port, origin, admin, _ = setup_auth(stack, folder, binary)
        app = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), server.Handler))
        callback = f"http://127.0.0.1:{app.server_port}" + identity.CALLBACK
        registration = register_client(port, callback, admin)
        cfg = identity.Config(
            origin,
            registration["client_id"],
            registration["client_secret"],
            callback,
            origin,
            "trippanel",
            7200,
            "",
        )
        app.db_path = folder / "trip.db"
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        app.provider = identity.Provider(cfg)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        stack.callback(app.shutdown)

        def approve(url, user):
            url = urlsplit(url)
            consent = call(port, url.path + "?" + url.query, expected=302)
            if not consent.startswith(callback + "?"):
                authorization = parse_qs(urlsplit(consent).query)["authorization_id"][0]
                endpoint = "/oauth/authorizations/" + authorization
                detail = call(port, endpoint, bearer=user)
                if "redirect_url" in detail:
                    consent = detail["redirect_url"]
                else:
                    assert detail["client"]["id"] == cfg.client
                    consent = call(port, endpoint + "/consent", {"action": "approve"}, user)[
                        "redirect_url"
                    ]
            assert consent.startswith(callback + "?")
            return consent.removeprefix(cfg.origin)

        def signin(email, status):
            browser = Client(app)
            browser.user = call(
                port, "/signup", {"email": email, "password": secrets.token_urlsafe(24)}
            )["access_token"]
            browser.request(approve(browser.request("/api/auth/login", {})["url"], browser.user), status=status)
            return browser

        member = signin("miembro@example.com", 303)
        trip = member.request("/api/demo", {})["id"]
        path = "/api/trips/" + trip
        assert len(member.request("/api/session", {})["trips"]) == 1

        def delegate():
            url = member.request(path + "/credentials", {"label": "agenda", "scopes": ["read"]})["url"]
            web = member.cookies[cfg.cookie("account")]
            member.request(approve(url, member.user), status=303)
            assert member.cookies[cfg.cookie("account")] == web
            target = parse_qs(urlsplit(member.headers["Location"]).query)
            return member.request(path + "/credentials/" + target["asistente"][0] + "/token", {})

        def oauth():
            # Cliente público sin cookies. La persona confirma solo lectura con Account.
            client = Client(app)
            callback_uri = cfg.origin + "/test-client"
            app.mcp_clients = {"lector": callback_uri}
            registration = client.request("/oauth/register", {"redirect_uris": [callback_uri]}, status=201)
            verifier = secrets.token_urlsafe(48)
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
            params = {"client_id": registration["client_id"], "redirect_uri": callback_uri, "resource": cfg.origin + "/mcp"}
            state = secrets.token_urlsafe(16)
            auth = "/oauth/authorize?" + urlencode(params | {
                "response_type": "code", "scope": "read contribute review", "state": state,
                "code_challenge_method": "S256", "code_challenge": challenge,
            })
            page = member.request(auth).decode()
            confirm = re.search(r'data-confirm="(.*?)"', page)[1]
            web = member.cookies[cfg.cookie("account")]
            start = member.request(auth, {"trip": trip, "allow": "yes", "confirm": confirm, "scopes": ["read"]})
            member.request(approve(start["url"], member.user), status=303)
            assert member.cookies[cfg.cookie("account")] == web
            location = member.headers["Location"]
            assert location.startswith(callback_uri + "?")
            result = parse_qs(urlsplit(location).query)
            assert result["state"] == [state] and result["iss"] == [cfg.origin]
            token = client.request("/oauth/token", form=params | {
                "grant_type": "authorization_code", "code": result["code"][0], "code_verifier": verifier,
            })
            assert token["scope"] == "read" and "refresh_token" not in token and token["expires_in"] == 3600
            grant, = member.request(path + "/credentials")["credentials"]
            assert grant["kind"] == "oauth" and grant["effectiveScopes"] == ["read"]
            return {"id": grant["id"], "token": token["access_token"]}

        def tools(token, status=200):
            return Client(app).request(
                "/mcp",
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
                status=status,
                headers={
                    "Authorization": "Bearer " + token,
                    "Accept": "application/json, text/event-stream",
                },
            )

        def stale(key):
            """Marca la credencial para renovar y devuelve su refresh token vigente."""
            with closing(store.connect(app.db_path)) as db:
                db.execute("UPDATE assistant_credentials SET renewed=unixepoch()-901 WHERE id=?", (key["id"],))
                row = db.execute("SELECT sealed FROM assistant_credentials WHERE id=?", (key["id"],)).fetchone()
            return identity.unseal_grant(cfg, key["id"], row["sealed"])

        def refresh_status(refresh):
            status, _ = identity.post_form(
                app.provider.endpoints()["token_endpoint"],
                {"grant_type": "refresh_token", "client_id": cfg.client,
                 "client_secret": cfg.secret, "refresh_token": refresh},
            )
            return status

        for issue, prefix, label in [(oauth, "/api", "OAuth MCP con PKCE"), (delegate, path, "clave manual")]:
            key = issue()
            result = tools(key["token"])
            assert {tool["name"] for tool in result["result"]["tools"]} == {"list_trips", "get_changes", "get_itinerary"}
            first = stale(key)
            tools(key["token"])
            current = stale(key)
            assert first and current and current != first
            member.request(prefix + "/credentials/" + key["id"] + "/revoke", {})
            tools(key["token"], 401)
            assert refresh_status(current) == 400
            assert member.request("/api/session", {})["authenticated"]
            print(f"GoTrue · {label}, lectura, rotación interna y revocación sin cerrar la sesión web.")

            key = issue()
            tools(key["token"])
            current = stale(key)
            psql(folder, GROUP_HOOK % "nadie@example.com")
            tools(key["token"], 401)
            listed = member.request(path + "/credentials")["credentials"]
            assert [c["status"] for c in listed] == ["suspended"]
            assert refresh_status(current) == 400
            psql(folder, GROUP_HOOK % "miembro@example.com")
            tools(key["token"], 401)
            member.request(prefix + "/credentials/" + key["id"] + "/revoke", {})
            print(f"GoTrue · {label}, se suspende al perder el grupo y no se reactiva al recuperarlo.")

        guest = signin("lector@example.com", 403)
        guest.request("/api/demo", {}, status=401)
        member.request("/api/auth/logout", {})
        assert not member.request("/api/session", {})["authenticated"]
        print(
            "GoTrue · cliente confidencial, consentimiento, PKCE, ES256, grupo permitido y denegado y cierre de sesión correctos."
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--auth-bin", required=True, type=Path)
    run(parser.parse_args().auth_bin.resolve())
