import base64
import email
import json
import os
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from email import policy
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from test_trip import Browser

import notifications
import planning
import recovery
import server
import store


class CaptureSMTP(socketserver.StreamRequestHandler):
    """Servidor SMTP de loopback. El buzón permanece en memoria."""

    def finish(self):
        try:
            super().finish()
        finally:
            if self.connection is not self.request:
                self.connection.close()

    def handle(self):
        def reply(line):
            self.wfile.write((line + "\r\n").encode())

        reply("220 localhost ready")
        rcpt = ""
        tls = getattr(self.server, "tls", None)
        encrypted = authenticated = False
        while raw := self.rfile.readline():
            line = raw.decode().strip()
            command = line.split(" ", 1)[0].upper()
            if command == "EHLO" and tls:
                reply("250-localhost")
                reply("250 AUTH PLAIN" if encrypted else "250 STARTTLS")
            elif command == "STARTTLS" and tls and not encrypted:
                reply("220 Ready for TLS")
                self.rfile.close()
                self.wfile.close()
                self.connection = tls.wrap_socket(self.request, server_side=True)
                self.rfile = self.connection.makefile("rb")
                self.wfile = self.connection.makefile("wb", buffering=0)
                encrypted = True
            elif command == "AUTH" and encrypted:
                try:
                    username = base64.b64decode(line.split()[-1], validate=True).split(b"\0")[1]
                except (ValueError, IndexError):
                    username = b""
                expected = base64.b64encode(
                    b"\0" + username + b"\0" + self.server.password.encode()
                ).decode()
                authenticated = bool(username) and username == getattr(self.server, "user", username) and line == "AUTH PLAIN " + expected
                reply("235 OK" if authenticated else "535 Invalid credentials")
            elif command == "MAIL" and tls and not authenticated:
                reply("530 Authentication required")
            elif command in ("EHLO", "HELO", "MAIL", "RSET"):
                reply("250 localhost")
            elif command == "RCPT":
                rcpt = line.split("<")[1].split(">")[0]
                reply("250 Ok")
            elif command == "DATA":
                mode = self.server.mode
                if mode == "defer":
                    reply("451 Try later")
                    continue
                reply("354 Send data")
                parts = []
                while raw := self.rfile.readline():
                    if raw == b".\r\n":
                        break
                    parts.append(raw[1:] if raw.startswith(b"..") else raw)
                self.server.messages.append(
                    (
                        rcpt,
                        email.message_from_bytes(
                            b"".join(parts), policy=policy.default
                        ),
                    )
                )
                if mode == "disconnect":
                    return
                reply("250 Message accepted")
            elif command == "QUIT":
                reply("221 Bye")
                return
            else:
                reply("502 Unknown")


