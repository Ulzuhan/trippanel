import hashlib
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import recovery
import capture
import checklist
import costs
import store


class Recovery(unittest.TestCase):
    def test_stop_finishes_accepted_write_and_closes_listener(self):
        from image_smoke import request, session

        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / "trippanel.db"
            env = {k: v for k, v in os.environ.items() if not k.startswith("TRIPPANEL_")}
            with subprocess.Popen([sys.executable, "server.py", "--port", "0", "--db", str(db)],
                                  cwd=store.ROOT, env=env, text=True, stdout=subprocess.PIPE) as app:
                try:
                    url = app.stdout.readline().strip().split()[-1]
                    address = urlsplit(url)
                    cookie = session(url)
                    with closing(HTTPConnection(address.hostname, address.port, timeout=5)) as pending:
                        pending.request("POST", "/api/demo", b"{", headers={
                            "Cookie": cookie, "Content-Type": "application/json", "Content-Length": "2"})
                        request(url, "/healthz")  # A second connection has been accepted.
                        app.terminate()
                        deadline = time.monotonic() + 5
                        while time.monotonic() < deadline:
                            try:
                                socket.create_connection((address.hostname, address.port), timeout=1).close()
                            except ConnectionRefusedError:
                                break
                            time.sleep(0.05)
                        else:
                            self.fail("El servidor sigue aceptando conexiones después de SIGTERM")
                        pending.send(b"}")
                        response = pending.getresponse()
                        self.assertEqual(response.status, 200)
                        trip = json.load(response)["id"]
                    self.assertEqual(app.wait(timeout=5), 0)
                finally:
                    if app.poll() is None:
                        app.kill()
            with closing(store.connect(db, existing=True)) as conn:
                self.assertIsNotNone(conn.execute("SELECT id FROM trips WHERE id=?", (trip,)).fetchone())

    def test_open_while_another_connection_creates_the_wal(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "trip.sqlite3"
            with closing(store.connect(path)) as db:
                store.initialize(db)
            wal = Path(str(path) + "-wal")
            self.assertFalse(wal.exists())
            access = os.access
            with closing(sqlite3.connect(path)) as other:
                def check(pathname, mode):
                    allowed = access(pathname, mode)
                    if Path(pathname) == wal and not allowed and not wal.exists():
                        other.execute("SELECT count(*) FROM trips")
                        self.assertTrue(wal.exists())
                    return allowed

                with patch.object(store.os, "access", check), closing(store.connect(path, existing=True)) as db:
                    self.assertEqual(db.execute("SELECT count(*) FROM trips").fetchone()[0], 0)
                other.execute("SELECT count(*) FROM trips")
                with patch.object(store.os, "access", lambda p, m: Path(p) != wal and access(p, m)):
                    with self.assertRaisesRegex(sqlite3.OperationalError, "escritura"):
                        store.connect(path, existing=True)

    def test_readiness_during_volume_loss_and_after_restore(self):
        from image_smoke import request, session
        from train_rollback import running

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            volume = root / "volume"
            database = volume / "viaje #1?.sqlite3"
            backup = root / "backup.db"
            with running(store.ROOT, database) as url:
                self.assertEqual(request(url, "/healthz")[1], {"status": "ok"})
                cookie = session(url)
                trip = "/api/trips/" + request(url, "/api/demo", cookie=cookie, data={})[1]["id"]
                ticket = request(url, trip + "/documents/flight-a", cookie=cookie)[1]
                with closing(store.connect(database)) as writer:
                    writer.execute("BEGIN IMMEDIATE")
                    self.assertEqual(request(url, "/healthz", timeout=2)[1], {"status": "ok"})
                    writer.rollback()
                recovery.copy_database(database, backup)

            strict = {"TRIPPANEL_REQUIRE_EXISTING_DB": "1"}
            with running(store.ROOT, database, strict) as url:
                if os.geteuid() != 0:
                    mode = database.stat().st_mode & 0o777
                    database.chmod(0o400)
                    self.assertEqual(request(url, "/healthz", status=503)[1], {"status": "unavailable"})
                    request(url, "/api/session", data={}, status=503)
                    database.chmod(mode)
                    self.assertEqual(request(url, "/healthz")[1], {"status": "ok"})
                    self.assertTrue(session(url))
                volume.rename(root / "unmounted")
                volume.mkdir()
                for _ in range(2):
                    headers, result = request(url, "/healthz", status=503)
                    self.assertEqual(result, {"status": "unavailable"})
                    self.assertEqual(headers["Cache-Control"], "no-store")
                    self.assertIsNone(headers.get("Set-Cookie"))
                    request(url, "/api/session", data={}, status=503)
                # La interfaz puede explicar la interrupción aunque no pueda leer viajes.
                self.assertIn(b"TripPanel", request(url, "/")[1])
                self.assertIn(b"function api(", request(url, "/app.js")[1])
                self.assertEqual(list(volume.iterdir()), [])
                database.touch()
                self.assertEqual(request(url, "/healthz", status=503)[1], {"status": "unavailable"})
                self.assertEqual(database.read_bytes(), b"")
                database.write_bytes(b"archivo de ensayo")
                self.assertEqual(request(url, "/healthz", status=503)[1], {"status": "unavailable"})

            database.unlink()
            recovery.copy_database(backup, database, restore=True)
            with running(store.ROOT, database, strict) as url:
                self.assertEqual(request(url, "/healthz")[1], {"status": "ok"})
                self.assertEqual(request(url, trip + "/documents/flight-a", cookie=cookie)[1], ticket)

    def test_enrolled_startup_rejects_missing_or_unrelated_database(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database = root / "volume" / "trip.db"
            env = {k: v for k, v in os.environ.items() if not k.startswith("TRIPPANEL_")}
            env["TRIPPANEL_REQUIRE_EXISTING_DB"] = "1"

            def rejected():
                result = subprocess.run([sys.executable, "server.py", "--port", "0", "--db", str(database)],
                                        cwd=store.ROOT, env=env, capture_output=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn(b"TripPanel en", result.stdout)
                self.assertIn(b"Comprueba el volumen", result.stderr)

            rejected()
            self.assertFalse(database.parent.exists())
            database.parent.mkdir()
            database.touch()
            rejected()
            self.assertEqual(database.read_bytes(), b"")
            with closing(sqlite3.connect(database)) as other:
                other.execute("CREATE TABLE otro_servicio(id INTEGER)")
            before = database.read_bytes()
            rejected()
            self.assertEqual(database.read_bytes(), before)

    def test_restore_committed_wal_state_permissions_evidence_and_calendar(self):
        import server

        with tempfile.TemporaryDirectory() as td:
            folder = Path(td)
            source = folder / "live.sqlite3"
            snapshot = folder / "snapshot.sqlite3"
            restored = folder / "restored.sqlite3"

            def run(*args):
                subprocess.run(
                    [sys.executable, str(store.ROOT / "recovery.py"), *args],
                    check=True,
                    capture_output=True,
                    timeout=10,
                )

            with closing(store.connect(source)) as db:
                store.initialize(db)
                db.execute("PRAGMA wal_autocheckpoint=0")
                db.execute("INSERT INTO sessions VALUES('alex-session')")
                trip = store.create_trip(db, "alex-session", {}, demo=True)
                alex = store.get_member(db, trip, "alex-session")
                db.execute("INSERT INTO sessions VALUES('noa-session')")
                store.join(
                    db,
                    "noa-session",
                    store.invitation(db, trip, alex, {"member": "noa"}),
                )
                for message in ("m01", "m02", "m03"):
                    store.import_demo_message(db, trip, alex, message)
                db.execute("BEGIN IMMEDIATE")
                store.approve(db, trip, alex, "m03")
                db.commit()
                self.assertGreater(Path(str(source) + "-wal").stat().st_size, 0)
                pasted = {"text": "Hotel: Balay\n2027-02-07\nCheck-in: 14:00", "url": "https://hotel.example.test/privado"}
                draft = capture.paste(db, trip, alex, pasted)
                row = capture.pasted_draft(db, trip, alex, draft["id"])
                bid = capture.confirm_paste(db, trip, alex, row, {**draft["fields"], "travelers": ["alex"]})
                pending = capture.paste(db, trip, alex, {"text": "Texto aún por revisar"})["id"]
                checklist.save(db, trip, alex, "guardar-pasaporte", {
                    "kind": "packing", "name": "Pasaporte personal", "shared": False, "version": 0,
                })
                checklist.set_done(db, trip, alex, "guardar-pasaporte", {"done": True, "version": 1})
                costs.save(db, trip, alex, "coste-alojamiento", {
                    "name": "Estancia", "day": "2027-02-06", "currency": "EUR", "amount": "250.30",
                    "shared": False, "version": 0,
                })
                pdf = store.document(db, trip, alex, "flight-a")["content"]
                voucher = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
                with db:
                    car = store.new_booking(db, trip, alex, {
                        "kind": "car", "from": "Terminal", "to": "Puerto", "date": "2027-02-08", "depart": "10:00",
                        "arriveDate": "2027-02-11", "arrive": "14:30", "travelers": ["alex"],
                        "returnInstructions": "BUZON-PRIVADO"}, attachment=("bono.pdf", voucher))
                calendar = server.calendar(store.trip_view(db, trip))
                run("backup", "--db", source, "--output", snapshot)
                store.import_demo_message(db, trip, alex, "m04")
                self.assertTrue(
                    any(
                        c["id"] == "m04"
                        for c in store.trip_view(db, trip, alex)["changes"]
                    )
                )
            checksum = hashlib.sha256(snapshot.read_bytes()).digest()
            run("restore", "--backup", snapshot, "--db", restored)
            self.assertEqual(restored.stat().st_mode & 0o777, 0o600)
            self.assertEqual(hashlib.sha256(snapshot.read_bytes()).digest(), checksum)
            with closing(store.connect(restored)) as db:
                store.initialize(db)
                alex = store.get_member(db, trip, "alex-session")
                noa = store.get_member(db, trip, "noa-session")
                recovered = store.trip_view(db, trip, alex)
                item, = checklist.visible(db, trip, alex)
                self.assertEqual((item["name"], item["done"], item["version"]), ("Pasaporte personal", True, 2))
                self.assertEqual(checklist.visible(db, trip, noa), [])
                self.assertEqual(costs.view(db, trip, alex)["totals"]["personal"], {"EUR": "250.30"})
                self.assertEqual(costs.view(db, trip, noa)["entries"], [])
                self.assertEqual(
                    [c["id"] for c in recovered["changes"]], ["m03", "m02", "m01"]
                )
                self.assertEqual(recovered["notices"], ["m03"])
                self.assertEqual(capture.pasted_evidence(db, trip, alex, bid), pasted)
                self.assertEqual(capture.pasted_draft(db, trip, alex, pending)["original"], "Texto aún por revisar")
                with self.assertRaises(store.Problem):
                    capture.pasted_evidence(db, trip, noa, bid)
                self.assertEqual(recovered["bookings"][0]["depart"], "13:00")
                self.assertEqual(server.calendar(store.trip_view(db, trip)), calendar)
                rental = next(b for b in recovered["bookings"] if b["id"] == car)
                self.assertEqual((rental["kind"], rental["from"], rental["to"], rental["arriveDate"], rental["arrive"]),
                                 ("car", "Terminal", "Puerto", "2027-02-11", "14:30"))
                self.assertEqual(rental["private"]["returnInstructions"], "BUZON-PRIVADO")
                self.assertEqual(store.document(db, trip, alex, car)["content"], voucher)
                public = next(b for b in store.trip_view(db, trip, noa)["bookings"] if b["id"] == car)
                self.assertNotIn("private", public)
                with self.assertRaises(store.Problem):
                    store.document(db, trip, noa, car)
                self.assertEqual(
                    store.document(db, trip, alex, "flight-a")["content"], pdf
                )
                self.assertNotIn("FICT-A7", json.dumps(store.trip_view(db, trip, noa)))
                with self.assertRaises(store.Problem):
                    store.document(db, trip, noa, "flight-a")
                store.import_demo_message(db, trip, alex, "m04")
                self.assertEqual(
                    store.trip_view(db, trip, alex)["changes"][0]["id"], "m04"
                )

    def test_failed_copy_leaves_source_and_existing_destinations_intact(self):
        with tempfile.TemporaryDirectory() as td:
            folder = Path(td)
            source = folder / "source.sqlite3"
            dest = folder / "target.sqlite3"
            source.write_bytes(b"not a database")
            with self.assertRaises(sqlite3.DatabaseError):
                recovery.copy_database(source, dest)
            self.assertFalse(dest.exists())
            self.assertEqual(source.read_bytes(), b"not a database")
            dest.write_bytes(b"keep")
            with self.assertRaises(FileExistsError):
                recovery.copy_database(source, dest)
            self.assertEqual(dest.read_bytes(), b"keep")
            target = folder / "another.sqlite3"
            Path(str(target) + "-wal").write_bytes(b"wal")
            with self.assertRaises(FileExistsError):
                recovery.copy_database(source, target)
            self.assertFalse(target.exists())
