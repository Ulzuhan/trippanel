"""Servidor de ejemplo y consentimiento local para las pruebas opcionales de CLI."""

import os
import re
import subprocess
import sys
import tempfile
import threading
from contextlib import closing, contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_trip import Browser
import server
import store


class ObservedHandler(server.Handler):
    def response_head(self, status, size, mime, filename):
        if self.path in ("/oauth/register", "/oauth/token", "/mcp"):
            self.server.responses.append((self.command, self.path, status))
        super().response_head(status, size, mime, filename)


@contextmanager
def local_trip(client, callback):
    with tempfile.TemporaryDirectory() as tmp, server.TripServer(("127.0.0.1", 0), ObservedHandler) as app:
        app.db_path = Path(tmp) / "trip.db"
        app.mcp_clients = {client: callback}
        app.responses = []
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        try:
            browser = Browser(app.server_port)
            app.base = f"http://127.0.0.1:{app.server_port}"
            app.trip = browser.post("/api/demo")["id"]
            app.browser = browser
            env = {"PATH": os.environ["PATH"], "HOME": tmp, "NO_COLOR": "1"}
            yield app, Path(tmp), env
        finally:
            app.shutdown()


@contextmanager
def process(command, home, env, stdin=subprocess.PIPE, stderr=subprocess.STDOUT):
    with subprocess.Popen(command, cwd=home, env=env, text=True, stdin=stdin,
                          stdout=subprocess.PIPE, stderr=stderr) as proc:
        timer = threading.Timer(25, proc.kill)
        timer.start()
        try:
            yield proc
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()


def consent(app, proc, requested, *, approve=True):
    """Verifica el destino de la CLI antes de devolverle un código local."""
    client, callback = next(iter(app.mcp_clients.items()))
    for line in proc.stdout:
        found = re.search(re.escape(app.base) + r"/oauth/authorize\?\S+", line)
        if not found:
            continue
        url = urlsplit(found[0])
        query = parse_qs(url.query)
        assert query["client_id"] == [client]
        assert query["redirect_uri"] == [callback]
        assert query["code_challenge_method"] == ["S256"]
        assert query["resource"] == [app.base + "/mcp"]
        assert set(query["scope"][0].split()) == requested
        path = url.path + "?" + url.query
        page = app.browser.get(path).decode()
        confirm = re.search(r'data-confirm="(.*?)"', page)[1]
        result = app.browser.request("POST", path, {
            "confirm": confirm, "allow": "yes" if approve else "no", "trip": app.trip, "scopes": ["read"],
        }, extra_headers={"Origin": app.base})
        assert result["url"].startswith(callback + "?")
        reply = parse_qs(urlsplit(result["url"]).query)
        assert reply["iss"] == [app.base] and reply["state"] == query["state"]
        if not approve:
            assert reply["error"] == ["access_denied"] and "code" not in reply
        return result["url"]
    raise AssertionError("La CLI no presentó el consentimiento de TripPanel")


def active_grant(app, dynamic):
    assert (("POST", "/oauth/register", 201) in app.responses) == dynamic
    assert ("POST", "/oauth/token", 200) in app.responses
    assert ("POST", "/mcp", 200) in app.responses
    grant, = app.browser.get("/api/credentials")["credentials"]
    assert (grant["trip"], grant["kind"], grant["effectiveScopes"]) == (app.trip, "oauth", ["read"])
    assert grant["used"]
    return grant


def revoke(app, dynamic):
    grant = active_grant(app, dynamic)
    app.browser.post("/api/credentials/" + grant["id"] + "/revoke")
    assert not app.browser.get("/api/credentials")["credentials"]
    app.responses.clear()


def check_revoked(app):
    assert ("POST", "/mcp", 401) in app.responses
    assert not any(path == "/mcp" and 200 <= status < 300 for _, path, status in app.responses)