class Alerts(unittest.TestCase):
    def run_server(self, http):
        self.addCleanup(http.server_close)
        threading.Thread(
            target=http.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        ).start()
        self.addCleanup(http.shutdown)
        return http

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "trips.db"
        with closing(store.connect(self.path)) as db:
            store.initialize(db)
        self.mail = self.run_server(
            socketserver.ThreadingTCPServer(("127.0.0.1", 0), CaptureSMTP)
        )
        self.mail.messages, self.mail.mode = [], "ok"
        self.smtp = notifications.SMTPConfig(
            "127.0.0.1",
            self.mail.server_address[1],
            "local",
            "viaje@example.invalid",
            "",
            "",
        )
        self.app = self.run_server(
            ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        )
        self.app.db_path, self.app.smtp = self.path, self.smtp
        self.alex = Browser(self.app.server_port)
        self.trip = self.alex.post("/api/demo")["id"]
        self.root = "/api/trips/" + self.trip
        self.endpoint = self.root + "/notifications"
        self.now = int(time.time())

    def member(self, who):
        client = Browser(self.app.server_port)
        token = self.alex.post(self.root + "/invite", {"member": who})["token"]
        client.post("/api/join", {"token": token})
        return client

    def tick(self, stamp=None):
        notifications.tick(
            self.path, self.smtp, None, now=self.now if stamp is None else stamp
        )

    def subscribe(self, client, address):
        preferences = {
            "action": "subscribe",
            "address": address,
            "lead": 60,
            "changes": True,
            "kinds": ["flight"],
        }
        self.assertEqual("pending", client.post(self.endpoint, preferences)["state"])
        self.tick()
        self.assertEqual(address, self.mail.messages[-1][0])
        code = self.mail.messages[-1][1].get_content().strip().splitlines()[-1]
        self.assertEqual(
            "active",
            client.post(self.endpoint, {"action": "confirm", "code": code})["state"],
        )
        return preferences

    def test_verified_changes_scoped_once_and_private(self):
        sam, luz, noa = [self.member(m) for m in ("sam", "luz", "noa")]
        for client, name in (
            (self.alex, "alex"),
            (sam, "sam"),
            (luz, "luz"),
            (noa, "noa"),
        ):
            self.subscribe(client, name + "@example.invalid")
        for msg in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + msg)
        self.tick()
        self.assertEqual(4, len(self.mail.messages))
        for client in (sam, self.alex):
            client.post(self.root + "/changes/m03/approve")
        self.alex.post(self.root + "/replay/m04")
        with ThreadPoolExecutor(2) as pool:
            list(pool.map(lambda _: self.tick(), range(2)))
        self.tick()
        sent = self.mail.messages[4:]
        self.assertCountEqual(
            [x[0] for x in sent], ["sam@example.invalid", "alex@example.invalid"]
        )
        for _, msg in sent:
            self.assertIn("cambio", msg.get_content())
            for value in ("FICT-A7", "NOTA-LILA", "TPF202", "aerolinea", "href="):
                self.assertNotIn(value, msg.get_content())
        token = self.alex.post(self.root + "/share", {})["share"]
        self.assertNotIn("example.invalid", json.dumps(noa.get(self.root)))
        self.assertNotIn(b"example.invalid", noa.get("/s/" + token + "/calendar.ics"))

    def test_train_reminder_follows_rail_preferences_and_hides_the_seat(self):
        pref = self.subscribe(self.alex, "alex@example.invalid")
        data = {"kind": "train", "date": "2027-03-02", "from": "Norte", "to": "Sur", "depart": "16:00",
                "travelers": ["alex"], "seat": "PRIV-11A"}
        bid = self.alex.post(self.root + "/bookings", data)["id"]
        when = int(store.local_instant(data["date"], data["depart"], "Asia/Manila").timestamp()) - 1800
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": ["train"]})
        with closing(store.connect(self.path)) as db:
            notifications.schedule(db, when, "local")
            self.assertEqual(db.execute("SELECT COUNT(*) FROM email_outbox WHERE booking=?", (bid,)).fetchone()[0], 1)
            db.commit()
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": ["transfer"]})
        with closing(store.connect(self.path)) as db:
            # The previous release queues a reminder for a rail journey as a transfer.
            db.execute("""INSERT OR IGNORE INTO email_outbox(subscription,kind,ref,booking,deadline)
                          SELECT id,'reminder','legacy',?,? FROM email_subscriptions WHERE trip=?""",
                       (bid, when + 1800, self.trip))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM email_outbox WHERE booking=?", (bid,)).fetchone()[0], 0)
            db.commit()
        self.tick(when)
        self.assertEqual(len(self.mail.messages), 1)
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": ["train"]})
        self.tick(when)
        self.assertEqual(len(self.mail.messages), 2)
        text = self.mail.messages[-1][1].get_content()
        self.assertIn("reserva de tren", text)
        self.assertNotIn("PRIV-11A", text)

    def test_cruise_reminder_requires_its_own_subscription(self):
        pref = self.subscribe(self.alex, "alex@example.invalid")
        leg = {"kind": "cruise", "date": "2027-03-02", "from": "Coron", "to": "Manila", "depart": "16:00",
               "arrive": "22:00", "travelers": ["alex"], "cabin": "PRIV-11A"}
        bid = self.alex.post(self.root + "/bookings", leg)["id"]
        when = int(store.local_instant(leg["date"], leg["depart"], "Asia/Manila").timestamp()) - 1800
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": ["ferry"]})
        with closing(store.connect(self.path)) as db, db:
            db.execute("""INSERT INTO email_outbox(subscription,kind,ref,booking,deadline)
                          SELECT id,'reminder','legacy',?,? FROM email_subscriptions WHERE trip=?""", (bid, when + 1800, self.trip))
            self.assertEqual(db.execute("SELECT count(*) FROM email_outbox WHERE booking=?", (bid,)).fetchone()[0], 0)
        self.tick(when)
        self.assertEqual(len(self.mail.messages), 1)
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": ["cruise"]})
        self.tick(when)
        self.assertIn("reserva de crucero", self.mail.messages[-1][1].get_content())
        self.assertNotIn("PRIV-11A", self.mail.messages[-1][1].get_content())

    def test_visit_reminders_respect_categories_and_private_meeting_point(self):
        pref = self.subscribe(self.alex, "alex@example.invalid")
        data = {"date": "2027-03-02", "location": "Reserva", "depart": "16:00", "travelers": ["alex"],
                "address": "PUNTO-PRIVADO", "partySize": 7}
        ids = {kind: self.alex.post(self.root + "/bookings", {**data, "kind": kind})["id"]
               for kind in ("restaurant", "activity")}
        when = int(store.local_instant(data["date"], data["depart"], "Asia/Manila").timestamp()) - 1800
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": list(ids)})
        with closing(store.connect(self.path)) as db:
            notifications.schedule(db, when, "local")
            self.assertEqual(db.execute("SELECT COUNT(*) FROM email_outbox WHERE kind='reminder'").fetchone()[0], 2)
            db.commit()
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "kinds": ["restaurant", "transfer"]})
        with closing(store.connect(self.path)) as db:
            db.execute("""INSERT OR IGNORE INTO email_outbox(subscription,kind,ref,booking,deadline)
                          SELECT id,'reminder','previous',?,? FROM email_subscriptions WHERE trip=?""",
                       (ids["activity"], when + 1800, self.trip))
            self.assertEqual([r[0] for r in db.execute("SELECT booking FROM email_outbox WHERE kind='reminder'")],
                             [ids["restaurant"]])
            db.commit()
        self.tick(when)
        self.assertEqual(len(self.mail.messages), 2)
        body = self.mail.messages[-1][1].get_content()
        self.assertIn("restaurante", body)
        self.assertIn("Inicio", body)
        self.assertNotIn("PUNTO-PRIVADO", body)

    def test_rental_pickup_and_corrected_return_are_independent(self):
        pref = self.subscribe(self.alex, "alex@example.invalid")
        data = {"kind": "car", "date": "2027-03-02", "depart": "09:00", "arriveDate": "2027-03-04",
                "arrive": "10:00", "from": "Oficina Norte", "to": "Oficina Sur", "travelers": ["alex"],
                "returnInstructions": "CAJA-PRIVADA"}
        bid = self.alex.post(self.root + "/bookings", data)["id"]
        def due(day, clock):
            return int(store.local_instant(day, clock, "Asia/Manila").timestamp()) - 1800
        pickup, original = due(data["date"], data["depart"]), due(data["arriveDate"], data["arrive"])
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "changes": False, "kinds": ["transfer"]})
        self.tick(pickup)
        self.assertEqual(len(self.mail.messages), 1)
        self.alex.post(self.endpoint, {**pref, "action": "preferences", "changes": False, "kinds": ["car"]})
        self.tick(pickup)
        self.tick(pickup)
        self.assertIn("Recogida a las 09:00", self.mail.messages[-1][1].get_content())
        with closing(store.connect(self.path)) as db:
            notifications.schedule(db, original, "local")
            # An older scheduler attempts to enqueue the rental as a transfer.
            db.execute("""INSERT OR IGNORE INTO email_outbox(subscription,kind,ref,booking,deadline)
                          SELECT id,'reminder','old-transfer',?,? FROM email_subscriptions WHERE trip=?""",
                       (bid, original + 1800, self.trip))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM email_outbox WHERE booking=? AND state='queued'", (bid,)).fetchone()[0], 1)
            db.commit()
        self.alex.post(self.root + "/proposals", {"booking": bid, "time": "09:00", "arrive": "11:20", "reason": "Prórroga"})
        change, = (c["id"] for c in self.alex.get(self.root)["changes"] if c["booking"] == bid)
        self.alex.post(self.root + "/changes/" + change + "/approve")
        self.tick(original)
        self.assertEqual(len(self.mail.messages), 2)
        self.tick(due(data["arriveDate"], "11:20"))
        self.tick(due(data["arriveDate"], "11:20"))
        self.assertEqual(len(self.mail.messages), 3)
        final = self.mail.messages[-1][1].get_content()
        self.assertIn("Devolución a las 11:20", final)
        self.assertNotIn("CAJA-PRIVADA", final)

    def test_reminders_use_deadline_zone_preferences_and_latest_schedule(self):
        pref = self.subscribe(self.alex, "alex@example.invalid")

        def when(t):
            return int(datetime.fromisoformat("2027-02-06T" + t + "+08:00").timestamp())

        self.tick(when("12:00"))
        self.assertEqual(1, len(self.mail.messages))
        for id in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + id)
        self.alex.post(
            self.endpoint, {**pref, "action": "preferences", "changes": False}
        )
        self.alex.post(self.root + "/changes/m03/approve")
        self.tick(when("11:14"))
        self.assertEqual(1, len(self.mail.messages))
        self.tick(when("11:15"))
        msg = self.mail.messages[-1][1].get_content()
        self.assertIn("12:15", msg)
        self.assertIn("Asia/Manila", msg)
        self.assertNotIn("FICT", msg)
        self.tick(when("11:30"))
        self.tick(when("14:30"))
        self.assertEqual(2, len(self.mail.messages))
        self.alex.post(self.endpoint, {"action": "disable"})
        self.assertEqual("off", self.alex.get(self.endpoint)["state"])

    def test_retry_confirmed_rejection_and_ambiguous_handoff(self):
        self.subscribe(self.alex, "alex@example.invalid")
        for id in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + id)
        self.alex.post(self.root + "/changes/m03/approve")
        self.mail.mode = "defer"
        self.tick()
        self.assertEqual("queued", self.alex.get(self.endpoint)["delivery"])
        self.mail.mode = "disconnect"
        self.tick(self.now + 61)
        self.assertEqual("uncertain", self.alex.get(self.endpoint)["delivery"])
        self.mail.mode = "ok"
        self.tick(self.now + 180)
        self.assertEqual(2, len(self.mail.messages))

    def test_verification_and_restore_do_not_reactivate_email(self):
        other = self.member("sam")
        pref = {
            "action": "subscribe",
            "address": "personal@example.invalid",
            "lead": 30,
            "changes": True,
            "kinds": [],
        }
        self.alex.post(self.endpoint, pref)
        self.alex.post(self.endpoint, pref, 429)
        other.post(self.endpoint, pref, 429)
        self.tick()
        code = self.mail.messages[-1][1].get_content().strip().splitlines()[-1]
        other.post(self.endpoint, {"action": "confirm", "code": code}, 400)
        self.alex.post(self.endpoint, {"action": "confirm", "code": code})
        snap = self.path.with_name("saved.db")
        restored = self.path.with_name("restored.db")
        recovery.copy_database(self.path, snap)
        recovery.copy_database(snap, restored, restore=True)
        self.app.db_path = restored
        self.assertEqual("off", self.alex.get(self.endpoint)["state"])
        with closing(store.connect(restored)) as db:
            self.assertEqual(
                0, db.execute("SELECT COUNT(*) FROM email_outbox").fetchone()[0]
            )

    def test_disable_during_smtp_envelope_suppresses_message(self):
        self.subscribe(self.alex, "alex@example.invalid")
        for msg in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + msg)
        self.alex.post(self.root + "/changes/m03/approve")
        real_send = notifications.send

        def unsubscribe_first(config, recipient, handoff):
            self.alex.post(self.endpoint, {"action": "disable"})
            return real_send(config, recipient, handoff)

        with patch.object(notifications, "send", side_effect=unsubscribe_first):
            self.tick()
        self.assertEqual(1, len(self.mail.messages))

    def test_server_starts_configured_sender(self):
        self.alex.post(
            self.endpoint,
            {
                "action": "subscribe",
                "address": "worker@example.invalid",
                "lead": 60,
                "changes": True,
                "kinds": [],
            },
        )
        env = {
            "PATH": os.environ["PATH"],
            "TRIPPANEL_SMTP_MODE": "local",
            "TRIPPANEL_SMTP_HOST": "127.0.0.1",
            "TRIPPANEL_SMTP_PORT": str(self.smtp.port),
            "TRIPPANEL_SMTP_FROM": self.smtp.sender,
        }
        app = subprocess.Popen(
            [
                sys.executable,
                str(store.ROOT / "server.py"),
                "--port",
                "0",
                "--db",
                str(self.path),
            ],
            env=env,
            stdout=subprocess.DEVNULL,
        )
        try:
            deadline = time.monotonic() + 10
            while (
                not self.mail.messages
                and app.poll() is None
                and time.monotonic() < deadline
            ):
                time.sleep(0.05)
            self.assertEqual(
                [m[0] for m in self.mail.messages], ["worker@example.invalid"]
            )
            code = self.mail.messages[0][1].get_content().strip().splitlines()[-1]
            self.alex.post(self.endpoint, {"action": "confirm", "code": code})
        finally:
            app.terminate()
            app.wait(timeout=5)

    def test_hosted_queue_waits_for_valid_group_grant(self):
        self.subscribe(self.alex, "alex@example.invalid")
        for msg in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + msg)
        self.alex.post(self.root + "/changes/m03/approve")
        cfg = SimpleNamespace(binding="account-contract")
        with closing(store.connect(self.path)) as db:
            db.execute("UPDATE email_subscriptions SET binding=?", (cfg.binding,))
            person = db.execute("SELECT principal FROM email_subscriptions").fetchone()[
                0
            ]
        notifications.tick(self.path, self.smtp, cfg, now=self.now)
        self.assertEqual(1, len(self.mail.messages))
        with closing(store.connect(self.path)) as db:
            db.execute(
                "INSERT INTO account_sessions VALUES(?,?,?,?,?,?)",
                (
                    store.digest("device"),
                    person,
                    cfg.binding,
                    "sid",
                    self.now,
                    self.now + 600,
                ),
            )
        notifications.tick(self.path, self.smtp, cfg, now=self.now + 61)
        self.assertEqual(2, len(self.mail.messages))

    def test_stale_unsent_reminder_is_cancelled_after_reschedule(self):
        pref = self.subscribe(self.alex, "alex@example.invalid")
        self.alex.post(
            self.endpoint, {**pref, "action": "preferences", "changes": False}
        )
        stamp = int(datetime.fromisoformat("2027-02-06T14:00+08:00").timestamp())
        self.mail.mode = "defer"
        self.tick(stamp)
        self.assertEqual("queued", self.alex.get(self.endpoint)["delivery"])
        for msg in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + msg)
        self.alex.post(self.root + "/changes/m03/approve")
        self.mail.mode = "ok"
        self.tick(stamp + 61)
        self.assertEqual(1, len(self.mail.messages))

    def test_checkout_requires_approval_and_links_have_no_gap_analysis(self):
        api = self.root + "/bookings"
        self.alex.post(
            api,
            {
                "kind": "stay",
                "date": "2027-02-08",
                "location": "Hotel",
                "checkIn": "16:00",
                "checkOutDate": "2027-02-07",
                "travelers": ["alex"],
            },
            400,
        )
        self.alex.post(
            api,
            {
                "kind": "flight",
                "date": "2027-02-10",
                "from": "Aeropuerto",
                "to": "Casa",
                "depart": "17:00",
                "flightNumber": "ABC",
                "travelers": ["alex"],
            },
        )

        def lodging():
            return [
                g for g in self.alex.get(self.root)["gaps"] if g["kind"] == "lodging"
            ]

        self.assertEqual(lodging()[0]["start"], "2027-02-07")
        proposal = {
            "booking": "stay-a",
            "time": "16:00",
            "checkOutDate": "2027-02-10",
            "reason": "Confirmación del hotel",
        }
        self.alex.post(self.root + "/proposals", proposal)
        self.assertTrue(lodging())
        change = self.alex.get(self.root)["changes"][0]["id"]
        self.alex.post(self.root + "/changes/" + change + "/approve")
        self.assertEqual(lodging(), [])
        token = self.alex.post(self.root + "/share", {})["share"]
        share = self.alex.get("/s/" + token)
        self.assertIn(b"2027-02-10", share)
        self.assertNotIn(b"Revisar traslado", share)
        self.assertNotIn(b"FICT-A7", share)


