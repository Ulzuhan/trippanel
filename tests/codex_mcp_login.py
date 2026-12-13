"""Opcional. OAuth MCP con la CLI de Codex y un viaje de ejemplo, sin cuenta de IA."""

import json
import shutil
import subprocess
from contextlib import closing

from mcp_cli_fixture import active_grant, check_revoked, consent, local_trip, process, revoke
import store


def status(cli, home, env):
    """Consulta el inventario desde un proceso nuevo, sin abrir un hilo ni llamar al modelo."""
    with process([cli, "app-server", "--listen", "stdio://"], home, env, stderr=subprocess.DEVNULL) as proc:
        def send(message):
            proc.stdin.write(json.dumps(message) + "\n")
            proc.stdin.flush()
            if "id" in message:
                for line in proc.stdout:
                    response = json.loads(line)
                    if response.get("id") == message["id"]:
                        return response["result"]
                raise AssertionError("Codex no respondió")

        send({"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "trippanel_qa", "version": "1.0.0", "title": "TripPanel"},
        }})
        send({"method": "initialized"})
        result = send({"id": 2, "method": "mcpServerStatus/list", "params": {"limit": 20}})
        item, = [entry for entry in result["data"] if entry["name"] == "trippanel"]
        return item["authStatus"], set(item["tools"])


def run(cli, scenario):
    with local_trip("codex-test", "http://127.0.0.1:48191/callback") as (app, home, env):
        env["CODEX_HOME"] = str(home)
        (home / "config.toml").write_text(f'''mcp_oauth_credentials_store = "file"
mcp_oauth_callback_port = 48191
[mcp_servers.trippanel]
url = "{app.base}/mcp"
''')
        command = [cli, "mcp", "login", "trippanel", "--no-browser", "--scopes", "read",
                   "--oauth-client-registration", "dcr"]
        with process(command, home, env) as proc:
            proc.stdin.write(consent(app, proc, {"read"}, approve=scenario != "denegar") + "\n")
            proc.stdin.flush()
            proc.stdout.read()
            if scenario == "denegar":
                assert proc.wait() > 0
                assert not any(path == "/oauth/token" for _, path, _ in app.responses)
                assert not app.browser.get("/api/credentials")["credentials"]
                print("Codex · denegación sin canje ni credencial.")
                return
            assert proc.wait() == 0
        assert status(cli, home, env) == ("oAuth", {"list_trips", "get_itinerary", "get_changes"})
        if scenario == "revocar":
            revoke(app, dynamic=True)
        else:
            grant = active_grant(app, dynamic=True)
            with closing(store.connect(app.db_path)) as db:
                if scenario == "caducidad":
                    db.execute("UPDATE assistant_credentials SET expires=unixepoch()-1 WHERE id=?", (grant["id"],))
                else:
                    db.execute("UPDATE members SET session=NULL WHERE trip=? AND id='alex'", (app.trip,))
            row, = app.browser.get("/api/credentials")["credentials"]
            assert row["status"] == ("expired" if scenario == "caducidad" else "suspended")
            app.responses.clear()
        assert status(cli, home, env) == ("notLoggedIn", set())
        check_revoked(app)
        print(f"Codex · {scenario}, de tres herramientas de lectura a ninguna y HTTP 401.")


if __name__ == "__main__":
    cli = shutil.which("codex")
    if not cli:
        raise SystemExit("Falta la CLI de Codex")
    for case in ("revocar", "caducidad", "pérdida de acceso", "denegar"):
        run(cli, case)
