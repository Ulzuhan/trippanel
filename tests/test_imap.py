from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import threading
import time
from types import SimpleNamespace
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import imap_mail
from imap_fixture import certificate, mail, provider
import recovery
import server
import store
from test_trip import Browser


class PersonalIMAP(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        cert, key = certificate(self.root)
        env = patch.dict(os.environ, {"SSL_CERT_FILE": str(cert)})
        env.start()
        self.addCleanup(env.stop)
        mailbox = provider(cert, key)
        self.remote = mailbox.__enter__()
        self.addCleanup(mailbox.__exit__, None, None, None)
        self.path = self.root / "viaje.sqlite"
        with closing(store.connect(self.path)) as db:
            store.initialize(db)
        app = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.addCleanup(app.server_close)
        self.app = app
        app.db_path = self.path
        app.imap = imap_mail.Config("localhost", self.remote.server_address[1], os.urandom(32))
        threading.Thread(target=app.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(app.shutdown)
        self.alex = Browser(app.server_port)
        self.trip = "/api/trips/" + self.alex.post("/api/demo")["id"]
        self.url = self.trip + "/mail/imap"
        self.link = {"action": "connect", "username": "viajero", "password": "clave-de-prueba",
                     "folder": "Filipinas & Cebú", "automatic": False}

    def invite(self, who):
        actor = Browser(self.app.server_port)
        token = self.alex.post(self.trip + "/invite", {"member": who})["token"]
        actor.post("/api/join", {"token": token})
        return actor

    def action(self, kind, **extra):
        return self.alex.post(self.url, {"id": self.id, "action": kind, **extra})["source"]

    def test_tagged_seat_alert_from_imap_is_personal_even_with_matching_locator(self):
        sam = self.invite("sam")
        self.remote.messages = {2: mail("[TripPanel asiento] 14A disponible", "Localizador: FICT-A7")}
        self.id = self.alex.post(self.url, self.link)["source"]["id"]
        self.action("sync")
        self.action("sync")
        entry, = self.alex.get(self.trip + "/mail")["receipts"]
        self.assertEqual(entry["state"], "seat-alert")
        self.assertEqual(self.remote.fetched, [2])
        self.assertEqual(sam.get(self.trip + "/mail")["receipts"], [])
        self.assertEqual(self.alex.get(self.trip)["changes"], [])

    def test_real_tls_folder_permissions_recovery_and_readonly_commands(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        self.assertIsNone(self.alex.get(self.url)["source"])
        noa.get(self.url, 403)
        noa.post(self.url, self.link, 403)
        self.alex.post(self.url, {**self.link, "password": "incorrecta"}, 422)
        self.alex.post(self.url, {**self.link, "folder": "Ausente"}, 422)
        connected = self.alex.post(self.url, self.link)["source"]
        self.id = connected["id"]
        self.assertFalse(connected["automatic"])
        self.assertNotIn("clave-de-prueba", json.dumps(connected))
        self.assertIsNone(sam.get(self.url)["source"])
        sam.post(self.url, {"action": "sync", "id": self.id}, 409)
        self.alex.post(self.url, self.link, 409)
        self.assertEqual(self.action("sync")["processed"], 1)
        self.assertEqual(self.remote.fetched, [2])
        self.assertEqual(self.action("sync")["processed"], 1)
        self.assertEqual(self.remote.fetched, [2])
        self.assertEqual(len(self.alex.get(self.trip + "/mail")["receipts"]), 1)
        self.assertFalse(sam.get(self.trip + "/mail")["receipts"])
        self.assertTrue(self.action("automatic", enabled=True)["automatic"])
        self.assertFalse(self.action("automatic", enabled=False)["automatic"])
        self.assertTrue(all("BODY.PEEK[]" in cmd for cmd in self.remote.commands if "BODY" in cmd))
        self.assertTrue(any("EXAMINE" in cmd for cmd in self.remote.commands))
        self.assertFalse(any(cmd.split()[0] in ("STORE", "EXPUNGE", "SELECT", "COPY") for cmd in self.remote.commands))
        with closing(store.connect(self.path)) as db:
            encrypted = db.execute("SELECT sealed FROM imap_sources").fetchone()[0]
            self.assertNotIn(self.link["password"].encode(), encrypted)
        recovery.copy_database(self.path, self.root / "backup")
        recovery.copy_database(self.root / "backup", self.root / "restore", restore=True)
        with closing(store.connect(self.root / "restore")) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM imap_sources").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM mail_receipts").fetchone()[0], 1)
        self.action("disconnect")
        self.alex.post(self.url, {"action": "sync", "id": self.id}, 409)

    def test_atomic_checkpoint_retries_epoch_size_and_invalid_messages(self):
        self.remote.messages = {1: mail("Primero"), 2: mail("Segundo"), 4: b"sin cabeceras",
                                8: b"x" * (4 * 1024 * 1024 + 1), 12: mail("Tercero")}
        self.id = self.alex.post(self.url, self.link)["source"]["id"]
        self.remote.fail = 2
        self.alex.post(self.url, {"action": "sync", "id": self.id}, 503)
        self.assertEqual(len(self.alex.get(self.trip + "/mail")["receipts"]), 1)
        self.remote.fail = None
        state = self.action("sync")
        self.assertEqual((state["processed"], state["skipped"]), (3, 2))
        self.assertEqual(state["issue"], "UID 8 · Supera los 4 MiB.")
        self.assertEqual(self.remote.fetched, [1, 2, 4, 12])
        self.remote.epoch += 1
        self.remote.messages = {1: mail("Tercero"), 2: mail("Nuevo")}
        self.action("sync")
        self.assertEqual(len(self.alex.get(self.trip + "/mail")["receipts"]), 4)
        self.remote.messages.update({i: mail(f"Vuelo {i}") for i in range(3, 18)})
        self.assertEqual(self.action("sync")["status"], "more")
        self.assertEqual(self.action("sync")["status"], "ok")
        self.assertEqual(len(self.alex.get(self.trip + "/mail")["receipts"]), 19)

    def test_scheduled_reads_require_an_active_account_and_encrypted_secret(self):
        # Same member throughout. Simulate expiry and renewal in the real Account grant table.
        account = SimpleNamespace(binding="issuer-and-client")
        cfg = self.app.imap
        with closing(store.connect(self.path)) as db:
            member = db.execute("SELECT * FROM members WHERE id='alex'").fetchone()
            db.execute("INSERT INTO account_sessions VALUES('browser',?,?,'sid',unixepoch(),unixepoch()+600)",
                       (member["session"], account.binding))
            imap_mail.route(db, member["trip"], member, cfg, account, {**self.link, "automatic": True},
                            lambda _: member["session"])
            db.commit()  # The HTTP handler normally commits after creating the link.
            db.execute("UPDATE account_sessions SET expires=0")
            def scheduled(expected):
                with patch.object(imap_mail, "POLL_SECONDS", 0.02):
                    stop, worker = imap_mail.start(self.path, cfg, account)
                    try:
                        deadline = time.monotonic() + 4
                        while time.monotonic() < deadline:
                            row = db.execute("SELECT status,lease FROM imap_sources").fetchone()
                            if expected in row["status"] and not row["lease"]:
                                return
                            time.sleep(0.02)
                        self.fail(row["status"])
                    finally:
                        stop.set()
                        worker.join(3)
                        self.assertFalse(worker.is_alive())
            commands = list(self.remote.commands)
            scheduled("Vuelve a entrar")
            self.assertEqual(self.remote.commands, commands)
            db.execute("UPDATE account_sessions SET expires=unixepoch()+600")
            db.execute("UPDATE imap_sources SET due=0")
            scheduled("ok")
            self.assertEqual(self.remote.fetched, [2])
            cfg = imap_mail.Config(cfg.host, cfg.port, os.urandom(32))
            db.execute("UPDATE imap_sources SET due=0")
            commands = list(self.remote.commands)
            scheduled("clave de la instalación")
            self.assertEqual(self.remote.commands, commands)

    def test_untrusted_certificate_and_disabled_profile(self):
        with patch.dict(os.environ, {"SSL_CERT_FILE": str(self.root / "untrusted")}):
            self.alex.post(self.url, self.link, 503)
        self.assertIsNone(self.alex.get(self.url)["source"])
        self.app.imap = None
        self.assertEqual(self.alex.get(self.url), {"host": "", "source": None})
        self.alex.post(self.url, self.link, 409)
        with patch.dict(os.environ, clear=True):
            self.assertIsNone(imap_mail.Config.environment())
            os.environ["TRIPPANEL_IMAP_HOST"] = "correo.example"
            with self.assertRaises(ValueError):
                imap_mail.Config.environment()

    def test_disconnect_during_fetch_keeps_inbox_empty(self):
        self.id = self.alex.post(self.url, self.link)["source"]["id"]
        self.remote.waiting = threading.Event()
        sync = {"action": "sync", "id": self.id}
        with ThreadPoolExecutor() as pool:
            first = pool.submit(self.alex.post, self.url, sync, 409)
            self.assertTrue(self.remote.waiting.wait(5))
            self.alex.post(self.url, sync, 429)
            self.action("disconnect")
            self.remote.release.set()
            first.result(timeout=5)
        self.assertFalse(self.alex.get(self.trip + "/mail")["receipts"])