class Gaps(unittest.TestCase):
    def test_connection_clock_changes_and_ambiguous_itineraries(self):
        with closing(store.connect(":memory:")) as db:
            store.initialize(db)
            arriving = {"id": "ferry", "kind": "ferry", "date": "2027-03-27", "depart": "23:00",
                        "arriveDate": "2027-03-28", "arrive": "01:50", "travelers": ["a"]}
            flight = {"id": "flight", "kind": "flight", "date": "2027-03-28", "depart": "04:00",
                      "bagDropCloses": "03:15", "travelers": ["a"]}
            view = {"id": "trip", "timezone": "Europe/Madrid", "bookings": [flight, arriving]}
            def links():
                return planning.connections(db, view, {"id": "a"})
            self.assertEqual(links()[0]["gross"], 25)
            flight["bagDropCloses"] = "02:15"
            self.assertEqual(links(), [])
            flight["bagDropCloses"] = "03:15"
            view["bookings"].append({**flight, "id": "otro"})
            self.assertEqual(links(), [])

    def test_timezone_transition_and_local_transport_configuration(self):
        for day in ("2027-03-28", "2027-10-31"):
            self.assertIsNone(
                notifications.milestone(
                    {"date": day, "depart": "02:30"}, "Europe/Madrid"
                )
            )
        epoch, _ = notifications.milestone(
            {"date": "2027-10-31", "depart": "04:00"}, "Europe/Madrid"
        )
        self.assertEqual(
            epoch, int(datetime.fromisoformat("2027-10-31T03:00+00:00").timestamp())
        )
        with (
            patch.dict(
                "os.environ",
                {
                    "TRIPPANEL_SMTP_HOST": "smtp.example.invalid",
                    "TRIPPANEL_SMTP_FROM": "trip@example.invalid",
                    "TRIPPANEL_SMTP_MODE": "local",
                },
                clear=True,
            ),
            self.assertRaises(ValueError),
        ):
            notifications.SMTPConfig.environment()

    def test_overnight_group_and_chained_transfers(self):
        def flight(i, day, origin, dest, depart, arrive, **extra):
            return {
                "id": i,
                "kind": "flight",
                "date": day,
                "from": origin,
                "to": dest,
                "depart": depart,
                "arrive": arrive,
                "travelers": ["a", "b"],
            } | extra

        d1, d2, d3 = "2027-02-06", "2027-02-07", "2027-02-08"
        arriving = flight("out", d1, "A", "B", "23:55", "01:15", arriveDate=d2)
        leaving = flight("back", d3, "D", "A", "10:00", "11:50", bagDropCloses="09:30")
        hotel = {
            "id": "hotel",
            "kind": "stay",
            "date": d2,
            "location": "B",
            "checkIn": "14:00",
            "checkOutDate": d3,
            "travelers": ["a"],
        }
        one = flight(
            "t1", d3, "B", "C", "08:00", "08:25", kind="transfer", travelers=["a"]
        )
        two = flight(
            "t2", d3, "C", "D", "08:30", "09:00", kind="transfer", travelers=["a"]
        )
        bookings = [arriving, leaving, hotel, two, one]
        gaps = planning.itinerary_gaps(bookings)
        self.assertEqual([g["travelers"] for g in gaps], [["b"], ["b"]])
        self.assertEqual((gaps[0]["start"], gaps[0]["end"]), (d2, d3))
        two["arrive"] = "09:45"
        self.assertTrue(
            any("a" in g["travelers"] for g in planning.itinerary_gaps(bookings))
        )
        two.update(arrive="", depart="")
        self.assertFalse(
            any("a" in g["travelers"] for g in planning.itinerary_gaps(bookings))
        )
