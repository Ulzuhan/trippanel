import os
import secrets
import socketserver
import ssl
import subprocess
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from test_planning_alerts import CaptureSMTP

import notifications
import store


class SMTPProfile(unittest.TestCase):
    def test_profile_submits_over_verified_starttls_with_service_credential(self):
        profile = store.ROOT / "deploy" / "smtp.env.example"
        env = dict(
            line.split("=", 1)
            for line in profile.read_text().splitlines()
            if line and not line.startswith("#")
        )
        self.assertEqual(env["TRIPPANEL_SMTP_PASSWORD"], "")
        with patch.dict(os.environ, env, clear=True), self.assertRaises(ValueError):
            notifications.SMTPConfig.environment()
        env["TRIPPANEL_SMTP_PASSWORD"] = secrets.token_urlsafe()
        with patch.dict(os.environ, env, clear=True):
            cfg = notifications.SMTPConfig.environment()
        self.assertEqual(
            (cfg.host, cfg.port, cfg.mode, cfg.sender, cfg.user),
            ("smtp.example.org", 587, "starttls", "notifications@example.org", "mailer"),
        )
        with (
            tempfile.TemporaryDirectory() as tmp,
            socketserver.ThreadingTCPServer(("127.0.0.1", 0), CaptureSMTP) as relay,
        ):
            root = Path(tmp)
            settings = root / "cert.cnf"
            settings.write_text(
                "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n"
            )
            cert, key = root / "cert.pem", root / "key.pem"
            subprocess.run(
                [
                    "openssl",
                    "req",
                    "-newkey",
                    "rsa:2048",
                    "-x509",
                    "-nodes",
                    "-days",
                    "1",
                    "-config",
                    str(settings),
                    "-out",
                    str(cert),
                    "-keyout",
                    str(key),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            relay.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            relay.tls.load_cert_chain(cert, key)
            relay.user = cfg.user.encode()
            relay.password, relay.messages, relay.mode = cfg.password, [], "ok"
            thread = threading.Thread(
                target=relay.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
            )
            thread.start()
            try:
                # Redirect only the test connection to loopback. Keep the selected transport and authentication.
                local = replace(cfg, host="127.0.0.1", port=relay.server_address[1])
                recipient = "test@example.invalid"
                msg = notifications.message(
                    {"address": recipient, "id": "relay-test", "kind": "change"},
                    "Mensaje ficticio",
                    local,
                )
                with patch.dict(os.environ, {"SSL_CERT_FILE": str(cert)}):
                    denied = notifications.send(
                        replace(local, password="incorrecta"),
                        recipient,
                        lambda: self.fail("No debe entregar sin autenticación"),
                    )
                    self.assertEqual("failed", denied)
                    self.assertEqual(
                        "accepted", notifications.send(local, recipient, msg.as_bytes)
                    )
                relay.tls = None
                status = notifications.send(
                    local,
                    recipient,
                    lambda: self.fail("Se requiere STARTTLS antes del envío"),
                )
                self.assertEqual("queued", status)
                self.assertEqual(1, len(relay.messages))
                self.assertEqual(
                    (recipient, cfg.sender),
                    (relay.messages[0][0], str(relay.messages[0][1]["From"])),
                )
            finally:
                relay.shutdown()
                thread.join()
