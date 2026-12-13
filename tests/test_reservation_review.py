"""Aprobación, archivo, vínculos privados e idempotencia en web y MCP."""

import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
from email.message import EmailMessage
from http.server import ThreadingHTTPServer
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
import zipfile

import notifications
import server
import store
from test_trip import Browser


class ReservationReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.http.db_path = Path(temp.name) / "reviews.db"
        with closing(store.connect(cls.http.db_path)) as db:
            store.initialize(db)
        cls.addClassCleanup(cls.http.server_close)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.http.shutdown)

    def setUp(self):
        self.owner = Browser(self.http.server_port)
        self.trip = self.owner.post("/api/trips", {
            "title": "Vacaciones", "timezone": "UTC", "date": "2021-01-01", "name": "Ari",
        })["id"]
        self.path = "/api/trips/" + self.trip
        self.me = self.owner.get(self.path)["me"]
        self.contributor = self.invite("contributor")
        self.reader = self.invite("viewer")
        self.outside = self.invite("reviewer")
        self.pdf = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
        self.args = {
            "kind": "flight", "date": "2021-01-01", "flightNumber": "BC101", "depart": "12:00",
            "from": "Puerto Azul", "to": "Villa Norte", "locator": "SECRETO33", "note": "NOTA OCULTA",
            "travelers": [p.get(self.path)["me"] for p in (self.owner, self.contributor, self.reader)],
            "pdf": base64.b64encode(self.pdf).decode(), "requestId": "alta-1",
        }
        self.bid = self.owner.post(self.path + "/bookings", self.args)["id"]
        self.url = self.path + "/booking-changes"
        self.cancel = {"operation": "cancel", "booking": self.bid, "reason": "Recibido", "revision": 0}

    def invite(self, role):
        invite = self.owner.post(self.path + "/invite", {"name": role, "role": role})
        person = Browser(self.http.server_port)
        person.post("/api/join", invite)
        return person

    def rpc(self, token, name, args):
        headers = {"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"}
        response = self.owner.request("POST", "/mcp", {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": name, "arguments": args}}, extra_headers=headers)
        return response["result"]

    def test_proposal_limits_permissions_comparison_and_races(self):
        change = {**self.cancel, "operation": "correct", "flightNumber": "BC102", "time": "11:10",
                  "to": "Villa Sur", "departureTerminal": "T4", "departureTimezone": "Pacific/Auckland"}
        for extra in ({"private": {}}, {"travelers": [self.me]}, {"location": "No"}, {"flightNumber": "SECRETO33"},
                      {"revision": False}, {"cancelled": True}, {"operation": "cancel"}, {"time": "25:00"},
                      {"departureTimezone": "Zona/Imposible"}):
            self.owner.post(self.url, {**change, **extra}, 400)
        self.owner.post(self.url, {**change, "revision": 1}, 409)
        self.reader.post(self.url, change, 403)
        self.outside.post(self.url, change, 404)
        with ThreadPoolExecutor(2) as pool:
            first, retry = pool.map(lambda _: self.contributor.post(self.url, change), range(2))
        self.assertEqual(first, retry)
        original = self.owner.get(self.path)
        self.assertEqual(original["bookings"][0]["to"], "Villa Norte")
        self.assertEqual(original["notices"], [])
        proposal, = original["changes"]
        self.assertEqual(proposal["previous"]["flightNumber"], "BC101")
        self.assertEqual(proposal["patch"]["to"], "Villa Sur")
        self.assertEqual(self.outside.get(self.path)["changes"], [])
        approve = self.path + "/changes/" + first["id"] + "/approve"
        self.contributor.post(approve, {}, 403)
        self.outside.post(approve, {}, 403)
        self.owner.post(approve)
        self.owner.post(approve)
        saved = self.owner.get(self.path)
        flight, = saved["bookings"]
        self.assertEqual((flight["flightNumber"], flight["to"], flight["depart"], flight["revision"]),
                         ("BC102", "Villa Sur", "11:10", 1))
        self.assertEqual(original["bookings"][0]["private"], flight["private"])
        self.assertEqual(flight["trackingDate"], "2021-01-02")
        self.assertEqual(saved["notices"], [first["id"]])
        self.assertEqual(self.contributor.post(self.url, change)["status"], "applied")
        self.owner.post(self.url, self.cancel, 409)
        self.assertEqual(self.reader.get(self.path + "/documents/" + self.bid), self.pdf)

    def test_correction_closes_only_competing_proposals_and_preserves_receipts(self):
        token = self.owner.post(self.path + "/credentials", {
            "label": "Ayuda", "scopes": ["contribute", "read"]})["token"]
        proposal = {"booking": self.bid, "requestId": "hora", "time": "14:00", "reason": "Horario inicial"}
        first = self.rpc(token, "propose_time", proposal)["structuredContent"]
        correction = {**self.cancel, "operation": "correct", "time": "15:00", "requestId": "cambio"}
        accepted = self.rpc(token, "propose_booking_change", correction)["structuredContent"]
        other = self.owner.post(self.path + "/bookings", {
            "kind": "stay", "date": "2021-01-02", "location": "Hotel", "travelers": [self.me]})["id"]
        independent = self.owner.post(self.url, {**self.cancel, "booking": other})["id"]
        data = self.schedule_email()
        inbox = self.path + "/mail"
        receipt = self.owner.post(inbox + "/import", data)
        self.assertEqual(receipt["state"], "proposal")

        self.owner.post(self.path + "/changes/" + accepted["id"] + "/approve")
        view = self.owner.get(self.path)
        states = {accepted["id"]: "applied", first["id"]: "closed", receipt["change_id"]: "closed",
                  independent: "pending"}
        self.assertEqual({c["id"]: c["status"] for c in view["changes"]}, states)
        history = next(c for c in view["changes"] if c["id"] == first["id"])
        self.assertEqual((history["previous"], history["patch"], history["body"]),
                         ({"depart": "12:00"}, {"depart": "14:00"}, proposal["reason"]))
        self.assertEqual(view["notices"], [accepted["id"]])
        self.assertEqual(self.owner.get(inbox)["receipts"][0]["state"], "closed")
        self.assertEqual(self.owner.post(inbox + "/import", data)["state"], "closed")
        self.assertEqual(self.rpc(token, "propose_time", proposal)["structuredContent"], {**first, "status": "closed"})
        self.assertEqual(self.rpc(token, "propose_booking_change", correction)["structuredContent"],
                         {**accepted, "status": "applied"})
        changes = self.rpc(token, "get_changes", {})["structuredContent"]["changes"]
        self.assertEqual({c["id"]: c["status"] for c in changes}, states)
        self.owner.post(self.path + "/changes/" + first["id"] + "/approve", {}, 409)
        for change in (accepted["id"], first["id"], receipt["change_id"]):
            self.owner.post(self.path + "/changes/" + change + "/decline", {}, 409)
        self.assertEqual(self.owner.get(self.path)["changes"], view["changes"])

    def test_startup_closes_obsolete_proposals_from_older_server(self):
        self.owner.post(self.path + "/proposals", {"booking": self.bid, "time": "13:00", "reason": "Anterior"})
        self.owner.post(self.url, self.cancel)
        with closing(store.connect(self.http.db_path)) as db:
            # An older release updates the active view without closing the old proposals.
            db.execute("UPDATE bookings SET revision=revision+1 WHERE trip=? AND id=?", (self.trip, self.bid))
        self.owner.post(self.path + "/proposals", {"booking": self.bid, "time": "15:00", "reason": "Actual"})
        with closing(store.connect(self.http.db_path)) as db:
            store.initialize(db)
            store.initialize(db)
        view = self.owner.get(self.path)
        self.assertEqual([(c["base"], c["status"]) for c in view["changes"]],
                         [(1, "pending"), (0, "closed"), (0, "closed")])
        self.assertEqual(self.owner.post(self.url, self.cancel)["status"], "closed")
        self.assertEqual(view["notices"], [])

    def test_recover_after_interrupted_migration_preserves_original_table(self):
        with closing(store.connect(":memory:")) as db:
            db.executescript("""
                CREATE TABLE trips(id TEXT PRIMARY KEY);
                CREATE TABLE bookings(trip TEXT REFERENCES trips,id TEXT,data TEXT NOT NULL,
                    revision INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL, PRIMARY KEY(trip,id));
                CREATE TABLE tickets(trip TEXT,booking TEXT,FOREIGN KEY(trip,booking) REFERENCES bookings);
                INSERT INTO trips VALUES('viaje');
                INSERT INTO bookings VALUES('viaje','ida','{}',4,'fecha');
                INSERT INTO tickets VALUES('viaje','ida');
            """)
            db.set_authorizer(lambda action, *_: sqlite3.SQLITE_DENY if action == sqlite3.SQLITE_CREATE_VIEW
                              else sqlite3.SQLITE_OK)
            with self.assertRaises(sqlite3.DatabaseError):
                store.install_booking_archive(db)
            db.set_authorizer(None)
            self.assertEqual(db.execute("SELECT type FROM sqlite_schema WHERE name='bookings'").fetchone()[0], "table")
            self.assertEqual(db.execute("PRAGMA foreign_key_list(tickets)").fetchone()["table"], "bookings")
            store.install_booking_archive(db)
            store.install_booking_archive(db)
            self.assertEqual(db.execute("SELECT revision FROM bookings").fetchone()[0], 4)
            self.assertEqual(db.execute("PRAGMA foreign_key_list(tickets)").fetchone()["table"], "booking_records")
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_cancel_local_preserves_archive_excludes_copies_and_stops_reminders(self):
        now = int(datetime(2021, 1, 1, 11, 30, tzinfo=timezone.utc).timestamp())
        with closing(store.connect(self.http.db_path)) as db:
            db.execute("""INSERT INTO email_subscriptions
                          SELECT ?,trip,id,'local',session,'ari@example.invalid',1,'',0,60,1,'["flight"]'
                          FROM members WHERE trip=? AND id=?""", (self.trip, self.trip, self.me))
            notifications.schedule(db, now, "local")
            self.assertEqual(db.execute("SELECT kind FROM email_outbox WHERE booking=?", (self.bid,)).fetchone()[0], "reminder")
        self.owner.post(self.path + "/proposals", {"booking": self.bid, "time": "13:25", "reason": "Horario"})
        pending = self.contributor.post(self.url, self.cancel)
        approve = self.path + "/changes/" + pending["id"] + "/approve"
        self.owner.post(approve, {}, 409)
        self.owner.post(approve, {"confirmBooking": "otra"}, 409)
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 1)
        with ThreadPoolExecutor(2) as pool:
            accepted = list(pool.map(lambda _: self.owner.post(approve, {"confirmBooking": self.bid}), range(2)))
        self.assertEqual(accepted, [{}, {}])
        self.assertEqual(self.owner.post(self.path + "/bookings", self.args)["id"], self.bid)
        view = self.owner.get(self.path)
        self.assertEqual(view["bookings"], [])
        self.assertEqual(view["places"], {})
        self.assertEqual(view["notices"], [pending["id"]])
        self.assertEqual(view["cancelled"][0]["id"], self.bid)
        self.assertNotIn("private", view["cancelled"][0])
        self.assertEqual([c["status"] for c in view["changes"]], ["applied", "closed"])
        self.assertEqual(self.outside.get(self.path)["cancelled"], [])
        self.assertEqual(self.owner.get("/api/flight-history")["rows"], [])
        self.owner.get(self.path + "/documents/" + self.bid, 404)
        self.owner.get(self.path + "/offline.zip?doc=" + self.bid, 404)
        self.owner.post(self.path + "/proposals", {"booking": self.bid, "time": "15:00", "reason": "No"}, 404)
        shared = "/s/" + self.owner.post(self.path + "/share")["share"]
        for url in (self.path + "/offline", shared, shared + "/calendar.ics"):
            self.assertNotIn(b"Villa Norte", self.owner.get(url))
        with zipfile.ZipFile(io.BytesIO(self.owner.get(self.path + "/export.zip"))) as archive:
            export = json.loads(archive.read("viaje.json"))
            self.assertEqual(export["bookings"], [])
            self.assertEqual(export["changes"], [])
        copy = self.owner.post(self.path + "/duplicate/copia-prueba-2028", {
            "title": "Copia", "date": "2028-01-01", "sections": ["itinerary"]})
        self.assertEqual(self.owner.get("/api/trips/" + copy["id"])["planned"], [])
        with closing(store.connect(self.http.db_path)) as db:
            notifications.schedule(db, now, "local")
            outbox = db.execute("SELECT kind,ref FROM email_outbox WHERE booking=?", (self.bid,))
            self.assertEqual(list(map(tuple, outbox)), [("change", pending["id"])])
            queued = db.execute(notifications.DELIVERY + " AND q.booking=?", (now, now, "local", self.bid)).fetchone()
            self.assertIn("cancelada solo en TripPanel", notifications.pending_text(queued, now))
            # An old binary still attempting a reminder is blocked by the persisted trigger.
            db.execute("""INSERT INTO email_outbox(subscription,kind,ref,booking,deadline)
                          VALUES(?,'reminder','prueba',?,?)""", (self.trip, self.bid, now + 900))
            self.assertEqual(db.execute("SELECT count(*) FROM email_outbox WHERE booking=?", (self.bid,)).fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT content FROM documents WHERE booking=?", (self.bid,)).fetchone()[0], self.pdf)
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def schedule_email(self):
        msg = EmailMessage()
        msg["From"] = "notice@example.invalid"
        msg["Subject"] = "Confirmed schedule change"
        msg.set_content("Locator: SECRETO33\nPrevious flight: BC101\nNew departure: 13:00\nNew flight: BC102")
        return {"file": base64.b64encode(msg.as_bytes()).decode()}

    def test_decline_schedule_closes_only_selected_mail_and_preserves_privacy(self):
        inbox = self.path + "/mail"
        data = self.schedule_email()
        mail = self.owner.post(inbox + "/import", data)
        self.assertEqual(mail["state"], "proposal")
        change = mail["change_id"]
        url = self.path + "/changes/" + change
        token = self.owner.post(self.path + "/credentials", {
            "label": "Horarios", "scopes": ["contribute", "read"]})["token"]
        proposal = {"booking": self.bid, "requestId": "hora", "time": "14:00", "reason": "Otra opción"}
        other = self.rpc(token, "propose_time", proposal)["structuredContent"]
        before = self.owner.get(self.path)
        for person, status in ((self.reader, 403), (self.contributor, 403), (self.outside, 404)):
            person.post(url + "/decline", status=status)
        self.assertEqual(self.owner.get(self.path)["changes"], before["changes"])
        with ThreadPoolExecutor(2) as pool:
            replies = list(pool.map(lambda _: self.owner.post(url + "/decline"), range(2)))
        self.assertEqual(replies, [{"id": change, "status": "closed"}] * 2)
        self.owner.post(url + "/approve", status=409)
        self.contributor.post(url + "/decline", status=403)
        self.assertEqual(self.owner.get(inbox)["receipts"][0]["state"], "closed")
        self.assertEqual(self.owner.get(inbox + "/" + mail["id"])["state"], "closed")
        self.contributor.get(inbox + "/" + mail["id"], 404)
        self.assertEqual(self.outside.get(self.path)["changes"], [])
        for person in (self.contributor, self.reader):
            visible = person.get(self.path + "?drafts=first")
            self.assertEqual(visible["notices"], [])
            for hidden in (mail["id"], "notice@example.invalid", "Confirmed schedule change", "SECRETO33"):
                self.assertNotIn(hidden, json.dumps(visible["changes"]))
        for person in (self.owner, self.contributor):
            replay = person.post(inbox + "/import", data)
            self.assertEqual((replay["change_id"], replay["state"]), (change, "closed"))
            self.assertEqual(replay["id"] == mail["id"], person is self.owner)
        current = self.owner.get(self.path)
        pending, closed = before["changes"]
        self.assertEqual(current["changes"], [pending, {**closed, "status": "closed", "actor": self.me}])
        for field in ("bookings", "notices", "offlineCopy"):
            self.assertEqual(current[field], before[field])
        self.owner.post(self.path + "/changes/" + other["id"] + "/decline")
        self.assertEqual(self.rpc(token, "propose_time", proposal)["structuredContent"], {**other, "status": "closed"})
        self.assertEqual(self.owner.get(self.path)["notices"], [])

    def test_declined_offline_schedule_cannot_reopen_after_another_approval(self):
        patch = {"format": "trippanel-schedule-v1", "trip": self.trip, "member": self.me, "booking": self.bid,
                 "version": 0, "reason": "Cambio", "base": {"start": ["2021-01-01", "12:00"]},
                 "edits": {"start": ["2021-01-01", "12:50"]}}
        schedule = self.path + "/proposals"
        request = {"patch": patch, "reviewVersion": 0}
        change = self.owner.post(schedule + "/submit", request)["proposal"]
        self.owner.post(self.path + "/changes/" + change + "/decline")
        self.owner.post(schedule, {"booking": self.bid, "time": "13:00", "reason": "Nuevo horario"})
        latest = self.owner.get(self.path)["changes"][0]["id"]
        self.owner.post(self.path + "/changes/" + latest + "/approve")
        for action in ("/review", "/submit"):
            replay = self.owner.post(schedule + action, {**request, "reviewVersion": 1})
            self.assertEqual(replay, {"proposal": change, "status": "closed"})
        self.assertEqual(self.owner.post(self.path + "/changes/" + change + "/decline")["status"], "closed")
        view = self.owner.get(self.path)
        self.assertEqual([(c["id"], c["status"]) for c in view["changes"]], [(latest, "applied"), (change, "closed")])
        self.assertEqual(view["notices"], [latest])
        self.assertEqual(view["bookings"][0]["depart"], "13:00")

    def test_decline_never_applies_and_replayed_mail_does_not_reactivate(self):
        change = self.owner.post(self.url, self.cancel)["id"]
        url = self.path + "/changes/" + change
        self.contributor.post(url + "/decline", {}, 403)
        self.owner.post(url + "/decline")
        self.owner.post(url + "/decline")
        self.owner.post(url + "/approve", {"confirmBooking": self.bid}, 409)
        self.assertEqual(self.owner.get(self.path)["notices"], [])
        data = self.schedule_email()
        inbox = self.path + "/mail/import"
        receipt = self.owner.post(inbox, data)
        self.assertEqual(receipt["state"], "proposal")
        self.assertEqual(self.owner.post(inbox, data)["id"], receipt["id"])
        self.owner.post(self.path + "/changes/" + receipt["change_id"] + "/approve")
        flight, = self.owner.get(self.path)["bookings"]
        self.assertEqual((flight["flightNumber"], flight["depart"]), ("BC102", "13:00"))
        cancel = self.owner.post(self.url, {**self.cancel, "revision": 1})["id"]
        self.owner.post(self.path + "/changes/" + cancel + "/approve", {"confirmBooking": self.bid})
        self.assertEqual(self.owner.post(inbox, data)["state"], "cancelled")
        self.assertEqual(self.owner.get(self.path)["bookings"], [])

    def test_archived_calendar_entry_and_creation_receipt_remain_idempotent(self):
        leg = {"kind": "ferry", "from": "Uno", "to": "Dos", "date": "2021-01-02",
               "depart": "10:00", "travelers": [self.me]}
        payload = {**leg, "requestId": "ida-vuelta", "additionalLegs": [
            {**leg, "from": "Dos", "to": "Uno", "depart": "20:00"}]}
        receipt = self.owner.post(self.path + "/bookings", payload)
        first, last = receipt["legIds"]
        shared = "/s/" + self.owner.post(self.path + "/share")["share"]
        calendar = {"text": self.owner.get(shared + "/calendar.ics").decode(), "format": "ics"}
        change = self.owner.post(self.url, {**self.cancel, "booking": first})["id"]
        self.owner.post(self.path + "/changes/" + change + "/approve", {"confirmBooking": first})
        self.assertEqual(self.owner.post(self.path + "/bookings", payload), receipt)
        result = self.owner.post(self.path + "/migrations", calendar)["entries"]
        self.assertEqual(next(row["state"] for row in result if row["booking"] == first), "cancelled")
        self.assertEqual(next(row["state"] for row in result if row["booking"] == last), "existing")
        other = self.outside.post(self.path + "/migrations", calendar)["entries"]
        self.assertFalse(any(row.get("booking") == first or row["state"] == "cancelled" for row in other))
        self.assertEqual(self.owner.get(self.path)["imports"], [])

    def test_mcp_reuses_same_proposal_and_requires_explicit_cancellation(self):
        token = self.owner.post(self.path + "/credentials", {
            "label": "Ayuda", "scopes": ["contribute", "review", "read"]})["token"]
        args = {**self.cancel, "requestId": "mcp-1"}
        def call(name, data):
            return self.rpc(token, name, data)
        first = call("propose_booking_change", args)["structuredContent"]
        self.assertEqual(first, call("propose_booking_change", args)["structuredContent"])
        self.assertTrue(call("propose_booking_change", {**args, "reason": "Otra"})["isError"])
        summary = call("get_changes", {})["structuredContent"]
        self.assertNotIn("SECRETO33", json.dumps(summary))
        self.assertNotIn("NOTA OCULTA", json.dumps(summary))
        self.assertEqual(summary["changes"][0]["patch"], {"cancelled": True})
        self.assertTrue(call("approve_change", {"change": first["id"]})["isError"])
        result = call("approve_change", {"change": first["id"], "confirmBooking": self.bid})
        self.assertEqual(result["structuredContent"]["status"], "applied")
        self.assertEqual(call("get_itinerary", {})["structuredContent"]["bookings"], [])

    def test_duplicate_guard_compares_active_authorized_bookings_and_preserves_intent(self):
        path = self.path + "/bookings"
        revised = {**self.args, "locator": "secreto33", "requestId": "otro", "flightNumber": "BC 101"}
        review = self.owner.post(path, revised, 409)["review"]
        self.assertEqual(review["bookings"], [self.bid])
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 1)
        self.owner.post(path, {**revised, "confirmDistinct": "incorrecto"}, 409)
        self.owner.post(self.path + "/proposals", {"booking": self.bid, "time": "13:25", "reason": "Horario"})
        proposal = self.owner.get(self.path)["changes"][0]["id"]
        self.owner.post(self.path + "/changes/" + proposal + "/approve")
        stale = self.owner.post(path, {**revised, "confirmDistinct": review["confirmDistinct"]}, 409)["review"]
        confirmed = {**revised, "confirmDistinct": stale["confirmDistinct"]}
        other = self.owner.post(path, confirmed)
        self.assertNotEqual(other["id"], self.bid)
        self.assertEqual(self.owner.post(path, confirmed), other)
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 2)
        # Neither the duplicate warning nor the identifiers may reveal a booking without permission.
        separate = self.outside.post(path, revised)
        self.assertNotIn(separate["id"], [self.bid, other["id"]])

    def test_distinct_confirmed_numbers_share_route_and_locator(self):
        path = self.path + "/bookings"
        self.owner.post(path, {**self.args, "flightNumber": "BC102", "requestId": "segunda"})
        self.owner.post(path, {**self.args, "flightNumber": "TPF204", "requestId": "tercera"})
        self.owner.post(path, {**self.args, "flightNumber": "TPF205", "requestId": "cuarta"})
        known = self.owner.post(path, {**self.args, "flightNumber": "TPF 205", "requestId": "otra"}, 409)
        self.assertEqual(len(known["review"]["bookings"]), 1)
        train = {**self.args, "kind": "train"}
        del train["flightNumber"]
        for number in ("IC 8", "IC 9"):
            self.owner.post(path, {**train, "trainNumber": number, "requestId": number.replace(" ", "")})
        self.owner.post(path, {**train, "trainNumber": "ic8", "requestId": "repetido"}, 409)
        self.owner.post(path, {**train, "requestId": "pendiente"}, 409)

    def test_partial_multileg_match_is_atomic_and_confirmation_is_bound_to_the_itinerary(self):
        path = self.path + "/bookings"
        second = {k: v for k, v in self.args.items() if k not in ("pdf", "requestId", "note")}
        second["from"] = "puerto   azul"
        first = {"kind": "train", "date": self.args["date"], "from": "Norte", "to": "Estación",
                 "depart": "07:00", "travelers": [self.me], "requestId": "varios", "additionalLegs": [second]}
        review = self.owner.post(path, first, 409)["review"]
        self.assertEqual((review["bookings"], review["legPositions"]), ([self.bid], [2]))
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 1)
        confirmed = {**first, "confirmDistinct": review["confirmDistinct"]}
        self.owner.post(path, {**confirmed, "depart": "08:00"}, 409)
        saved = self.owner.post(path, confirmed)
        self.assertEqual(self.owner.post(path, confirmed), saved)
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 3)
        # Different references, different travellers or no private access do not imply a duplicate.
        for i, (person, change) in enumerate(((self.owner, {"locator": "OTRA"}),
                                              (self.owner, {"travelers": [self.me]}), (self.outside, {}))):
            person.post(path, {**first, "requestId": f"otro-{i}", "additionalLegs": [{**second, **change}]})

    def upload(self, body, subject="Confirmed schedule change", person=None):
        msg = EmailMessage()
        msg["From"] = "personal@example.invalid"
        msg["Subject"] = subject
        msg.set_content(body)
        return (person or self.owner).post(self.path + "/mail/import",
                                           {"file": base64.b64encode(msg.as_bytes()).decode()})

    def test_mail_leg_must_match_reference_position_total_and_previous_flight(self):
        leg = {"kind": "flight", "date": "2021-01-02", "from": "A", "to": "B",
               "flightNumber": "BC711", "depart": "07:00", "travelers": [self.me]}
        itinerary = {**leg, "locator": "IDA", "commonLocator": "GRUPO77", "additionalLegs": [
            {**leg, "from": "B", "to": "C", "locator": "VUELTA", "flightNumber": "BC712", "depart": "15:00"}]}
        first, second = self.owner.post(self.path + "/bookings", itinerary)["legIds"]
        for label in ("Leg: 2 of 2", "Tramo: 2 de 2", "Previous flight: BC 712"):
            result = self.upload(f"GRUPO77\n{label}\nNew departure: 15:40")
            self.assertEqual((result["state"], result["booking"]), ("proposal", second))
        for label in ("Leg: 3", "Leg: 2/3", "Tramo: 2\nLeg: 1", "Leg: 2\nPrevious flight: BC711",
                      "Leg: 2 or 1\nPrevious flight: BC712"):
            result = self.upload(f"GRUPO77\n{label}\nNew departure: 16:00")
            self.assertEqual((result["state"], result["booking"]), ("ambiguous", None))
        self.assertEqual(self.upload("VUELTA\nLeg: 1\nNew departure: 16:30")["state"], "conflict")
        self.assertEqual(self.upload("IDA\nLeg: 2\nNew departure: 07:30")["booking"], first)
        self.assertFalse(any(b["revision"] for b in self.owner.get(self.path)["bookings"]))

    def test_private_review_shortcuts_and_discrepancy_closure(self):
        overview = self.path + "?drafts=first"
        mails = [self.upload(f"Secreto del correo {n}", "Asunto personal") for n in range(6)]
        view = self.owner.get(overview)
        self.assertTrue(view["moreMail"])
        self.assertEqual([m["id"] for m in view["pendingMail"]], [m["id"] for m in mails[:0:-1]])
        self.assertEqual(set(view["pendingMail"][0]), {"id", "state", "received"})
        for text in ("Secreto del correo", "Asunto personal", "personal@example.invalid"):
            self.assertNotIn(text, json.dumps(view))
        self.owner.post(self.path + "/mail/" + mails[-1]["id"] + "/discard")
        self.assertFalse(self.owner.get(overview)["moreMail"])
        self.assertNotIn("pendingMail", self.reader.get(overview))
        self.assertEqual(self.contributor.get(overview)["pendingMail"], [])
        message = "SECRETO33\nPrevious flight: BC999\nNew departure: 13:30"
        conflict = self.upload(message)
        self.assertEqual(conflict["state"], "conflict")
        change, = self.owner.get(overview)["changes"]
        self.assertEqual(change["receipt"], conflict["id"])
        self.assertEqual(change["source"], "Correo · sin verificar")
        # A trip from the previous version can still contain the source's address in its history.
        with closing(store.connect(self.http.db_path)) as db:
            db.execute("UPDATE changes SET source='personal@example.invalid · verificado' WHERE trip=? AND id=?",
                       (self.trip, conflict["change_id"]))
            db.commit()
        self.assertNotIn("receipt", self.owner.get(self.path)["changes"][0])
        for person in (self.contributor, self.reader):
            public = person.get(overview)
            self.assertNotIn(conflict["id"], json.dumps(public))
            self.assertNotIn("personal@example.invalid", json.dumps(public))
            self.assertNotIn("receipt", public["changes"][0])
            self.assertEqual(public["changes"][0]["source"], "Correo · verificado")
        with zipfile.ZipFile(io.BytesIO(self.owner.get(self.path + "/export.zip"))) as archive:
            self.assertNotIn(conflict["id"].encode(), archive.read("viaje.json"))
        path = self.path + "/changes/" + conflict["change_id"] + "/decline"
        self.contributor.post(path, {}, 403)
        self.outside.post(path, {}, 404)
        for _ in range(2):
            self.assertEqual(self.owner.post(path)["status"], "closed")
        self.assertEqual(self.upload(message)["state"], "closed")
        self.assertEqual(self.upload(message, person=self.contributor)["state"], "closed")
        view = self.owner.get(overview)
        self.assertEqual(view["bookings"][0]["revision"], 0)
        self.assertEqual(view["notices"], [])
        self.assertEqual(view["changes"][0]["actor"], self.me)

    def test_mcp_matching_does_not_confirm_a_guessed_locator(self):
        token = self.owner.post(self.path + "/credentials", {
            "label": "Ayuda", "scopes": ["contribute", "read"]})["token"]
        for locator in ("SECRETO33", "DIFERENTE"):
            attempt = {**self.args, "requestId": "revisar", "locator": locator}
            review = self.rpc(token, "add_booking", attempt)["structuredContent"]
            self.assertEqual((review["status"], review["bookings"]), ("review", [self.bid]))
            self.assertNotIn("SECRETO33", json.dumps(review))
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 1)
        other = {**attempt, "confirmDistinct": review["confirmDistinct"]}
        created = self.rpc(token, "add_booking", other)["structuredContent"]
        self.assertEqual(created["status"], "created")
        self.assertEqual(self.rpc(token, "add_booking", other)["structuredContent"], created)

    def test_mcp_multileg_review_returns_only_authorized_candidate_ids(self):
        token = self.owner.post(self.path + "/credentials", {
            "label": "Escalas", "scopes": ["read", "contribute"]})["token"]
        first = {"kind": "flight", "from": "Aeropuerto", "to": "Puerto Azul", "date": "2021-01-01",
                 "depart": "08:30", "flightNumber": "BC001", "travelers": [self.me], "requestId": "tramos"}
        second = {k: v for k, v in self.args.items() if k not in ("pdf", "requestId", "note")}
        for reference in ("SECRETO33", "UNRELATED"):
            attempt = {**first, "additionalLegs": [{**second, "locator": reference}]}
            result = self.rpc(token, "add_booking", attempt)["structuredContent"]
            self.assertEqual((result["status"], result["legPositions"], result["bookings"]),
                             ("review", [2], [self.bid]))
            self.assertNotIn(reference, json.dumps(result))
        self.assertEqual(len(self.owner.get(self.path)["bookings"]), 1)
        accepted = self.rpc(token, "add_booking", {**attempt, "confirmDistinct": result["confirmDistinct"]})
        self.assertEqual(len(accepted["structuredContent"]["legIds"]), 2)


if __name__ == "__main__":
    unittest.main()
