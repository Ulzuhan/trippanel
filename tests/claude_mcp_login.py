"""Opcional. Claude Code en Linux aislado con dos perfiles nuevos y sin cuenta de IA."""

import http.client
import os
import pty
import shutil
import subprocess
import sys
import time
from contextlib import closing
from urllib.parse import urlsplit

from mcp_cli_fixture import check_revoked, consent, local_trip, process, revoke


def complete_callback(url):
    # La CLI imprime la URL antes de poner a escuchar su puerto de retorno.
    for attempt in range(20):
        with closing(http.client.HTTPConnection("localhost", 48193, timeout=5)) as conn:
            try:
                conn.request("GET", "/callback?" + urlsplit(url).query)
            except ConnectionRefusedError:
                if attempt == 19:
                    raise
                time.sleep(0.05)
                continue
            assert conn.getresponse().status in (200, 302, 303)
            return


def run(cli, dynamic):
    with local_trip("claude-test", "http://localhost:48193/callback") as (app, home, env):
        env.update(USER="trippanel", LOGNAME="trippanel", TERM="xterm-256color",
                   CLAUDE_CONFIG_DIR=str(home), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
                   DISABLE_AUTOUPDATER="1")
        name = "trippanel-local"
        command = [cli, "mcp"]

        def call(*args):
            return subprocess.run([*command, *args], cwd=home, env=env, capture_output=True,
                                  timeout=15, text=True, check=True).stdout

        registration = [] if dynamic else ["--client-id", "claude-test"]
        call("add", "--transport", "http", name, app.base + "/mcp", "--callback-port", "48193", *registration)
        master, slave = pty.openpty()
        try:
            with process([*command, "login", name, "--no-browser"], home, env, stdin=slave) as proc:
                complete_callback(consent(app, proc, {"read", "contribute", "review"}))
                proc.stdout.read()
                assert proc.wait() == 0
        finally:
            os.close(slave)
            os.close(master)
        assert "Connected" in call("get", name)
        revoke(app, dynamic)
        assert "Connected" not in call("get", name)
        check_revoked(app)
        mode = "registro asistido" if dynamic else "identificador previo"
        print(f"Claude Code · {mode}, solo lectura, conexión en otro proceso y HTTP 401 tras revocar.")


if __name__ == "__main__":
    cli = shutil.which("claude")
    if sys.platform != "linux" or not cli:
        raise SystemExit("Ejecuta esta prueba en Linux aislado con Claude Code en PATH")
    for dynamic in (True, False):
        run(cli, dynamic)
