"""Comprueba la carpeta y las marcas contra Dovecot 2.3 en un runner Linux efímero."""

import base64
from contextlib import contextmanager
import imaplib
import os
from pathlib import Path
import pwd
import secrets
import socket
import ssl
import subprocess
from tempfile import TemporaryDirectory
import time

from image_smoke import request, session
from imap_fixture import certificate, mail
from train_rollback import ROOT, running


@contextmanager
def dovecot(root, cert, key):
    account = pwd.getpwnam("nobody")
    home = root / "mail"
    home.mkdir()
    os.chown(home, account.pw_uid, account.pw_gid)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    password = secrets.token_hex(24)
    conf = root / "dovecot.conf"
    conf.write_text(f"""protocols = imap
listen = 127.0.0.1
base_dir = {root}/run
state_dir = {root}/state
log_path = {root}/service.log
mail_location = maildir:~/Maildir
namespace inbox {{
  inbox = yes
}}
ssl = required
ssl_cert = <{cert}
ssl_key = <{key}
auth_mechanisms = plain
passdb {{
  driver = static
  args = password={{PLAIN}}{password}
}}
userdb {{
  driver = static
  args = uid={account.pw_uid} gid={account.pw_gid} home={home}
}}
service imap-login {{
  inet_listener imap {{
    port = 0
  }}
  inet_listener imaps {{
    port = {port}
    ssl = yes
  }}
}}
""")
    conf.chmod(0o600)
    with subprocess.Popen(["/usr/sbin/dovecot", "-F", "-c", str(conf)]) as process:
        try:
            deadline = time.monotonic() + 15
            while True:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=1):
                        break
                except OSError:
                    if process.poll() is not None or time.monotonic() > deadline:
                        raise RuntimeError("Dovecot no abrió IMAPS")
                    time.sleep(0.1)
            yield port, password
        except Exception:
            log = root / "service.log"
            if log.exists():
                print(log.read_text()[-3000:].replace(password, "[redacted]"))
            raise
        finally:
            process.terminate()


def check(root):
    cert, key = certificate(root)
    root.chmod(0o755)
    with dovecot(root, cert, key) as (port, password):
        context = ssl.create_default_context(cafile=str(cert))
        with imaplib.IMAP4_SSL("localhost", port, ssl_context=context, timeout=10) as client:
            client.login("viajero", password)
            assert client.create("Filipinas")[0] == "OK"
            for folder, seen, subject in (("INBOX", None, "Correo ajeno al viaje"),
                                          ("Filipinas", None, "Ferry de ida"),
                                          ("Filipinas", r"(\Seen)", "Ferry de vuelta")):
                assert client.append(folder, seen, None, mail(subject))[0] == "OK"
            def flags():
                assert client.select("Filipinas", readonly=True)[0] == "OK"
                return client.fetch("1:*", "(UID FLAGS)")[1]
            original = flags()
            assert len(original) == 2 and b"\\Seen" not in original[0] and b"\\Seen" in original[1]
            options = {"SSL_CERT_FILE": str(cert), "TRIPPANEL_IMAP_HOST": "localhost", "TRIPPANEL_IMAP_PORT": str(port),
                       "TRIPPANEL_IMAP_KEY": base64.urlsafe_b64encode(os.urandom(32)).decode()}
            with running(ROOT, root / "viaje.db", options) as base:
                cookie = session(base)
                inbox = "/api/trips/" + request(base, "/api/demo", cookie=cookie, data={})[1]["id"] + "/mail"
                link = request(base, inbox + "/imap", cookie=cookie, data={"action": "connect", "username": "viajero",
                               "folder": "Filipinas", "password": password, "automatic": False})[1]["source"]
                for _ in range(2):
                    state = request(base, inbox + "/imap", cookie=cookie, data={"action": "sync", "id": link["id"]})[1]["source"]
                    assert state["processed"] == 2 and state["skipped"] == 0
                subjects = {item["subject"] for item in request(base, inbox, cookie=cookie)[1]["receipts"]}
                assert subjects == {"Ferry de ida", "Ferry de vuelta"}, subjects
            assert [b"\\Seen" in row for row in flags()] == [False, True]
    print("Dovecot IMAPS · dos recibos de la carpeta, marcas conservadas y reintento sin duplicados.")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        check(Path(directory))
