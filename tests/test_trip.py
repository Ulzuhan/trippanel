import base64
import csv
import hashlib
import http.client
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from email.message import EmailMessage
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import server
import store
import document_work
import reconciliation
import inbound


class Browser:
    def __init__(self, port):
        self.port = port
        self.cookie = ""
        self.post("/api/session")

    def request(self, method, path, payload=None, status=200, extra_headers=None):
        headers = {"Cookie": self.cookie, **(extra_headers or {})}
        if payload is not None:
            headers["Content-Type"] = "application/json"
        with closing(
            http.client.HTTPConnection("127.0.0.1", self.port, timeout=8)
        ) as conn:
            conn.request(
                method,
                path,
                json.dumps(payload) if payload is not None else None,
                headers,
            )
            response = conn.getresponse()
            if response.getheader("Set-Cookie"):
                self.cookie = response.getheader("Set-Cookie").split(";")[0]
            body = response.read()
            assert response.status == status, (status, response.status, body[:300])
            return (
                json.loads(body)
                if body and response.getheader("Content-Type") == "application/json"
                else body
            )

    def post(self, path, data=None, status=200):
        return self.request("POST", path, data or {}, status)

    def get(self, path, status=200):
        return self.request("GET", path, status=status)


class TripPanel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.db_path = Path(cls.temp.name) / "trip.sqlite3"
        with closing(store.connect(cls.db_path)) as db:
            store.initialize(db)
        cls.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.http.db_path = cls.db_path
        cls.addClassCleanup(cls.http.server_close)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.http.shutdown)

    def browser(self):
        return Browser(self.http.server_port)

    def setUp(self):
        self.alex = self.browser()
        self.trip_id = self.alex.post("/api/demo")["id"]
        self.path = "/api/trips/" + self.trip_id

    def invite(self, member):
        token = self.alex.post(self.path + "/invite", {"member": member})["token"]
        person = self.browser()
        self.assertEqual(person.post("/api/join", {"token": token})["id"], self.trip_id)
        self.browser().post("/api/join", {"token": token}, 404)
        return person

    def test_day_route_resolves_authorized_current_points_before_contacting_router(self):
        from unittest.mock import Mock
        router = Mock()
        router.duration_table.return_value = {"seconds": [[0, 12, 35], [8, 0, 2], [3, None, 0]], "dataset": "Cebú"}
        endpoint = self.path + "/day-route/driving"
        day = "2027-02-06"
        source = {"key": "ferry-a/to", "lat": 10.29, "lon": 123.91, "revision": 0}
        target = {"key": "flight-a/from", "lat": 10.31, "lon": 123.98, "revision": 0}
        visit = {"key": "idea/visita-personal-alex", "lat": 0, "lon": 0}
        idea = {"name": "Visita privada", "day": day, "note": "", "shared": False, "lat": 0, "lon": 0, "version": 0}
        self.alex.post(self.path + "/ideas/visita-personal-alex", idea)
        stops = [source, visit, target]
        data = {"day": day, "stops": stops}
        self.alex.post(endpoint, data, 503)
        rai, noa, luz = self.invite("rai"), self.invite("noa"), self.invite("luz")
        with patch.object(self.http, "router", router, create=True):
            noa.post(endpoint, data, 403)
            rai.post(endpoint, data, 404)
            luz.post(endpoint, {"day": day, "stops": [source, target]}, 404)
            for wrong, status in (([source], 400), ([source] * 11, 400), ([source, visit, visit, target], 400),
                                  ([source, target, visit], 400), ([source, {**visit, "lon": 180}, target], 409),
                                  ([{**source, "revision": 7}, target], 409),
                                  ([source, {**visit, "key": "idea/nonexistent"}, target], 404)):
                self.alex.post(endpoint, {**data, "stops": wrong}, status)
            self.alex.post(endpoint, {**data, "day": "2027-02-07"}, 409)
            router.duration_table.assert_not_called()
            self.assertEqual(self.alex.post(endpoint, data), router.duration_table.return_value)
            self.assertEqual(router.duration_table.call_args.args[0], [{"lat": s["lat"], "lon": s["lon"]} for s in stops])
            self.alex.post(self.path + "/ideas/visita-personal-alex", {**idea, "shared": True, "version": 1})
            rai.post(endpoint, {**data, "stops": [source, visit, source]})
            self.alex.post(self.path + "/ideas/visita-personal-alex", {**idea, "shared": True, "version": 2, "lat": 1})
            rai.post(endpoint, data, 409)
            self.assertEqual(router.duration_table.call_count, 2)

    def test_street_map_provider_configuration(self):
        template = "https://tiles.example.test/{z}/{x}/{y}.png"
        self.assertIsNone(self.alex.get(self.path)["streetMap"])
        with patch.dict(os.environ, {"TRIPPANEL_STREET_TILES": ""}):
            self.assertIsNone(server.street_map_config())
        with patch.dict(os.environ, {"TRIPPANEL_STREET_TILES": template}):
            self.assertEqual(server.street_map_config(), {
                "tiles": template, "origin": "https://tiles.example.test", "host": "tiles.example.test",
            })
        for invalid in (
            template.replace("https:", "http:"), template.replace("tiles.", "user@tiles."),
            template + "?key=private", template + "#fragment", template + "{q}", template + "{{",
            template.replace("{x}", "{z}"), template.replace("{y}", ""),
            template.replace(".test/", ".test:65536/"),
        ):
            with self.subTest(invalid=invalid), patch.dict(os.environ, {"TRIPPANEL_STREET_TILES": invalid}):
                with self.assertRaises(ValueError):
                    server.street_map_config()

    def test_replay_concurrent_approval_and_retry(self):
        sam = self.invite("sam")
        for msg in ["m01", "m02", "m03"]:
            self.alex.post(self.path + "/replay/" + msg)
        pending = self.alex.get(self.path)
        self.assertEqual(
            [c["kind"] for c in pending["changes"]], ["proposal", "offer", "duplicate"]
        )
        self.assertEqual(pending["bookings"][0]["depart"], "15:40")
        self.assertEqual(sam.get(self.path)["changes"][0]["base"], 0)
        barrier = threading.Barrier(2)

        def approve(person):
            barrier.wait(timeout=2)
            return person.post(self.path + "/changes/m03/approve")

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(list(pool.map(approve, [self.alex, sam])), [{}, {}])
        self.alex.post(self.path + "/replay/m03")
        self.alex.post(self.path + "/changes/m03/approve")
        self.alex.post(self.path + "/replay/m04")
        view = sam.get(self.path)
        flights = {b["id"]: b for b in view["bookings"] if b["kind"] == "flight"}
        self.assertEqual(len(view["bookings"]), 5)
        self.assertEqual(
            (
                flights["flight-a"]["depart"],
                flights["flight-a"]["bagDropCloses"],
                flights["flight-a"]["revision"],
            ),
            ("13:00", "12:15", 1),
        )
        self.assertEqual(
            (flights["flight-b"]["depart"], flights["flight-b"]["revision"]),
            ("15:40", 0),
        )
        self.assertEqual(view["changes"][0]["kind"], "conflict")
        self.assertEqual(
            [c["id"] for c in view["changes"] if c["status"] == "applied"], ["m03"]
        )
        self.assertEqual(view["notices"], ["m03"])
        with closing(store.connect(self.db_path)) as db:
            targets = db.execute(
                "SELECT member FROM notices WHERE trip=? ORDER BY member",
                (self.trip_id,),
            ).fetchall()
            self.assertEqual([r[0] for r in targets], ["alex", "rai", "sam"])

    def test_shared_page_calendar_and_documents(self):
        noa = self.invite("noa")
        preview = self.path + "/share/preview"
        guest = self.browser()
        guest.get(preview, 404)
        noa.get(preview, 403)
        draft = self.alex.get(preview)
        self.assertIsNone(self.alex.get(self.path)["share"])
        token = self.alex.post(self.path + "/share")["share"]
        shared = "/s/" + token
        self.assertEqual(draft.split(b"<ul>", 1)[1], guest.get(shared).split(b"<ul>", 1)[1])
        before = guest.get(shared + "/calendar.ics")
        for msg in ["m01", "m02", "m03"]:
            self.alex.post(self.path + "/replay/" + msg)
        self.alex.post(self.path + "/changes/m03/approve")
        after = guest.get(shared + "/calendar.ics")
        uid = lambda body: [
            line for line in body.splitlines() if line.startswith(b"UID:")
        ]
        self.assertEqual(uid(before), uid(after))
        self.assertIn(b"DTSTART:20270206T050000Z", after)
        self.assertIn(b"DTSTART:20270206T074000Z", after)
        pdf = (store.FIXTURES / "billete-vuelo.pdf").read_bytes()
        self.assertEqual(self.alex.get(self.path + "/documents/flight-a"), pdf)
        noa.get(self.path + "/documents/flight-a", 404)
        noa.get(self.path + "/offline?doc=flight-a", 404)
        for unavailable in ("flight-b", "missing"):
            error = self.alex.get(self.path + "/offline?doc=flight-a&doc=" + unavailable, 404)
            self.assertEqual(set(error), {"error"})
        guest.get(self.path + "/documents/flight-a", 404)
        for body in [draft, self.alex.get(preview), after, guest.get(shared), json.dumps(noa.get(self.path)).encode()]:
            for secret in [
                b"FICT-A7",
                b"FICT-B9",
                b"NOTA-LILA-42",
                b"DOC-VUELO-73",
                b"billete-vuelo.pdf",
            ]:
                self.assertNotIn(secret, body)
        self.assertIn(
            base64.b64encode(pdf), self.alex.get(self.path + "/offline?doc=flight-a")
        )
        self.assertNotIn(base64.b64encode(pdf), self.alex.get(self.path + "/offline"))
        noa.post(self.path + "/share", status=403)
        self.alex.post(self.path + "/share", {"revoke": True})
        self.alex.get(preview)
        self.assertIsNone(self.alex.get(self.path)["share"])
        guest.get(shared, 404)
        guest.get(shared + "/calendar.ics", 404)

    def test_initialize_removes_old_locator_from_public_field_before_rollback(self):
        with closing(store.connect(self.db_path)) as db:
            def saved():
                row = db.execute("SELECT data,revision,updated FROM bookings WHERE trip=? AND id='flight-a'",
                                 (self.trip_id,)).fetchone()
                return json.loads(row["data"]), row["revision"], row["updated"]

            booking, revision, updated = saved()
            booking["private"]["groupLocator"] = "AB1234"
            for number in ("ab-1234", "FICT A7"):
                old = {**booking, "flightNumber": number}
                db.execute("UPDATE bookings SET data=? WHERE trip=? AND id='flight-a'",
                           (json.dumps(old), self.trip_id))
                store.initialize(db)
                self.assertEqual(saved(), ({**booking, "flightNumber": ""}, revision, updated))
            store.initialize(db)
            self.assertEqual(saved(), ({**booking, "flightNumber": ""}, revision, updated))
            other = db.execute("SELECT json_extract(data,'$.flightNumber') FROM bookings WHERE trip=? AND id='flight-b'",
                               (self.trip_id,)).fetchone()[0]
            self.assertEqual(other, "TPF204")

    def test_private_locator_until_flight_number_is_confirmed(self):
        base = {"kind": "flight", "date": "2027-02-07", "depart": "12:10",
                "from": "Cebú", "to": "Busuanga", "travelers": ["alex"]}
        self.alex.post(self.path + "/bookings", base, 400)
        pair = self.alex.post(self.path + "/bookings", {**base, "commonLocator": "PR1234",
                              "additionalLegs": [{**base, "date": "2027-02-08", "flightNumber": "PR-1234"}]})
        legs = {b["id"]: b for b in self.alex.get(self.path)["bookings"]}
        self.assertEqual([legs[key]["flightNumber"] for key in pair["legIds"]], ["", ""])
        bid = self.alex.post(self.path + "/bookings", {**base, "locator": "AB1234"})["id"]

        def flight(client):
            return next(b for b in client.get(self.path)["bookings"] if b["id"] == bid)

        self.assertEqual(flight(self.alex)["private"]["locator"], "AB1234")
        self.assertFalse(flight(self.alex)["flightNumber"])

        # A pre-upgrade booking may have copied the same reference into the public field.
        with closing(store.connect(self.db_path)) as db:
            db.execute("UPDATE bookings SET data=json_set(data,'$.flightNumber','AB-1234') WHERE trip=? AND id=?",
                       (self.trip_id, bid))
        reader = self.invite("noa")
        self.assertFalse(flight(reader)["flightNumber"])
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        for path in (share, share + "/calendar.ics"):
            response = self.browser().get(path)
            self.assertNotIn(b"AB-1234", response)
            self.assertNotIn(b"AB1234", response)
        copied = self.alex.post(self.path + "/duplicate/copia-vuelo-con-localizador",
                                {"title": "Otro viaje", "date": "2028-02-07", "sections": ["itinerary"]})
        self.assertNotIn("AB-1234", json.dumps(self.alex.get("/api/trips/" + copied["id"])["planned"]))
        change = {"booking": bid, "time": "12:10", "reason": "Número confirmado por la compañía"}
        self.alex.post(self.path + "/proposals", {**change, "flightNumber": "ab 1234"}, 400)
        self.alex.post(self.path + "/proposals", {**change, "flightNumber": "Pendiente"}, 400)
        self.alex.post(self.path + "/proposals", {**change, "flightNumber": "PR2680"})
        proposed, = self.alex.get(self.path)["changes"]
        self.assertEqual(proposed["previous"]["flightNumber"], "")
        self.assertFalse(flight(reader)["flightNumber"])
        self.alex.post(self.path + "/changes/" + proposed["id"] + "/approve")
        self.assertEqual(flight(self.alex)["trackingNumber"], "PR2680")
        self.assertEqual(flight(reader)["flightNumber"], "PR2680")
        self.assertIn(b"PR2680", self.browser().get(share + "/calendar.ics"))

    def test_custom_trip_booking_attachment_and_stale_proposal(self):
        own = self.alex.post(
            "/api/trips",
            {
                "title": "Escapada",
                "date": "2027-05-13",
                "timezone": "Europe/Madrid",
                "name": "Ana",
            },
        )["id"]
        path = "/api/trips/" + own
        view = self.alex.get(path)
        self.assertEqual(view["bookings"], [])
        pdf = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
        booking = self.alex.post(
            path + "/bookings",
            {
                "kind": "stay",
                "date": "2027-05-13",
                "location": "Hotel",
                "checkIn": "14:00",
                "travelers": [view["me"]],
                "pdf": base64.b64encode(pdf).decode(),
            },
        )["id"]
        self.assertEqual(self.alex.get(path + "/documents/" + booking), pdf)
        for hour in ["15:00", "16:00"]:
            self.alex.post(
                path + "/proposals",
                {"booking": booking, "time": hour, "reason": "Recepción"},
            )
        newer, older = self.alex.get(path)["changes"]
        self.alex.post(path + "/changes/" + newer["id"] + "/approve")
        self.alex.post(path + "/changes/" + older["id"] + "/approve", status=409)
        self.assertEqual(self.alex.get(path)["bookings"][0]["checkIn"], "16:00")
        self.alex.post(path + "/replay/m01", status=400)
        self.browser().get(path, 404)

    def test_reader_cannot_mutate_or_recover_private_sources(self):
        noa = self.invite("noa")
        for msg in ["m01", "m02", "m03"]:
            self.alex.post(self.path + "/replay/" + msg)
        noa.post(self.path + "/changes/m03/approve", status=403)
        noa.post(self.path + "/bookings", status=403)
        noa.post(self.path + "/invite", status=403)
        self.assertEqual(noa.get(self.path)["changes"], [])
        luz = self.invite("luz")
        self.assertEqual(
            next(b for b in luz.get(self.path)["bookings"] if b["id"] == "flight-b")[
                "private"
            ]["locator"],
            "FICT-B9",
        )
        luz.get(self.path + "/documents/flight-a", 404)
        self.assertEqual(self.alex.get("/healthz"), {"status": "ok"})

    def test_duplicate_locator_requires_identification(self):
        self.alex.post(
            self.path + "/bookings",
            {
                "kind": "stay",
                "date": "2027-02-06",
                "location": "Coron",
                "checkIn": "16:00",
                "travelers": ["alex"],
                "locator": "FICT-A7",
            },
        )
        for msg in ["m01", "m02", "m03"]:
            self.alex.post(self.path + "/replay/" + msg)
        item = self.alex.get(self.path)["changes"][0]
        self.assertIsNone(item["booking"])
        self.assertEqual(item["kind"], "conflict")
        self.alex.post(self.path + "/changes/m03/approve", status=404)

    def test_overnight_arrival_and_flight_deadline(self):
        ferry = {
            "kind": "ferry",
            "from": "Bohol",
            "to": "Cebú",
            "date": "2027-02-05",
            "depart": "22:00",
            "arrive": "07:00",
            "travelers": ["alex"],
        }
        self.alex.post(self.path + "/bookings", ferry, status=400)
        ferry["arriveDate"] = "2027-02-06"
        self.alex.post(self.path + "/bookings", ferry)
        self.assertIn(b"2027-02-06", self.alex.get(self.path + "/offline"))
        proposed = {"booking": "flight-a", "time": "12:00", "reason": "Nuevo horario"}
        self.alex.post(self.path + "/proposals", proposed, status=400)
        proposed["bagDropCloses"] = "11:15"
        self.alex.post(self.path + "/proposals", proposed)
        change = self.alex.get(self.path)["changes"][0]
        self.assertEqual(change["patch"], {"depart": "12:00", "bagDropCloses": "11:15"})

    def test_ticket_times_preview_crosses_midnight_and_rejects_nonexistent_hours(self):
        data = {"date": "2027-02-06", "depart": "19:30", "departureTimezone": "Europe/Madrid",
                "bagDropCloses": "18:30", "arriveDate": "2027-02-07", "arrive": "20:00",
                "arrivalTimezone": "Asia/Manila"}
        path = self.path + "/ticket-times"
        before = len(self.alex.get(self.path)["bookings"])
        self.assertEqual(self.alex.post(path, data),
                         {"date": "2027-02-07", "depart": "02:30", "arrive": "20:00", "arriveDate": "",
                          "bagDropCloses": "01:30", "departureTimezone": "Europe/Madrid"})
        error = self.alex.post(path, {**data, "date": "2027-03-28", "depart": "02:30"}, 400)
        self.assertIn("se repite o no existe", error["error"])
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), before)

    def test_bilingual_confirmations_and_clock_changes(self):
        cases = json.loads((store.FIXTURES / "confirmaciones-es-en.json").read_text())
        for case in cases:
            with self.subTest(case=case["case"]):
                draft = self.alex.post(self.path + "/pastes", {"text": case["text"]})
                self.assertEqual(draft["fields"], case["fields"])
                self.assertEqual(draft["text"], case["text"])
        flight = {"kind": "flight", "date": "2027-02-06", "depart": "16:20", "arrive": "22:00"}
        body = "Previous departure: 4:20 PM\nNew departure: 07:30 PM\nBag drop closes: 6:45 PM"
        self.assertEqual(reconciliation.classify(flight, "Confirmed reschedule", body),
                         ("proposal", {"depart": "19:30", "bagDropCloses": "18:45"}))
        self.assertEqual(reconciliation.classify(flight, "Confirmed reschedule", body + "\nNew departure: 07:30 AM"),
                         ("conflict", {}))
        self.assertEqual(reconciliation.classify(flight, "Confirmed reschedule", body.replace("07:30 PM", "19:30 PM")),
                         ("conflict", {}))
        self.assertEqual(reconciliation.classify(flight, "Same ticket", "Departure: 4:20 AM", True), ("conflict", {}))
        self.assertEqual(reconciliation.classify(flight, "Same ticket", "Departure: 4:20 PM", True), ("duplicate", {}))

    @patch.dict(os.environ, {"TRIPPANEL_MAIL_DOMAIN": "entradas.example"})
    def test_bilingual_reschedule_moves_only_the_selected_flight_after_approval(self):
        cases = json.loads((store.FIXTURES / "reprogramaciones-es-en.json").read_text())
        target = {"date": "2027-02-07", "depart": "23:30", "arriveDate": "2027-02-08", "arrive": "01:10",
                  "bagDropCloses": "22:45", "flightNumber": "Q7202"}
        for language, case in cases.items():
            with self.subTest(language=language):
                path = "/api/trips/" + self.alex.post("/api/demo")["id"]
                share = "/s/" + self.alex.post(path + "/share")["share"] + "/calendar.ics"
                before = self.alex.get(path)
                cal_before = self.alex.get(share)
                self.alex.post(path + "/mail-rule/flight-a", {"sender": "reservas@aerolinea.example"})
                alias = self.alex.post(path + "/mail/address", {"enabled": True})["address"]
                for key, state in (("offer", "offer"), ("uncertain", "conflict")):
                    m = self.email(case["subject"], case["body"] + "\n" + case[key])
                    r = self.upload_mail(m, path=path)
                    self.assertEqual(r["state"], state)
                    self.alex.post(path + "/changes/" + r["change_id"] + "/approve", status=404)
                raw = self.email(case["subject"], case["body"]).as_bytes()
                with closing(store.connect(self.db_path)) as db:
                    db.execute("BEGIN IMMEDIATE")
                    receipt = inbound.deliver(db, alias, raw, "reservas@aerolinea.example")
                    db.commit()
                self.assertEqual((receipt["state"], receipt["verified"], receipt["booking"]), ("proposal", 1, "flight-a"))
                self.assertEqual(self.alex.get(share), cal_before)
                pending = self.alex.get(path)
                self.assertEqual(pending["bookings"], before["bookings"])
                self.assertFalse(pending["notices"])
                self.assertEqual(pending["changes"][0]["patch"], target)
                approval = path + "/changes/" + receipt["change_id"] + "/approve"
                self.alex.post(approval)
                self.alex.post(approval)
                after = self.alex.get(path)
                flights = {b["id"]: b for b in after["bookings"] if b["kind"] == "flight"}
                self.assertEqual({k: flights["flight-a"][k] for k in target}, target)
                self.assertEqual(flights["flight-a"]["revision"], 1)
                self.assertEqual(flights["flight-b"], next(b for b in before["bookings"] if b["id"] == "flight-b"))
                self.assertEqual(after["notices"], [receipt["change_id"]])
                event = next(e for e in self.alex.get(share).split(b"BEGIN:VEVENT")
                             if b".flight-a@trippanel" in e)
                for expected in (b"SEQUENCE:1", b"DTSTART:20270207T153000Z", b"DTEND:20270207T171000Z"):
                    self.assertIn(expected, event)
                self.assertNotIn(b"FICT-A7", event)
                self.assertEqual(self.upload_mail(self.email(case["subject"], case["body"]), path=path)["state"], "applied")

    def test_mail_rejects_partial_days_offsets_and_impossible_local_hours(self):
        booking = {"kind": "flight", "depart": "15:40", "arrive": "18:00", "date": "2027-02-06",
                   "bagDropCloses": "14:55"}
        for text in (
            "New departure date: 02/07/2027\nNew departure: 17:00",
            "Nueva fecha de salida: 7 de febrero de 2027\nNueva salida: 17:00",
            "New departure: 17:00\nNew flight: pending",
            "New departure: 17:00 UTC+8", "New departure: 5:00 PM tomorrow",
            "New departure: 17:00\nNew arrival: 16:50", "New departure: 16:00 or 17:00",
            "Your reservation was canceled.\nNew departure: 17:00",
            "No ha sido reprogramado.\nNueva salida: 17:00",
            "New departure date: February 30, 2027\nNew departure: 17:00",
            "Previous arrival date: February 8, 2027\nNew departure: 17:00",
            "New departure: 17:00\nNew flight: bad-code",
            "New departure: 17:00\nDate of your new trip: February 14, 2027",
        ):
            with self.subTest(text=text):
                self.assertEqual(reconciliation.classify(booking, "Confirmed reschedule", text), ("conflict", {}))
        self.assertEqual(reconciliation.classify(booking, "Confirmed reschedule", "New arrival: 7:05 PM"),
                         ("proposal", {"arrive": "19:05"}))
        for body in (
            "New departure: February 7, 2027 at 11:30 PM\nNew arrival: 1:10 AM on February 8, 2027\nBag drop closes: 22:45",
            "Nueva salida: 23:30 el 7 de febrero de 2027\nNueva llegada: 8 de febrero de 2027 a las 01:10\nCierre de equipaje: 22:45",
        ):
            self.assertEqual(reconciliation.classify(booking, "Confirmed reschedule", body),
                             ("proposal", {"date": "2027-02-07", "depart": "23:30", "arriveDate": "2027-02-08",
                                           "arrive": "01:10", "bagDropCloses": "22:45"}))
        # A re-sent identical PDF cannot override a contradictory original date.
        self.assertEqual(reconciliation.classify(booking, "Same document", "Date: 2027-02-07", True), ("conflict", {}))
        path = "/api/trips/" + self.alex.post("/api/trips", {"name": "Alex", "title": "Conexión",
                   "date": "2027-03-12", "timezone": "America/New_York"})["id"]
        owner = self.alex.get(path)["me"]
        self.alex.post(path + "/bookings", {"kind": "flight", "date": "2027-03-12", "depart": "15:40",
                       "from": "Nueva York", "to": "Boston", "flightNumber": "QT123", "travelers": [owner], "locator": "LOCAL-TZ"})
        for day, hour in (("2027-03-14", "02:30"), ("2027-11-07", "01:30")):
            msg = self.email("Confirmed reschedule", f"LOCAL-TZ\nNew departure date: {day}\nNew departure: {hour}")
            self.assertEqual(self.upload_mail(msg, path=path)["state"], "conflict")

    def test_terminals_piers_and_ticket_baggage(self):
        noa = self.invite("noa")
        raw = ("Flight QP182\nFrom: Manila\nTo: Cebú\n2027-02-06\nDeparture: 08:15\n"
               "Departure terminal: Norte 2\nTerminal de llegada: Sur 1\nBaggage allowance: BOLSA-PRIVADA")
        draft = self.alex.post(self.path + "/pastes", {"text": raw})
        fields = draft["fields"]
        self.assertEqual((fields["departureTerminal"], fields["arrivalTerminal"], fields["baggageAllowance"]),
                         ("Norte 2", "Sur 1", "BOLSA-PRIVADA"))
        flight = self.alex.post(self.path + "/pastes/" + draft["id"] + "/confirm",
                                {**fields, "travelers": ["alex"]})["id"]
        csv_text = ("tipo,fecha,origen,destino,salida,muelle de salida,arrival pier,equipaje incluido\n"
                    "ferry,2027-02-07,Cebú,Bohol,09:00,Norte 3,Sur 4,BULTO-PRIVADO")
        entry, = self.alex.post(self.path + "/migrations", {"format": "csv", "text": csv_text})["entries"]
        path = self.path + "/pastes/" + entry["id"]
        fields = self.alex.get(path)["fields"]
        ferry = self.alex.post(path + "/confirm", {**fields, "travelers": ["alex"]})["id"]
        ambiguous = self.alex.post(self.path + "/pastes", {"text": raw + "\nDeparture terminal: Este"})
        self.assertNotIn("departureTerminal", ambiguous["fields"])
        private_only = self.alex.post(self.path + "/pastes", {"text":
            "Ferry ticket\nBaggage allowance: Flight QP182, departure 12:59 on 2027-03-01"})
        self.assertEqual(set(private_only["fields"]), {"kind", "baggageAllowance"})
        self.assertEqual(private_only["fields"]["kind"], "ferry")
        own = {b["id"]: b for b in self.alex.get(self.path)["bookings"]}
        self.assertEqual(own[flight]["private"]["baggageAllowance"], "BOLSA-PRIVADA")
        self.assertEqual(own[ferry]["private"]["baggageAllowance"], "BULTO-PRIVADO")
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        calendar = noa.get(share + "/calendar.ics").decode().replace("\r\n ", "")
        for delivered in (json.dumps(noa.get(self.path)), noa.get(share).decode(), calendar,
                          self.alex.get(self.path + "/offline").decode()):
            for location in ("Norte 2", "Sur 1", "Norte 3", "Sur 4"):
                self.assertIn(location, delivered)
            for allowance in ("BOLSA-PRIVADA", "BULTO-PRIVADO"):
                self.assertNotIn(allowance, delivered)
        for person, query, private in ((self.alex, "?scope=mine&private=1", True), (self.alex, "", False),
                                      (noa, "?private=1", False)):
            pdf = person.get(self.path + "/itinerary.pdf" + query)
            printed = subprocess.run(["pdftotext", "-", "-"], input=pdf, capture_output=True, check=True).stdout.decode()
            self.assertIn("Norte 2", printed)
            self.assertIn("Sur 4", printed)
            self.assertEqual("BOLSA-PRIVADA" in printed, private)
            self.assertEqual("BULTO-PRIVADO" in printed, private)
        fresh = "/api/trips/" + self.alex.post("/api/demo")["id"]
        events = self.alex.post(fresh + "/migrations", {"format": "ics", "text": calendar})["entries"]
        imported = [self.alex.get(fresh + "/pastes/" + e["id"])["fields"] for e in events if e.get("id")]
        trip_flight, = [b for b in imported if b.get("departureTerminal") == "Norte 2"]
        trip_ferry, = [b for b in imported if b.get("arrivalPier") == "Sur 4"]
        self.assertEqual((trip_flight["kind"], trip_flight["flightNumber"], trip_flight["from"]), ("flight", "QP182", "Manila"))
        self.assertEqual((trip_ferry["kind"], trip_ferry["to"], trip_ferry["depart"]), ("ferry", "Bohol", "09:00"))

    def test_overnight_train_station_connections_and_private_seat(self):
        noa = self.invite("noa")
        raw = ("Billete de tren\nOperador de prueba\nTren: REX 82\nAndén: 6B\nAsiento: PRIV-12C\n"
               "2027-02-05\nOrigen: Estación Norte\nDestino: Estación Puerto\nSalida: 22:35\nLlegada: 08:50")
        draft = self.alex.post(self.path + "/pastes", {"text": raw})
        self.assertEqual(draft["fields"]["kind"], "train")
        data = {**draft["fields"], "travelers": ["alex"], "arriveDate": "2027-02-06"}
        noa.post(self.path + "/bookings", data, 403)
        self.alex.post(self.path + "/bookings", {**data, "depart": ""}, 400)
        self.alex.post(self.path + "/bookings", {**data, "arriveDate": ""}, 400)
        bid = self.alex.post(self.path + "/pastes/" + draft["id"] + "/confirm", data)["id"]
        self.alex.post(self.path + "/bookings/" + bid + "/place", {"slot": "from", "version": 0, "lat": 10, "lon": 123})
        view = self.alex.get(self.path)
        train = next(b for b in view["bookings"] if b["id"] == bid)
        self.assertEqual((train["kind"], train["trainNumber"], train["platform"], train["private"]["seat"]),
                         ("train", "REX 82", "6B", "PRIV-12C"))
        self.assertEqual(view["places"][bid]["from"]["lat"], 10)
        connection = next(c for c in view["connections"] if c["arriving"] == bid)
        self.assertEqual((connection["gross"], connection["departing"]), (60, "ferry-a"))
        self.assertNotIn("PRIV-12C", json.dumps(noa.get(self.path)))
        self.assertNotIn(bid, noa.get(self.path)["places"])
        token = self.alex.post(self.path + "/share")["share"]
        share = "/s/" + token
        calendar = noa.get(share + "/calendar.ics").decode().replace("\r\n ", "")
        for value in ("DTSTART:20270205T143500Z", "DTEND:20270206T005000Z", "Andén: 6B",
                      "SUMMARY:Tren REX 82 Estación Norte → Estación Puerto"):
            self.assertIn(value, calendar)
        for document in (calendar, noa.get(share).decode(), self.alex.get(self.path + "/offline?map=1").decode()):
            self.assertIn("REX 82", document)
            self.assertNotIn("PRIV-12C", document)
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/export.zip"))) as archive:
            self.assertIn("PRIV-12C", archive.read("viaje.json").decode())
        for person, query, includes_seat in ((self.alex, "?scope=mine&private=1", True), (noa, "", False)):
            pdf = person.get(self.path + "/itinerary.pdf" + query)
            content = subprocess.run(["pdftotext", "-", "-"], input=pdf, capture_output=True, check=True).stdout.decode()
            self.assertIn("REX 82", content)
            self.assertEqual("PRIV-12C" in content, includes_seat)
        for fmt, text in (
            ("csv", "tipo,fecha,número de tren,andén,asiento\ntren,2027-02-05,REX 82,6B,PRIV-12C"),
            ("ics", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:external-rail\r\n"
                    "DTSTART:20270205T143500Z\r\nSUMMARY:Train REX 82\r\n"
                    "DESCRIPTION:Platform: 6B\\nSeat: PRIV-12C\r\nEND:VEVENT\r\nEND:VCALENDAR"),
        ):
            entry, = self.alex.post(self.path + "/migrations", {"format": fmt, "text": text})["entries"]
            fields = self.alex.get(self.path + "/pastes/" + entry["id"])["fields"]
            self.assertEqual([fields[k] for k in ("kind", "trainNumber", "platform", "seat")],
                             ["train", "REX 82", "6B", "PRIV-12C"])

    def test_restaurant_and_activity_permissions_calendar_and_copy(self):
        noa = self.invite("noa")
        secret = "PUERTA-347"
        dinner = {"kind": "restaurant", "location": "Casa Lila", "date": "2027-02-08", "depart": "19:00",
                  "travelers": ["alex"], "locator": "MESA-488", "address": secret, "partySize": 4}
        path = self.path + "/bookings"
        for invalid in ({"depart": ""}, {"location": ""}, {"partySize": 0}, {"partySize": 2.5},
                        {"partySize": True}, {"arrive": "19:00"}, {"arriveDate": "2027-02-09"}):
            self.alex.post(path, {**dinner, **invalid}, 400)
        noa.post(path, dinner, 403)
        table = self.alex.post(path, dinner)["id"]
        raw = ("Actividad: Paseo nocturno\nFecha: 2027-02-08\nInicio: 23:15\nFin: 01:00\n"
               "Fecha de fin: 2027-02-09\nPunto de encuentro: HOTEL-PRIVADO\nPlazas: 3")
        draft = self.alex.post(self.path + "/pastes", {"text": raw})
        fields = draft["fields"]
        self.assertEqual([fields[k] for k in ("kind", "location", "depart", "arrive", "arriveDate", "address", "partySize")],
                         ["activity", "Paseo nocturno", "23:15", "01:00", "2027-02-09", "HOTEL-PRIVADO", 3])
        bid = self.alex.post(self.path + "/pastes/" + draft["id"] + "/confirm", {**fields, "travelers": ["alex"]})["id"]
        self.alex.post(path + "/" + bid + "/place", {"slot": "location", "version": 0, "lat": 10, "lon": 124})
        self.alex.post(path + "/" + bid + "/place", {"slot": "from", "version": 0, "lat": 10, "lon": 124}, 400)
        proposal = {"booking": bid, "time": "23:15", "arrive": "01:30", "reason": "Regreso confirmado"}
        self.alex.post(self.path + "/proposals", proposal)
        change, = (c["id"] for c in self.alex.get(self.path)["changes"] if c["booking"] == bid)
        self.alex.post(self.path + "/changes/" + change + "/approve")
        view = self.alex.get(self.path)
        restaurant = next(b for b in view["bookings"] if b["id"] == table)
        self.assertEqual((restaurant["location"], restaurant["private"]["partySize"]), ("Casa Lila", 4))
        self.assertEqual(view["places"][bid]["location"]["lon"], 124)
        activity = next(b for b in view["bookings"] if b["id"] == bid)
        self.assertEqual((activity["kind"], activity["arrive"], activity["revision"]), ("activity", "01:30", 1))
        self.assertEqual(list(server.planning.lodging_gaps([activity])),
                         [{"kind": "lodging", "start": "2027-02-08", "end": "2027-02-09"}])
        token = self.alex.post(self.path + "/share")["share"]
        calendar = noa.get("/s/" + token + "/calendar.ics").decode().replace("\r\n ", "")
        event, = (e for e in calendar.split("BEGIN:VEVENT") if f"UID:{self.trip_id}.{bid}@trippanel" in e)
        for value in ("DTSTART:20270208T151500Z", "DTEND:20270208T173000Z", "SEQUENCE:1", "CATEGORIES:ACTIVITY",
                      "SUMMARY:Actividad: Paseo nocturno", "LOCATION:Paseo nocturno"):
            self.assertIn(value, event)
        self.assertIn("CATEGORIES:RESTAURANT", calendar)
        self.assertNotIn(bid, noa.get(self.path)["places"])
        for document in (calendar, noa.get("/s/" + token).decode(), json.dumps(noa.get(self.path)),
                         self.alex.get(self.path + "/offline?map=1").decode()):
            self.assertIn("Casa Lila", document)
            for private in (secret, "MESA-488", "HOTEL-PRIVADO"):
                self.assertNotIn(private, document)
        for person, private in ((self.alex, True), (noa, False)):
            pdf = person.get(self.path + "/itinerary.pdf?scope=group&private=1")
            content = subprocess.run(["pdftotext", "-", "-"], input=pdf, capture_output=True, check=True).stdout.decode()
            self.assertEqual(secret in content, private)
            with zipfile.ZipFile(io.BytesIO(person.get(self.path + "/export.zip"))) as archive:
                self.assertEqual(secret in archive.read("viaje.json").decode(), private)
        copy = self.alex.post(self.path + "/duplicate/solicitud-visitas",
                              {"title": "Otro viaje", "date": "2027-02-16", "sections": ["itinerary"]})
        planned = self.alex.get("/api/trips/" + copy["id"])["planned"]
        visit, = (b for b in planned if b["kind"] == "activity")
        self.assertEqual((visit["location"], visit["date"], visit["arriveDate"]), ("Paseo nocturno", "2027-02-18", "2027-02-19"))
        self.assertNotIn("private", visit)
        self.assertNotIn(secret, json.dumps(planned))

    def test_visit_imports_and_clock_changes(self):
        csv = "tipo,fecha,lugar,inicio,fin,comensales,dirección\nrestaurante,2027-02-07,Casa Lila,20:00,21:30,4,CALLE-PRIVADA"
        ics = ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:external-visit\r\n"
               "CATEGORIES:ACTIVITY\r\nSUMMARY:Observatorio\r\nDTSTART:20270208T151500Z\r\nDTEND:20270208T173000Z\r\n"
               "LOCATION:PUNTO-PRIVADO\r\nEND:VEVENT\r\nEND:VCALENDAR")
        for fmt, text, expected in (("csv", csv, ("restaurant", "Casa Lila", "20:00", "21:30", "CALLE-PRIVADA")),
                                    ("ics", ics, ("activity", "Observatorio", "23:15", "01:30", "PUNTO-PRIVADO"))):
            row, = self.alex.post(self.path + "/migrations", {"format": fmt, "text": text})["entries"]
            fields = self.alex.get(self.path + "/pastes/" + row["id"])["fields"]
            self.assertEqual(tuple(fields[k] for k in ("kind", "location", "depart", "arrive", "address")), expected)
            if fmt == "csv":
                self.assertEqual(fields["partySize"], 4)
            else:
                self.assertEqual(fields["arriveDate"], "2027-02-09")
        text = ("Table reservation\nName: Casa Lila\nStart time: 19:30\nGuests: 4\nAddress: Room 12\n2027-02-08")
        self.assertEqual(self.alex.post(self.path + "/pastes", {"text": text})["fields"]["depart"], "19:30")
        trip = self.alex.post("/api/trips", {"title": "Madrid", "date": "2027-03-28", "timezone": "Europe/Madrid", "name": "Alex"})
        path = "/api/trips/" + trip["id"]
        traveler = self.alex.get(path)["me"]
        for day in ("2027-03-28", "2027-10-31"):
            self.alex.post(path + "/bookings", {"kind": "activity", "location": "Paseo", "travelers": [traveler],
                           "date": day, "depart": "01:00", "arrive": "02:15"}, 400)

    def test_car_rental_voucher_permissions_calendar_changes_and_copy(self):
        noa = self.invite("noa")
        offices = ("Terminal Norte", "Puerto Sur")
        private = ("LLAVES-31", "BUZON-87", "VALE-FICTICIO")
        rental = {"kind": "car", "date": "2027-02-08", "from": offices[0], "to": offices[1], "depart": "08:30",
                  "arriveDate": "2027-02-10", "arrive": "09:45", "travelers": ["alex"],
                  "pickupInstructions": private[0], "returnInstructions": private[1], "locator": private[2]}
        path = self.path + "/bookings"
        for invalid in ({"depart": ""}, {"arrive": ""}, {"to": ""}, {"arriveDate": "2027-02-07"},
                        {"arriveDate": "", "arrive": "08:30"}, {"returnInstructions": "x" * 501}):
            self.alex.post(path, {**rental, **invalid}, 400)
        noa.post(path, rental, 403)
        same_office = self.alex.post(path, {**rental, "to": offices[0], "arriveDate": "", "travelers": ["sam"]})["id"]
        pdf = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
        bid = self.alex.post(path, {**rental, "pdf": base64.b64encode(pdf).decode()})["id"]
        self.assertEqual(self.alex.get(self.path + "/documents/" + bid), pdf)
        noa.get(self.path + "/documents/" + bid, 404)
        for slot, lon in (("from", 123), ("to", 124)):
            self.alex.post(path + "/" + bid + "/place", {"slot": slot, "version": 0, "lat": 10, "lon": lon})
        token = self.alex.post(self.path + "/share")["share"]
        share = "/s/" + token
        def event():
            body = noa.get(share + "/calendar.ics").decode().replace("\r\n ", "")
            return next(e for e in body.split("BEGIN:VEVENT") if f"UID:{self.trip_id}.{bid}@trippanel" in e)
        self.assertIn("DTEND:20270210T014500Z", event())
        proposal = {"booking": bid, "time": "08:30", "date": "2027-02-09", "reason": "Ampliación confirmada", "arrive": "10:15",
                    "arriveDate": "2027-02-11"}
        self.alex.post(self.path + "/proposals", {**proposal, "date": "2027-02-12"}, 400)
        self.alex.post(self.path + "/proposals", {**proposal, "date": "2027-02-31"}, 400)
        self.alex.post(self.path + "/proposals", {**proposal, "arrive": "", "arriveDate": ""}, 400)
        self.alex.post(self.path + "/proposals", proposal)
        change, = (c for c in self.alex.get(self.path)["changes"] if c["booking"] == bid)
        self.assertEqual(change["patch"], {"date": "2027-02-09", "arrive": "10:15", "arriveDate": "2027-02-11"})
        self.alex.post(self.path + "/changes/" + change["id"] + "/approve")
        current = event()
        for value in ("CATEGORIES:CAR", "DTSTART:20270209T003000Z", "DTEND:20270211T021500Z", "SEQUENCE:1", *offices):
            self.assertIn(value, current)
        snapshot = self.alex.get(self.path)
        booked = next(b for b in snapshot["bookings"] if b["id"] == bid)
        self.assertEqual(booked["private"]["pickupInstructions"], private[0])
        self.assertEqual(set(snapshot["places"][bid]), {"from", "to"})
        self.assertNotIn(bid, noa.get(self.path)["places"])
        for output in (current, noa.get(share).decode(), json.dumps(noa.get(self.path)),
                       self.alex.get(self.path + "/offline?map=1").decode()):
            for secret in private:
                self.assertNotIn(secret, output)
        for person, allowed in ((self.alex, True), (noa, False)):
            html = person.get(self.path + "/offline?instructions=1").decode()
            with zipfile.ZipFile(io.BytesIO(person.get(self.path + "/offline.zip?instructions=1"))) as archive:
                folder = archive.read("viaje.html").decode()
            for output in (html, folder):
                self.assertNotIn(private[2], output)
                for instruction in private[:2]:
                    self.assertEqual(instruction in output, allowed)
            document = person.get(self.path + "/itinerary.pdf?scope=group&private=1")
            text = subprocess.run(["pdftotext", "-", "-"], input=document, capture_output=True, check=True).stdout.decode()
            self.assertIn("Devolución", text)
            with zipfile.ZipFile(io.BytesIO(person.get(self.path + "/export.zip"))) as archive:
                data = archive.read("viaje.json").decode()
            for secret in private:
                self.assertEqual(secret in text, allowed)
                self.assertEqual(secret in data, allowed)
        dest = self.alex.post(self.path + "/duplicate/solicitud-alquiler", {
            "title": "Copia", "date": "2027-03-06", "sections": ["itinerary"]})["id"]
        plans = self.alex.get("/api/trips/" + dest)["planned"]
        planned, = (b for b in plans if b.get("to") == offices[1])
        self.assertEqual((planned["kind"], planned["date"], planned["arriveDate"]), ("car", "2027-03-09", "2027-03-11"))
        self.assertNotIn("private", planned)
        self.assertNotIn(same_office, json.dumps(plans))

    def test_cruise_stages_port_calls_privacy_changes_and_copy(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        first = {"kind": "cruise", "date": "2027-02-08", "depart": "18:00", "from": "Cebú", "to": "Coron",
                 "arriveDate": "2027-02-10", "arrive": "07:00", "ship": "Aurora", "cabin": "PRIV-208",
                 "travelers": ["alex", "sam"]}
        second = {**first, "from": "Coron", "to": "Manila", "date": "2027-02-12", "depart": "17:15",
                  "arriveDate": "2027-02-13", "travelers": ["alex"], "cabin": "PRIV-903"}
        pdf = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
        data = {**first, "pdf": base64.b64encode(pdf).decode(), "additionalLegs": [second], "requestId": "crucero"}
        path = self.path + "/bookings"
        for invalid in ({"arrive": ""}, {"arriveDate": first["date"], "arrive": first["depart"]},
                        {"additionalLegs": [{**second, "date": "2027-02-09"}]}):
            self.alex.post(path, {**data, **invalid}, 400)
        noa.post(path, data, 403)
        saved = self.alex.post(path, data)
        self.assertEqual(saved, self.alex.post(path, data))
        a, b = saved["legIds"]
        view = self.alex.get(self.path)
        days = [item for item in view["bookings"] if item["kind"] == "cruise"]
        call = {"date": second["date"], "depart": second["depart"], "next": b, "overlap": False}
        self.assertEqual(days[0]["portCall"], call)
        self.assertEqual(list(server.planning.lodging_gaps(days)), [])
        self.assertFalse(any(c["arriving"] == a and c["departing"] == b for c in view["connections"]))
        self.assertEqual(self.alex.get(self.path + "/documents/" + b), pdf)
        sam.get(self.path + "/documents/" + b, 404)
        self.assertEqual(sam.get(self.path + "/documents/" + a), pdf)
        self.assertNotIn("PRIV-903", json.dumps(sam.get(self.path)))
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        ics = noa.get(share + "/calendar.ics").decode().replace("\r\n ", "")
        for value in ("CATEGORIES:CRUISE", "Aurora", "DTEND:20270209T230000Z", f"RELATED-TO;RELTYPE=SIBLING:{self.trip_id}.{a}"):
            self.assertIn(value, ics)
        for output in (ics, noa.get(share).decode(), json.dumps(noa.get(self.path)), self.alex.get(self.path + "/offline?map=1").decode()):
            self.assertNotIn("PRIV-", output)
        self.assertIn("Escala en Coron", noa.get(share).decode())
        for person, values in ((self.alex, (True, True)), (sam, (True, False)), (noa, (False, False))):
            doc = person.get(self.path + "/itinerary.pdf?scope=group&private=1")
            text = subprocess.run(["pdftotext", "-", "-"], input=doc, capture_output=True, check=True).stdout.decode()
            self.assertEqual(tuple(c in text for c in ("PRIV-208", "PRIV-903")), values)
        # A confirmed delay can make a later departure impossible. Keep both source times visible.
        self.alex.post(self.path + "/proposals", {"booking": a, "time": "18:00", "arrive": "18:45",
                      "arriveDate": second["date"], "reason": "Aviso del barco"})
        change = self.alex.get(self.path)["changes"][0]["id"]
        self.alex.post(self.path + "/changes/" + change + "/approve")
        current = self.alex.get(self.path)
        self.assertTrue(next(x for x in current["bookings"] if x["id"] == a)["portCall"]["overlap"])
        dest = self.alex.post(self.path + "/duplicate/copia-crucero-islas", {"title": "Islas", "date": "2028-02-01", "sections": ["itinerary"]})["id"]
        copied = [r for r in self.alex.get("/api/trips/" + dest)["planned"] if r["kind"] == "cruise"]
        copied.sort(key=lambda leg: leg["multiLeg"]["position"])
        self.assertEqual(len(copied), 2)
        self.assertEqual(copied[0]["portCall"]["next"], copied[1]["id"])
        self.assertEqual([r["ship"] for r in copied], ["Aurora", "Aurora"])
        self.assertNotIn("PRIV-", json.dumps(copied))

    def test_import_cruise_csv_ics_and_multistage_text(self):
        text = "\n".join(("Crucero por Filipinas", "Barco: Aurora", "Etapa 1:", "Puerto de salida: Cebú",
                          "Puerto de llegada: Coron", "Fecha: 2027-02-08", "Salida: 18:00",
                          "Fecha de llegada: 2027-02-10", "Llegada: 07:00", "Camarote: C-21", "Etapa 2:",
                          "Fecha: 2027-02-10", "Departure port: Coron", "Arrival port: Manila", "Departure: 15:30",
                          "Arrival date: 2027-02-11", "Arrival: 09:00", "Cabin: D-18"))
        draft = self.alex.post(self.path + "/pastes", {"text": text})["fields"]
        stages = [draft, *draft["additionalLegs"]]
        self.assertEqual([(s["kind"], s["ship"], s["cabin"], s["date"], s["arriveDate"]) for s in stages],
                         [("cruise", "Aurora", "C-21", "2027-02-08", "2027-02-10"),
                          ("cruise", "Aurora", "D-18", "2027-02-10", "2027-02-11")])
        csv = "tipo,barco,camarote,puerto de salida,puerto de llegada,fecha,salida,llegada\ncrucero,Sol,A3,Cebú,Coron,2027-02-08,07:00,19:00"
        ics = "\r\n".join(("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:external-cruise", "CATEGORIES:CRUISE",
                           "DTSTART:20270208T010000Z", "DTEND:20270208T120000Z", "SUMMARY:Navegación", "LOCATION:Cebú",
                           r"DESCRIPTION:Puerto de llegada: Coron\nBarco: Sol", "END:VEVENT", "END:VCALENDAR"))
        for fmt, content in (("csv", csv), ("ics", ics)):
            [row] = self.alex.post(self.path + "/migrations", {"format": fmt, "text": content})["entries"]
            f = self.alex.get(self.path + "/pastes/" + row["id"])["fields"]
            self.assertEqual((f["kind"], f["from"], f["to"], f["ship"]), ("cruise", "Cebú", "Coron", "Sol"))

    def test_multileg_permissions_reconciliation_and_portable_tickets(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        pdf = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
        flight = {"kind": "flight", "from": "Manila", "to": "Cebú", "date": "2027-02-08", "depart": "08:00",
                  "flightNumber": "TP101", "travelers": ["alex"], "provider": "Islas"}
        second = {**flight, "from": "Cebú", "to": "Dávao", "depart": "15:00", "flightNumber": "TP102",
                  "travelers": ["sam"], "locator": "LOCAL-B", "note": "ASIENTO-B"}
        payload = {**flight, "pdf": base64.b64encode(pdf).decode(), "requestId": "billete-con-escala",
                   "locator": "LOCAL-A", "commonLocator": "GROUP-123", "note": "ASIENTO-A", "additionalLegs": [second]}
        endpoint = self.path + "/bookings"
        before = len(self.alex.get(self.path)["bookings"])
        for bad in ({"travelers": []}, {"date": "2027-02-07"}, {"depart": "07:00"}, {"locator": False}, {"additionalLegs": []}):
            self.alex.post(endpoint, {**payload, "additionalLegs": [second, {**second, **bad}]}, 400)
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), before)
        with ThreadPoolExecutor(2) as workers:
            a, b = workers.map(lambda _: self.alex.post(endpoint, payload), range(2))
        self.assertEqual(a, b)
        first, last = a["legIds"]
        self.assertEqual(first, a["id"])
        self.alex.post(endpoint, {**payload, "note": "Otro asiento"}, 409)
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), before + 2)
        with closing(store.connect(self.db_path)) as db:
            self.assertEqual(db.execute("SELECT count(*),sum(length(content)) FROM documents WHERE trip=? AND booking IN (?,?)",
                                        (self.trip_id, first, last)).fetchone()[:], (1, len(pdf)))
        def legs(person):
            return [b for b in person.get(self.path)["bookings"] if b.get("multiLeg", {}).get("id") == first]
        x, y = legs(sam)
        self.assertNotIn("private", x)
        self.assertEqual((y["private"]["groupLocator"], y["private"]["locator"], y["private"]["note"]),
                         ("GROUP-123", "LOCAL-B", "ASIENTO-B"))
        self.assertNotIn("ASIENTO-A", json.dumps(sam.get(self.path)))
        self.assertEqual(sam.get(self.path + "/documents/" + last), pdf)
        sam.get(self.path + "/documents/" + first, 404)
        noa.get(self.path + "/documents/" + last, 404)
        for index, leg in enumerate((x, y), 1):
            self.assertEqual(leg["multiLeg"], {"id": first, "position": index, "count": 2})

        subject = "Reprogramación confirmada GROUP-123"
        ambiguous = self.upload_mail(self.email(subject, "Nueva salida: 15:30"))
        self.assertEqual(ambiguous["state"], "ambiguous")
        identified = self.upload_mail(self.email(subject, "Vuelo anterior: TP102\nNueva salida: 15:30"), sam)
        self.assertEqual((identified["state"], identified["booking"]), ("proposal", last))
        self.alex.post(self.path + "/changes/" + identified["change_id"] + "/approve")
        x, y = legs(self.alex)
        self.assertEqual((x["depart"], x["revision"], y["depart"], y["revision"]), ("08:00", 0, "15:30", 1))
        self.assertTrue(x["ticketChanged"] and y["ticketChanged"])
        self.assertIn(identified["change_id"], sam.get(self.path)["notices"])
        self.assertNotIn(identified["change_id"], self.alex.get(self.path)["notices"])
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        cal = noa.get(share + "/calendar.ics").decode().replace("\r\n ", "")
        events = cal.split("BEGIN:VEVENT")[1:]
        for id, revision in ((first, 0), (last, 1)):
            event, = [e for e in events if f"UID:{self.trip_id}.{id}@trippanel" in e]
            self.assertIn(f"SEQUENCE:{revision}", event)
        self.assertIn(f"RELATED-TO;RELTYPE=SIBLING:{self.trip_id}.{first}@trippanel", event)
        for output in (cal, noa.get(share).decode(), json.dumps(legs(noa))):
            for private in ("ASIENTO-", "LOCAL-", "GROUP-123"):
                self.assertNotIn(private, output)
        selected = "?doc=" + last + "&doc=" + first
        offline = self.alex.get(self.path + "/offline" + selected)
        self.assertEqual(offline.count(base64.b64encode(pdf)), 1)
        self.assertIn(b"Ver billete compartido", offline)
        self.assertIn(b"billete anterior al cambio", offline)
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/export.zip" + selected))) as archive:
            entries = json.loads(archive.read("viaje.json"))["attachments"]
            self.assertCountEqual([e["bookingId"] for e in entries], [first, last])
            self.assertEqual(entries[0]["path"], entries[1]["path"])
            self.assertEqual(archive.read(entries[0]["path"]), pdf)
            self.assertEqual(len(archive.namelist()), 2)
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/offline.zip" + selected))) as archive:
            self.assertCountEqual(archive.namelist(), ["viaje.html", "adjuntos/0001.pdf"])
            self.assertEqual(archive.read("adjuntos/0001.pdf"), pdf)
            agenda = archive.read("viaje.html")
            self.assertEqual(agenda.count(b'data-file="adjuntos/0001.pdf"'), 2)
            self.assertIn(b"Billete anterior al cambio", agenda)
        for export in ("/offline", "/offline.zip", "/export.zip"):
            sam.get(self.path + export + "?doc=" + last)
            sam.get(self.path + export + selected, 404)

    def test_multileg_document_and_mail_drafts(self):
        sam = self.invite("sam")
        text = ("Tramo 1 de 2: Ferry\n2027-02-08\nOrigen: Bohol\nDestino: Cebú\nSalida: 09:00\n"
                "Tramo 2 de 2: Ferry\n2027-02-09\nOrigen: Cebú\nDestino: Bohol\nSalida: 13:00")
        pdf = subprocess.run(["weasyprint", "-", "-"], input=("<pre>" + text + "</pre>").encode(),
                             stdout=subprocess.PIPE, check=True).stdout
        imported = self.alex.post(self.path + "/imports", {"file": base64.b64encode(pdf).decode()})
        eml = self.email("Billete del archipiélago", "Adjuntamos los dos tramos.")
        eml.add_attachment(pdf, maintype="application", subtype="pdf", filename="ida-y-vuelta.pdf")
        receipt = self.upload_mail(eml)
        mail_path = self.path + "/mail/" + receipt["id"]
        mailed = self.alex.get(mail_path + "/draft?file=0")
        for draft, path in ((imported, self.path + "/imports/" + imported["id"]), (mailed, mail_path)):
            fields = draft["fields"]
            second, = fields["additionalLegs"]
            self.assertEqual((fields["kind"], second["kind"], second["depart"]), ("ferry", "ferry", "13:00"))
            payload = {**fields, "travelers": ["alex"], "additionalLegs": [{**second, "travelers": ["sam"]}]}
            if path == mail_path:
                payload["fileIndex"] = "0"
            first = self.alex.post(path + "/confirm", payload)["id"]
            self.assertEqual(self.alex.post(path + "/confirm", payload)["id"], first)
            last, = [b["id"] for b in sam.get(self.path)["bookings"] if b.get("multiLeg", {}).get("id") == first and b["id"] != first]
            self.assertEqual(sam.get(self.path + "/documents/" + last), pdf)
            sam.get(self.path + "/documents/" + first, 404)
        incomplete = self.alex.post(self.path + "/pastes", {"text": text.partition("Tramo 2")[0]})
        self.assertEqual(incomplete["fields"], {})

    def test_multileg_review_and_independent_trip_copy(self):
        sam = self.invite("sam")
        original = ("Localizador: COMUN-778\nTramo 1: Ferry\n2027-02-08\nOrigen: Bohol\nDestino: Cebú\nSalida: 09:30\n"
                    "Leg 2: Ferry\n2027-02-09\nOrigen: Cebú\nDestino: Bohol\nSalida: 16:00")
        draft = self.alex.post(self.path + "/pastes", {"text": original})
        fields = draft["fields"]
        returning, = fields["additionalLegs"]
        self.assertEqual((fields["to"], returning["to"], returning["date"]), ("Cebú", "Bohol", "2027-02-09"))
        payload = {**fields, "travelers": ["sam"], "additionalLegs": [{**returning, "travelers": ["alex"]}]}
        path = self.path + "/pastes/" + draft["id"] + "/confirm"
        self.alex.post(path, {**payload, "additionalLegs": [returning]}, 400)
        first = self.alex.post(path, payload)["id"]
        self.assertEqual(self.alex.post(path, payload)["id"], first)
        evidence = self.path + "/bookings/" + first + "/source"
        self.assertEqual(self.alex.get(evidence)["text"], original)
        sam.get(evidence, 404)
        spec = {"title": "Vuelta", "date": "2028-03-01", "sections": ["itinerary"]}
        dest = "/api/trips/" + self.alex.post(self.path + "/duplicate/otra-visita-2028", spec)["id"]
        state = self.alex.get(dest)
        x, y = sorted((b for b in state["planned"] if b.get("multiLeg")), key=lambda b: b["multiLeg"]["position"])
        self.assertEqual(x["multiLeg"]["id"], y["multiLeg"]["id"])
        self.assertNotEqual(x["multiLeg"]["id"], first)
        self.assertNotIn("COMUN-778", json.dumps(state))
        for planned in (y, x):
            self.alex.post(dest + "/planned/" + planned["id"] + "/confirm", {**planned, "travelers": [state["me"]]})
        back, out = self.alex.get(dest)["bookings"]
        self.assertEqual([b["multiLeg"]["position"] for b in (back, out)], [2, 1])
        self.assertEqual(back["multiLeg"]["id"], out["multiLeg"]["id"])
        self.assertNotIn("attachment", out["private"])

    def test_car_rental_imports_and_traveler_gaps(self):
        self.assertIsNone(store.local_instant("0001-01-01", "00:00", "Etc/GMT-8"))
        text = ("Car rental\nReturn: 2027-02-11 07:45\nPickup: 2027-02-08 09:30\nPickup location: Hotel Bay\n"
                "Return location: Terminal Sur\nReturn instructions: BUZON-92")
        csv = ("tipo,fecha de recogida,oficina de recogida,oficina de devolución,hora de recogida,fecha de devolución,"
               "hora de devolución,instrucciones de devolución\ncoche,2027-02-08,Hotel Bay,Terminal Sur,09:30,2027-02-11,07:45,BUZON-92")
        ics = ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:alquiler-externo\r\nSUMMARY:Reserva en Filipinas\r\n"
               "CATEGORIES:CAR\r\nDTSTART:20270208T013000Z\r\nDTEND:20270210T234500Z\r\nLOCATION:PRIVADO H9\r\n"
               "DESCRIPTION:Oficina de recogida: Hotel Bay\\nOficina de devolución: Terminal Sur\\n"
               "Instrucciones de devolución: BUZON-92\r\nEND:VEVENT\r\nEND:VCALENDAR")
        drafts = [self.alex.post(self.path + "/pastes", {"text": text})["fields"]]
        message = self.upload_mail(self.email("Car rental", text))
        drafts.append(self.alex.get(self.path + "/mail/" + message["id"] + "/draft")["fields"])
        voucher = subprocess.run(["weasyprint", "-", "-"], input=("<pre>" + text + "</pre>").encode(),
                                 check=True, capture_output=True).stdout
        drafts.append(self.alex.post(self.path + "/imports", {"file": base64.b64encode(voucher).decode()})["fields"])
        for fmt, src in (("csv", csv), ("ics", ics)):
            row, = self.alex.post(self.path + "/migrations", {"format": fmt, "text": src})["entries"]
            drafts.append(self.alex.get(self.path + "/pastes/" + row["id"])["fields"])
        for draft in drafts:
            self.assertEqual(tuple(draft[k] for k in ("kind", "date", "from", "to", "depart", "arriveDate", "arrive", "returnInstructions")),
                             ("car", "2027-02-08", "Hotel Bay", "Terminal Sur", "09:30", "2027-02-11", "07:45", "BUZON-92"))
        self.assertEqual(drafts[-1]["pickupInstructions"], "PRIVADO H9")
        car = dict(drafts[0], travelers=["alex"], id="car")
        def visit(day, place, clock):
            return {"kind": "activity", "id": place, "date": day, "location": place, "depart": clock, "travelers": ["alex", "sam"]}
        stops = [visit("2027-02-08", "Muelle", "08:00"), visit("2027-02-09", "Museo", "12:00"),
                 visit("2027-02-11", "Mercado", "09:00")]
        gaps = server.planning.itinerary_gaps([car, *stops])
        transfers = {(g["from"], g["to"], tuple(g["travelers"])) for g in gaps if g["kind"] == "transfer"}
        self.assertEqual(transfers, {("Muelle", "Hotel Bay", ("alex",)), ("Terminal Sur", "Mercado", ("alex",)),
                                     ("Muelle", "Museo", ("sam",)), ("Museo", "Mercado", ("sam",))})
        self.assertEqual(list(server.planning.lodging_gaps([car])), [{"kind": "lodging", "start": car["date"], "end": car["arriveDate"]}])

    def test_csv_migration_receipt_confirmation_and_reimport(self):
        route = self.path + "/migrations"
        sam, noa = self.invite("sam"), self.invite("noa")
        csv = ('\ufeffid;tipo;fecha;origen;destino;salida;localizador;nota\r\n'
               'F1;ferry;2027-02-07;Bohol;Leyte;10:35;PRIVADO-CSV;"Piso 1; puerta 2"\r\n'
               'F2;ferry;2027-02-08;Leyte;Cebú;12:20;;segunda\r\n'
               'incompleta;ferry\r\n')
        data = {"format": "csv", "text": csv}
        noa.post(route, data, 403)
        rows = sam.post(route, data)["entries"]
        self.assertEqual([r.get("state") for r in rows], ["new", "new", None])
        self.assertIn("columnas", rows[2]["error"])
        self.assertEqual(len(sam.get(self.path)["imports"]), 2)
        first = self.path + "/pastes/" + rows[0]["id"]
        self.alex.get(first, 404)
        draft = sam.get(first)
        self.assertEqual((draft["format"], draft["fields"]["note"]), ("csv", "Piso 1; puerta 2"))
        corrected = {**draft["fields"], "to": "Leyte Sur", "travelers": ["alex"]}
        with ThreadPoolExecutor(2) as workers:
            ids = list(workers.map(lambda _: sam.post(first + "/confirm", corrected)["id"], range(2)))
        self.assertEqual(ids[0], ids[1])
        evidence = self.path + "/bookings/" + ids[0] + "/source"
        self.assertIn("PRIVADO-CSV", self.alex.get(evidence)["text"])
        noa.get(evidence, 404)
        self.assertNotIn("PRIVADO-CSV", json.dumps(noa.get(self.path)))
        new = sam.post(route, data)["entries"]
        self.assertEqual([(r["state"], r["id"]) for r in new[:2]],
                         [("saved", rows[0]["id"]), ("pending", rows[1]["id"])])
        changed = sam.post(route, {**data, "text": csv.replace("10:35", "11:20")})["entries"][0]
        self.assertEqual((changed["state"], changed["booking"]), ("changed", ids[0]))
        booking = next(b for b in sam.get(self.path)["bookings"] if b["id"] == ids[0])
        self.assertEqual((booking["source"], booking["to"], booking["depart"]), ("csv", "Leyte Sur", "10:35"))
        second = self.path + "/pastes/" + rows[1]["id"]
        sam.post(second + "/discard")
        self.assertEqual(sam.get(self.path)["imports"], [])
        self.assertEqual(sam.post(route, data)["entries"][1]["state"], "new")
        implicit = sam.post(route, {"format": "csv", "text": "tipo,fecha\nferry,2027-02-10"})["entries"][0]
        reordered = sam.post(route, {"format": "csv", "text": "fecha,tipo\n2027-02-10,ferry"})["entries"][0]
        self.assertEqual((reordered["state"], reordered["id"]), ("pending", implicit["id"]))

    def test_calendar_bag_drop_across_trip_zones_and_old_drafts(self):
        share = self.alex.post(self.path + "/share")["share"]
        raw = self.browser().get("/s/" + share + "/calendar.ics").decode()
        feed = raw.replace("\r\n ", "")
        self.assertIn("Fin de facturación: 2027-02-06 14:55+08:00", feed)
        self.assertNotIn("FICT-A7", feed)
        madrid = "/api/trips/" + self.alex.post("/api/trips", {"title": "Horarios en Madrid", "name": "Alex",
            "date": "2027-02-06", "timezone": "Europe/Madrid"})["id"]
        member = self.alex.get(madrid)["me"]
        def drafts(text):
            return self.alex.post(madrid + "/migrations", {"format": "ics", "text": text})["entries"]

        row = next(r for r in drafts(raw) if "TPF204" in r["label"])
        draft = madrid + "/pastes/" + row["id"]
        fields = self.alex.get(draft)["fields"]
        self.assertEqual((fields["depart"], fields["bagDropCloses"]), ("08:40", "07:55"))
        # An older release can read the new ICS during rollback and leave the cutoff blank.
        with closing(store.connect(self.db_path)) as db:
            earlier = {key: value for key, value in fields.items() if key != "bagDropCloses"}
            db.execute("UPDATE migration_fields SET fields=? WHERE source=?", (json.dumps(earlier), row["id"]))
            db.commit()
        self.assertEqual(self.alex.get(draft)["fields"], fields)
        flight = self.alex.post(draft + "/confirm", {**fields, "travelers": [member]})["id"]
        self.assertIn(flight, [r.get("booking") for r in drafts(raw)])
        self.assertEqual(self.alex.get(madrid)["bookings"][0]["bagDropCloses"], "07:55")

        old = feed.replace("@trippanel", "-antes@trippanel").replace(
            "Fin de facturación: 2027-02-06 14:55+08:00", "Cierre de equipaje: 14:55")
        old_row = next(r for r in drafts(old) if "TPF204" in r["label"])
        # A traveler can reopen yesterday's pending draft without uploading the ICS again.
        with closing(store.connect(self.db_path)) as db:
            db.execute("UPDATE migration_fields SET fields=? WHERE source=?",
                       (json.dumps({**fields, "bagDropCloses": "14:55"}), old_row["id"]))
            db.commit()
        reopened = self.alex.get(madrid + "/pastes/" + old_row["id"])
        self.assertIn("Cierre de equipaje: 14:55", reopened["text"].replace("\r\n ", ""))
        self.assertNotIn("bagDropCloses", reopened["fields"])
        self.assertIn("Comprueba la zona", reopened["fields"]["bagDropReview"])

    def test_calendar_bag_drop_previous_day_and_repeated_clock(self):
        def review(start, cutoff, zone):
            path = "/api/trips/" + self.alex.post("/api/trips", {"title": "Cambio de zona", "name": "Alex",
                "date": "2027-02-01", "timezone": zone})["id"]
            text = "\r\n".join(("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:vuelo@trippanel",
                "DTSTART:" + start, "CATEGORIES:FLIGHT", "SUMMARY:Vuelo PR2680",
                "DESCRIPTION:Fin de facturación: " + cutoff, "END:VEVENT", "END:VCALENDAR"))
            row, = self.alex.post(path + "/migrations", {"format": "ics", "text": text})["entries"]
            return self.alex.get(path + "/pastes/" + row["id"])["fields"]

        fields = review("20270206T231500Z", "2027-02-07 06:45+08:00", "Europe/Madrid")
        self.assertEqual((fields["date"], fields["bagDropDate"], fields["bagDropCloses"]),
                         ("2027-02-07", "2027-02-06", "23:45"))
        self.assertNotIn("bagDropReview", fields)
        fields = review("20271031T023000Z", "2027-10-31 08:15+08:00", "Europe/Madrid")
        self.assertNotIn("bagDropCloses", fields)
        self.assertIn("2027-10-31 02:15+02:00", fields["note"])
        self.assertIn("2027-10-31 02:15+02:00", fields["bagDropReview"])
        for cutoff in ("hora sin confirmar", "2027-02-06 07:55", "2027-02-06 10:55+00:00"):
            fields = review("20270206T074000Z", cutoff, "Europe/Madrid")
            self.assertNotIn("bagDropCloses", fields)
            self.assertIn("bagDropReview", fields)

    def test_shared_calendar_recovers_stay_train_and_transfer_in_another_trip(self):
        source = "/api/trips/" + self.alex.post("/api/trips", {"title": "Origen", "name": "Alex",
            "date": "2027-02-06", "timezone": "Asia/Manila"})["id"]
        traveler = self.alex.get(source)["me"]
        bookings = [
            {"kind": "stay", "location": "Casa Sol, Bohol", "checkIn": "18:00", "checkOutDate": "2027-02-09"},
            {"kind": "train", "from": "Estación 1", "to": "Terminal 4", "depart": "23:10", "arrive": "05:20",
             "arriveDate": "2027-02-07", "trainNumber": "R84", "platform": "3B"},
            {"kind": "transfer", "from": "Muelle 3", "to": "Aeropuerto", "depart": "12:00"},
        ]
        for booking in bookings:
            self.alex.post(source + "/bookings", {**booking, "date": "2027-02-06", "travelers": [traveler],
                "seat": "ASIENTO-PRIVADO", "locator": "REF-PRIVADA", "note": "NOTA-PRIVADA"})
        share = self.alex.post(source + "/share")["share"]
        feed = self.alex.get("/s/" + share + "/calendar.ics").decode()
        for secret in ("ASIENTO-PRIVADO", "REF-PRIVADA", "NOTA-PRIVADA"):
            self.assertNotIn(secret, feed)
        upload = {"format": "ics", "text": feed}
        own = self.alex.post(source + "/migrations", upload)["entries"]
        self.assertEqual([row["state"] for row in own], ["existing"] * 3)
        rows = self.alex.post(self.path + "/migrations", upload)["entries"]
        self.assertEqual([row["state"] for row in rows], ["new"] * 3)
        saved = {}
        for row in rows:
            draft = self.path + "/pastes/" + row["id"]
            fields = self.alex.get(draft)["fields"]
            expected = next(b for b in bookings if b["kind"] == fields["kind"])
            self.assertEqual({key: fields.get(key) for key in expected}, expected)
            saved[fields["kind"]] = self.alex.post(draft + "/confirm", {**fields, "travelers": ["alex"]})["id"]
        again = self.alex.post(self.path + "/migrations", upload)["entries"]
        self.assertEqual({row["booking"] for row in again}, set(saved.values()))
        self.assertEqual(len(saved), 3)
        # v0.2.1 included the public checkout date in the description alone.
        legacy = feed.replace("CATEGORIES:STAY\r\n", "").replace("LOCATION:Casa Sol\\, Bohol\r\n", "")
        legacy = legacy.replace("@trippanel", "-legacy@trippanel")
        old = self.alex.post(self.path + "/migrations", {"format": "ics", "text": legacy})["entries"]
        row = next(r for r in old if "Casa Sol" in r["label"])
        fields = self.alex.get(self.path + "/pastes/" + row["id"])["fields"]
        self.assertEqual((fields["location"], fields["checkOutDate"]), ("Casa Sol, Bohol", "2027-02-09"))

    def test_tripit_calendar_flight_route_and_private_source(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        route = self.path + "/migrations"
        def upload(uid, details):
            return {"format": "ics", "text": "\r\n".join(("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT",
                "UID:" + uid, "DTSTART:20270206T154500Z", "DTEND:20270206T203500Z", "SUMMARY:TP204 NRT to CEB",
                "DESCRIPTION:" + details, "END:VEVENT", "END:VCALENDAR"))}

        ics = upload("item-prueba@tripit.com", r"[Flight] NRT to CEB\nConfirmation code: FICT-PRIV")
        entry, = sam.post(route, ics)["entries"]
        draft = self.path + "/pastes/" + entry["id"]
        fields = sam.get(draft)["fields"]
        self.assertEqual(tuple(fields[k] for k in ("kind", "flightNumber", "from", "to", "date", "depart", "arriveDate", "arrive")),
                         ("flight", "TP204", "NRT", "CEB", "2027-02-06", "23:45", "2027-02-07", "04:35"))
        self.assertEqual(fields["locator"], "FICT-PRIV")
        saved = sam.post(draft + "/confirm", {**fields, "travelers": ["sam"]})["id"]
        retry, = sam.post(route, ics)["entries"]
        self.assertEqual((retry["id"], retry["state"], retry["booking"]), (entry["id"], "saved", saved))
        noa.get(self.path + "/bookings/" + saved + "/source", 404)
        shared = "/s/" + self.alex.post(self.path + "/share")["share"] + "/calendar.ics"
        feed = noa.get(shared).decode().replace("\r\n ", "")
        self.assertIn("TP204 NRT → CEB", feed)
        self.assertNotIn("FICT-PRIV", feed)

        for uid, desc in (("item-otro@tripit.com", "[Flight] NRT to MNL"),
                          ("concierto@example.invalid", "[Flight] NRT to CEB")):
            row, = sam.post(route, upload(uid, desc))["entries"]
            fields = sam.get(self.path + "/pastes/" + row["id"])["fields"]
            self.assertFalse({"from", "to"} & fields.keys())

    def test_tripit_hotel_uses_checkout_appointment_once(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        route = self.path + "/migrations"
        def appointment(phase, uid, date):
            return "\r\n".join(("BEGIN:VEVENT", "UID:" + uid + "@tripit.com", "DTSTART:" + date + "T100000Z",
                "DTEND:" + date + "T110000Z", "SUMMARY:Check-" + phase + ": Casa Sol", "LOCATION:Muelle 3",
                r"DESCRIPTION:https://www.tripit.com/trip/show/id/12345\n[Lodging] Casa Sol\nConf #FICT-STAY", "END:VEVENT"))

        def upload(*events):
            text = "\r\n".join(("BEGIN:VCALENDAR", "VERSION:2.0", *events, "END:VCALENDAR"))
            return sam.post(route, {"format":"ics", "text":text})["entries"]

        arrival = appointment("in", "item-10", "20270206")
        checkout = appointment("out", "item-11", "20270209")
        self.assertIn("salida de hotel", upload(checkout)[0]["error"])
        # An unmatched arrival stays available for review. Completing the pair upgrades that same draft.
        lone, = upload(arrival)
        row, = upload(checkout, arrival)
        self.assertEqual((row["id"], row["state"]), (lone["id"], "pending"))
        draft = self.path + "/pastes/" + row["id"]
        fields = sam.get(draft)["fields"]
        self.assertEqual((fields["kind"], fields["location"], fields["date"], fields["checkIn"], fields["checkOutDate"], fields["locator"]),
                         ("stay", "Casa Sol", "2027-02-06", "18:00", "2027-02-09", "FICT-STAY"))
        self.assertEqual(sam.get(draft)["text"].count("BEGIN:VEVENT"), 2)
        for events in ((arrival,), (checkout,), (arrival, checkout)):
            self.assertEqual(upload(*events)[0]["id"], row["id"])
            self.assertEqual(sam.get(draft)["fields"], fields)
        saved = sam.post(draft + "/confirm", {**fields, "travelers": ["sam"]})["id"]
        self.assertEqual(upload(checkout)[0]["booking"], saved)
        late = appointment("out", "item-11", "20270211")
        changed, = upload(late, arrival)
        self.assertEqual((changed["state"], changed["booking"]), ("changed", saved))
        source = self.path + "/bookings/" + saved + "/source"
        self.assertIn("UID:item-11", sam.get(source)["text"])
        noa.get(source, 404)
        shared = "/s/" + self.alex.post(self.path + "/share")["share"] + "/calendar.ics"
        calendar = noa.get(shared)
        self.assertIn(b"2027-02-09", calendar)
        self.assertNotIn(b"FICT-STAY", calendar)
        self.assertNotIn(b"Muelle 3", calendar)
        other = appointment("in", "item-12", "20270205")
        self.assertEqual(upload(other, checkout)[0]["state"], "changed")
        # Two check-ins at the same address or a different confirmation do not identify a unique reservation.
        for events in ((arrival, other, late), (other, late.replace("FICT-STAY", "DIFFERENT"))):
            rows = upload(*events)
            self.assertEqual(len(rows), len(events))
            self.assertEqual(sam.get(draft)["booking"], saved)

    def test_tripit_checkout_link_in_an_older_batch(self):
        from unittest.mock import patch
        sam, noa = self.invite("sam"), self.invite("noa")
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0"]
        for phase, day in (("in", "06"), ("out", "09")):
            lines.extend(("BEGIN:VEVENT", "UID:" + phase + "@tripit.com",
                "SUMMARY:Check-" + phase + ": Casa Sol", "DTSTART:202702" + day + "T100000Z",
                r"DESCRIPTION:http://www.tripit.com/trip/show?id=42\n[Lodging] Conf #Prueba-123", "END:VEVENT"))
        text = "\r\n".join([*lines, "END:VCALENDAR"])
        raw = text.encode()
        path = self.path + "/import-batches"
        batch = sam.post(path, {"files": [{"name": "viaje.ics", "size": len(raw), "sha": hashlib.sha256(raw).hexdigest()}]})["id"]
        file = path + "/" + batch + "/0"
        # Earlier releases stored both original VEVENTs separately, keyed by their individual UIDs.
        with patch("migration.tripit_lodging"):
            sam.post(file, {"file": base64.b64encode(raw).decode()})
        old = sam.get(file)["items"]
        self.assertEqual(len(old), 2)
        upload = {"format":"ics", "text":text}
        row, = sam.post(self.path + "/migrations", upload)["entries"]
        arrival, departure = [self.path + "/pastes/" + item["id"] for item in old]
        self.assertEqual(row["id"], old[0]["id"])
        self.assertEqual(sam.get(arrival), sam.get(departure))
        self.alex.get(departure, 404)
        noa.get(departure, 403)
        fields = sam.get(departure)["fields"]
        saved = sam.post(departure + "/confirm", {**fields, "travelers":["sam"]})["id"]
        self.assertEqual(sam.post(arrival + "/confirm", {**fields, "travelers":["sam"]})["id"], saved)
        self.assertEqual([(r["state"], r["booking"]) for r in sam.get(file)["items"]], [("saved", saved)] * 2)

    def test_tripsy_itinerary_fields_privacy_and_reimport(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        text = (Path(__file__).parent / "fixtures/tripsy-itinerario-ficticio.csv").read_text(encoding="utf-8")
        route = self.path + "/migrations"
        upload = {"format": "csv", "text": text}
        rows = sam.post(route, upload)["entries"]
        self.assertEqual([row["state"] for row in rows], ["new"] * 5)
        drafts = [self.path + "/pastes/" + row["id"] for row in rows]
        flight, stay, train, dinner, unknown = [sam.get(draft)["fields"] for draft in drafts]
        self.assertEqual((flight["flightNumber"], flight["from"], flight["to"], flight["locator"]),
                         ("TP204", "NRT", "CEB", "FICT-V01"))
        self.assertEqual((flight["date"], flight["depart"], flight["arriveDate"], flight["arrive"]),
                         ("2027-02-06", "23:45", "2027-02-07", "04:35"))
        self.assertNotIn("departureTimezone", flight)
        self.assertEqual((stay["location"], stay["checkIn"], stay["checkOutDate"]), ("Posada de muestra", "16:00", "2027-02-11"))
        self.assertEqual((train["kind"], train["date"], train["trainNumber"], train["depart"], train["arrive"]),
                         ("train", "2027-02-14", "R42", "15:05", "16:15"))
        self.assertEqual((dinner["location"], dinner["address"], dinner["note"]),
                         ("Mesa, junto al río", "Dirección ficticia B", "Entrada lateral\nMesa de muestra"))
        self.assertFalse({"kind", "date", "depart"} & unknown.keys())
        self.assertNotIn("travelers", flight)
        self.assertIn("Assigned Guests: Sam, Luz", sam.get(drafts[0])["text"])
        self.alex.get(drafts[0], 404)
        booking = sam.post(drafts[0] + "/confirm", {**flight, "to": "MNL", "travelers": ["sam"]})["id"]
        # Old TripPanel versions interpreted Departure as a clock and Arrival as another clock.
        with closing(store.connect(self.db_path)) as db:
            db.execute("UPDATE migration_fields SET fields=? WHERE source=?", ('{"depart":"Estación Norte"}', rows[2]["id"]))
            db.commit()
        repeated = sam.post(route, upload)["entries"]
        self.assertEqual([row["id"] for row in rows], [row["id"] for row in repeated])
        self.assertEqual((repeated[0]["state"], repeated[0]["booking"]), ("saved", booking))
        self.assertEqual(sam.get(drafts[2])["fields"], train)
        saved = next(b for b in sam.get(self.path)["bookings"] if b["id"] == booking)
        self.assertEqual((saved["to"], saved["travelers"]), ("MNL", ["sam"]))
        source = self.path + "/bookings/" + booking + "/source"
        self.assertIn("FICT-V01", sam.get(source)["text"])
        noa.get(source, 404)
        self.assertNotIn("FICT-V01", json.dumps(noa.get(self.path)))
        expense = "ActivityType,Activity,Date,Price,Currency,Conversion,ConvertedPrice\nFlight,Viaje,2027-02-07,450,EUR,EUR,450"
        self.assertIn("gastos de Tripsy", sam.post(route, {"format": "csv", "text": expense}, 400)["error"])

    def test_tripwaffle_tripit_export_review_and_reimport(self):
        route = self.path + "/migrations"
        sam, noa = self.invite("sam"), self.invite("noa")
        text = (store.FIXTURES / "tripwaffle-tripit.csv").read_bytes().decode()
        receipt = sam.post(route, {"format": "csv", "text": text})["entries"]
        self.assertEqual([r.get("state") for r in receipt], ["new", "new", "new", "new", None, "new"])
        self.assertIn("Ensayo de migración", receipt[0]["label"])
        self.assertIn("Viaje sin reservas", receipt[4]["label"])
        self.assertIn("no tiene reservas", receipt[4]["error"])
        drafts = [sam.get(self.path + "/pastes/" + r["id"]) for r in receipt if "id" in r]
        flight, hotel, train, dinner, partial = [d["fields"] for d in drafts]
        self.assertEqual((flight["kind"], flight["flightNumber"], flight["from"], flight["to"]),
                         ("flight", "TP204", "Tokio (NRT)", "Manila (MNL)"))
        self.assertEqual(flight["departureTimezone"], "Asia/Tokyo")
        self.assertEqual((flight["date"], flight["depart"], flight["arriveDate"], flight["arrive"]),
                         ("2027-02-06", "23:45", "2027-02-07", "04:35"))
        self.assertEqual((hotel["location"], hotel["checkIn"], hotel["checkOutDate"]), ("Hotel Bahía, muestra", "16:00", "2027-02-10"))
        self.assertEqual((train["trainNumber"], train["seat"]), ("R42", "22A"))
        self.assertEqual((dinner["kind"], dinner["address"]), ("restaurant", "Dirección ficticia del restaurante"))
        self.assertEqual((partial["kind"], partial["date"], partial["from"], partial["to"]), ("flight", "2027-02-12", "MNL", "CEB"))
        self.assertNotIn("flightNumber", partial)
        self.assertNotIn("depart", partial)
        self.assertNotIn("travelers", flight)
        self.assertIn("participants: Alex; Sam", drafts[0]["text"])
        bid = sam.post(self.path + "/pastes/" + drafts[0]["id"] + "/confirm", {**flight, "travelers": ["sam"]})["id"]
        item = next(b for b in sam.get(self.path)["bookings"] if b["id"] == bid)
        self.assertEqual((item["travelers"], item["private"]["locator"]), (["sam"], "FICT-A7"))
        self.assertEqual((item["date"], item["trackingDate"]), ("2027-02-06", "2027-02-07"))
        self.assertIn(b'data-origin-day="2027-02-07"', sam.get(self.path + "/offline"))
        other = next(b for b in noa.get(self.path)["bookings"] if b["id"] == bid)
        self.assertNotIn("trackingDate", other)
        share = self.alex.post(self.path + "/share")["share"]
        cal = sam.get("/s/" + share + "/calendar.ics").decode()
        event = next(e for e in cal.split("BEGIN:VEVENT") if bid in e)
        self.assertIn("DTSTART:20270206T154500Z", event)
        self.assertIn("DTEND:20270206T203500Z", event)
        sam.post(self.path + "/proposals", {"booking": bid, "time": "22:45", "reason": "Nueva salida"})
        change, = (c for c in sam.get(self.path)["changes"] if c["booking"] == bid)
        sam.post(self.path + "/changes/" + change["id"] + "/approve")
        revised = next(b for b in sam.get(self.path)["bookings"] if b["id"] == bid)
        self.assertEqual((revised["depart"], revised["trackingDate"]), ("22:45", "2027-02-06"))
        sam.post(self.path + "/bookings", {**flight, "travelers": ["sam"], "departureTimezone": "Invalid/Zone"}, 400)
        evidence = self.path + "/bookings/" + bid + "/source"
        self.assertIn("seat: 17C", sam.get(evidence)["text"])
        self.alex.get(evidence, 404)
        noa.get(evidence, 404)

        # A different kind of booking can add an empty extra column to every older row.
        extended = io.StringIO()
        writer = csv.writer(extended)
        rows = csv.reader(io.StringIO(text.removeprefix("\ufeff"), newline=""))
        writer.writerow([*next(rows), "ship_name"])
        writer.writerows([*row, ""] for row in rows)
        repeated = sam.post(route, {"format": "csv", "text": extended.getvalue()})["entries"]
        self.assertEqual(repeated[0]["booking"], bid)
        self.assertEqual([r.get("id") for r in repeated], [r.get("id") for r in receipt])

    def test_tripwaffle_uncertain_local_times_stay_in_evidence(self):
        sam = self.invite("sam")
        sample = (store.FIXTURES / "tripwaffle-tripit.csv").read_bytes().decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(sample, newline=""))
        flight = next(reader)
        for stamp, zone in [("2027-02-07 00:45:00", ""), ("2027-02-07 00:45:00", "Zona/Desconocida"),
                            ("2027-03-14 02:30:00", "America/New_York"), ("2027-11-07 01:30:00", "America/New_York")]:
            with self.subTest(stamp=stamp, zone=zone):
                output = io.StringIO()
                writer = csv.DictWriter(output, fieldnames=reader.fieldnames)
                writer.writeheader()
                writer.writerow({**flight, "start": stamp, "start_tz": zone})
                entry, = sam.post(self.path + "/migrations", {"format": "csv", "text": output.getvalue()})["entries"]
                draft = sam.get(self.path + "/pastes/" + entry["id"])
                self.assertNotIn("depart", draft["fields"])
                self.assertNotIn("date", draft["fields"])
                self.assertIn(stamp, draft["text"])

    def test_calendar_migration_timezones_all_day_and_unsupported_events(self):
        def cal(*events):
            blocks = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN"]
            for i, event in enumerate(events):
                blocks.extend(["BEGIN:VEVENT", "UID:test-" + str(i), *event, "END:VEVENT"])
            return "\r\n".join([*blocks, "END:VCALENDAR", ""])

        route = self.path + "/migrations"
        timed = ["SUMMARY:Ferry a Leyte", "DTSTART;TZID=Europe/Madrid:20270207T230000",
                 "DTEND:20270208T000000Z", "DESCRIPTION:Origen: Bohol\\nDestino: Ley",
                 " te", "URL:https://ferry.example.test/PRIVADO-ICS"]
        all_day = ["SUMMARY:Hotel Balay", "DTSTART;VALUE=DATE:20270209", "DTEND;VALUE=DATE:20270212"]
        rows = self.alex.post(route, {"format": "ics", "text": cal(
            timed, all_day, [*timed, "RRULE:FREQ=DAILY"], [*timed, "STATUS:CANCELLED"],
            ["DTSTART;TZID=Unknown/Place:20270207T120000"], ["DTSTART:20270208T103000"],
        )})["entries"]
        self.assertEqual([r.get("state") for r in rows], ["new", "new", None, None, None, "new"])
        drafts = self.path + "/pastes/"
        fields = self.alex.get(drafts + rows[0]["id"])["fields"]
        self.assertEqual([fields[k] for k in ("kind", "date", "depart", "arrive", "from", "to")],
                         ["ferry", "2027-02-08", "06:00", "08:00", "Bohol", "Leyte"])
        self.assertEqual(self.alex.get(drafts + rows[5]["id"])["fields"]["depart"], "10:30")
        stay = self.alex.get(drafts + rows[1]["id"])["fields"]
        self.assertEqual(stay["checkOutDate"], "2027-02-12")
        self.assertNotIn("checkIn", stay)
        share = self.alex.post(self.path + "/share")["share"]
        own = self.alex.get("/s/" + share + "/calendar.ics").decode()
        receipt = self.alex.post(route, {"format": "ics", "text": own})["entries"]
        self.assertTrue(receipt and all(row["state"] == "existing" for row in receipt))
        self.alex.post(route, {"format": "ics", "text": cal(timed).replace("VERSION:2.0", "METHOD:CANCEL")}, 400)
        self.alex.post(route, {"format": "ics", "text": cal(timed).replace("END:VEVENT", "")}, 400)
        self.alex.post(route, {"format": "csv", "text": "tipo,fecha\n" + "ferry,2027-02-07\n" * 201}, 400)
        self.alex.post(route, {"format": "csv", "text": "tipo,fecha\n" + "x" * 524288}, 400)
        self.assertEqual(len(self.alex.get(self.path)["imports"]), 3)

        spring = ["SUMMARY:Hotel", "DTSTART;TZID=Europe/Madrid:20270327T120000"]
        summer_change = self.alex.post(route, {"format": "ics", "text": cal(
            [*spring, "DURATION:P1D"], [*spring, "DURATION:PT24H"],
        ).replace("UID:test-", "UID:dst-")})["entries"]
        ends = [self.alex.get(drafts + row["id"])["fields"]["arrive"] for row in summer_change]
        self.assertEqual(ends, ["18:00", "19:00"])

    def test_pasted_confirmation_remains_private_and_recovers_after_retry(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        link = "https://reservas.example.test/ticket?key=PRIVADO-451"
        original = "Ferry\nOrigen: Bohol\nDestino: Cebú\n2027-02-06\nSalida: 09:50\nLocalizador: ABC-412\n" + link
        route = self.path + "/pastes"
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        before = self.alex.get(share + "/calendar.ics")
        original = "  " + original.replace("\n", "\r\n") + "\r\n"
        draft = sam.post(route, {"text": original})
        endpoint = route + "/" + draft["id"]
        self.assertEqual((draft["text"], draft["fields"]["url"], draft["fields"]["depart"]), (original, link, "09:50"))
        retry = sam.post(route, {"text": original.replace("\r\n", "\n").strip()})
        self.assertEqual((retry["id"], retry["text"]), (draft["id"], original))
        self.assertEqual(sam.get(self.path)["imports"][0]["id"], draft["id"])
        self.assertEqual(self.alex.get(self.path)["imports"], [])
        self.alex.get(endpoint, 404)
        noa.post(route, {"url": link}, 403)
        self.assertEqual(self.alex.get(share + "/calendar.ics"), before)
        corrected = {**draft["fields"], "to": "Cebú Norte", "travelers": ["alex"]}
        sam.post(endpoint + "/confirm", {**corrected, "travelers": []}, 400)
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda _: sam.post(endpoint + "/confirm", corrected)["id"], range(2)))
        self.assertEqual(results[0], results[1])
        self.assertEqual(sam.post(route, {"text": original})["booking"], results[0])
        evidence = self.path + "/bookings/" + results[0] + "/source"
        for who in (sam, self.alex):
            self.assertEqual(who.get(evidence), {"text": original, "url": link})
            booking = next(b for b in who.get(self.path)["bookings"] if b["id"] == results[0])
            self.assertEqual((booking["source"], booking["to"], booking["private"]["url"]), ("paste", "Cebú Norte", link))
            self.assertNotIn("attachment", booking["private"])
        noa.get(evidence, 404)
        for body in (noa.get(share), noa.get(share + "/calendar.ics"), json.dumps(noa.get(self.path)).encode()):
            self.assertNotIn(b"PRIVADO-451", body)
            self.assertNotIn(b"ABC-412", body)
        self.assertEqual(sam.get(self.path)["imports"], [])

    def test_link_only_paste_manual_link_and_expired_draft(self):
        route = self.path + "/pastes"
        url = "https://hotel.example.test/reserva#privado"
        draft = self.alex.post(route, {"text": url})
        self.assertEqual(draft["fields"], {"url": url})
        self.assertEqual(self.alex.post(route, {"url": url})["id"], draft["id"])
        for data in ({}, {"text": " "}, {"text": "a" * 24001}, {"url": "javascript:alert(1)"},
                     {"url": "https://user:pass@example.test/"}, {"url": "https://example.test:wrong/a"}):
            self.alex.post(route, data, 400)
        path = route + "/" + draft["id"]
        with closing(store.connect(self.db_path)) as db:
            db.execute("UPDATE pasted_sources SET created=unixepoch()-86401 WHERE id=?", (draft["id"],))
            db.commit()
        self.alex.get(path, 404)
        new = self.alex.post(route, {"url": url})
        self.assertNotEqual(new["id"], draft["id"])
        self.alex.post(route + "/" + new["id"] + "/discard")
        self.assertEqual(self.alex.get(self.path)["imports"], [])
        fields = {"kind": "stay", "location": "Hotel", "date": "2027-02-06", "checkIn": "15:00", "travelers": ["alex"]}
        endpoint = self.path + "/bookings"
        self.alex.post(endpoint, {**fields, "url": "data:text/plain,abc"}, 400)
        bid = self.alex.post(endpoint, {**fields, "url": url})["id"]
        booking = next(b for b in self.alex.get(self.path)["bookings"] if b["id"] == bid)
        self.assertEqual(booking["private"]["url"], url)
        self.alex.get(endpoint + "/" + bid + "/source", 404)

    def test_pdf_import_review_ownership_and_confirmation_retry(self):
        source = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
        request = {"file": base64.b64encode(source).decode()}
        noa = self.invite("noa")
        sam = self.invite("sam")
        path = self.path + "/imports"
        noa.post(path, request, 403)
        draft = sam.post(path, request)
        draft_path = path + "/" + draft["id"]
        expected = next(b for b in store.REPLAY["bookings"] if b["id"] == "ferry-a")
        for field in ("kind", "provider", "from", "to", "depart", "arrive"):
            self.assertEqual(draft["fields"][field], expected[field])
        self.assertEqual(draft["fields"]["date"], store.REPLAY["date"])
        self.assertIn("DOC-FERRY-28", draft["text"])
        self.assertEqual(sam.post(path, request)["id"], draft["id"])
        self.assertEqual(len(sam.get(self.path)["bookings"]), 5)
        self.assertEqual(sam.get(draft_path + "/document"), source)
        self.alex.get(draft_path + "/document", 404)
        noa.get(draft_path + "/document", 403)
        self.alex.post(draft_path + "/confirm", {}, 404)
        sam.post(draft_path + "/confirm", {**draft["fields"], "travelers": []}, 400)
        corrected = {**draft["fields"], "arrive": "11:55", "travelers": ["sam"]}
        with ThreadPoolExecutor(2) as pool:
            results = list(
                pool.map(
                    lambda _: sam.post(draft_path + "/confirm", corrected), range(2)
                )
            )
        self.assertEqual(results[0], results[1])
        view = sam.get(self.path)
        self.assertEqual(len(view["bookings"]), 6)
        id = results[0]["id"]
        self.assertEqual(sam.post(path, request)["booking"], id)
        b = next(b for b in view["bookings"] if b["id"] == id)
        self.assertEqual(
            (b["source"], b["arrive"], b["contributor"]), ("pdf", "11:55", "sam")
        )
        self.assertEqual(sam.get(self.path + "/documents/" + id), source)
        self.alex.get(self.path + "/documents/" + id, 404)

    def test_screenshot_ocr_private_original_and_discard(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "capture"
            subprocess.run(
                [
                    "pdftoppm",
                    "-png",
                    "-f",
                    "1",
                    "-l",
                    "1",
                    "-singlefile",
                    "-scale-to",
                    "1500",
                    str(store.FIXTURES / "billete-ferry.pdf"),
                    str(output),
                ],
                check=True,
            )
            png = output.with_suffix(".png").read_bytes()
        path = self.path + "/imports"
        payload = {"file": base64.b64encode(png).decode()}
        draft = self.alex.post(path, payload)
        self.assertEqual(draft["format"], "png")
        self.assertIn("ferry", draft["text"].lower())
        self.assertEqual(draft["fields"]["kind"], "ferry")
        self.alex.post(path + "/" + draft["id"] + "/discard")
        self.alex.get(path + "/" + draft["id"] + "/document", 404)
        retry = self.alex.post(path, payload)
        # An OCR draft may be incomplete on machines with different language packs.
        confirmed = {
            **retry["fields"],
            "kind": "ferry",
            "date": "2027-02-06",
            "from": "Tagbilaran",
            "to": "Cebú",
            "depart": "09:50",
            "arrive": "11:50",
            "travelers": ["alex"],
        }
        bid = self.alex.post(path + "/" + retry["id"] + "/confirm", confirmed)["id"]
        self.assertEqual(self.alex.get(self.path + "/documents/" + bid), png)
        self.assertIn(
            b"data:image/png;base64," + base64.b64encode(png),
            self.alex.get(self.path + "/offline?doc=" + bid),
        )
        self.assertEqual(self.alex.get(self.path)["bookings"][-1]["source"], "image")

    def test_import_rejects_unreadable_documents(self):
        path = self.path + "/imports"
        self.alex.post(path, {"file": "???"}, 400)
        self.alex.post(path, {"file": base64.b64encode(b"hello").decode()}, 415)
        self.alex.post(
            path, {"file": base64.b64encode(b"%PDF-not a readable file").decode()}, 422
        )
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), 5)

    def test_pdf_and_capture_share_a_bounded_queue_and_release_it_on_failure(self):
        active = threading.Event()
        queued = threading.Event()
        release = threading.Event()
        lock = threading.Lock()

        class ObservedWorker:
            def __enter__(self):
                if lock.locked():
                    queued.set()
                lock.acquire()

            def __exit__(self, *_):
                lock.release()

        def broken_ocr(*_):
            active.set()
            if not release.wait(timeout=5):
                raise AssertionError("El ensayo no liberó el OCR")
            raise store.Problem(422, "No se pudo leer la captura.")

        payload = {"file": base64.b64encode((store.FIXTURES / "billete-ferry.pdf").read_bytes()).decode()}
        with patch.object(document_work, "_worker", ObservedWorker()), patch("capture.run", side_effect=broken_ocr):
            with ThreadPoolExecutor(2) as users:
                failed = users.submit(self.alex.post, self.path + "/imports", payload, 422)
                try:
                    self.assertTrue(active.wait(3))
                    printed = users.submit(self.alex.get, self.path + "/itinerary.pdf")
                    self.assertTrue(queued.wait(3))
                    self.alex.get(self.path + "/itinerary.pdf", 503)
                    self.alex.post(self.path + "/imports", payload, 429)
                    self.assertEqual(self.alex.get("/healthz"), {"status": "ok"})
                    self.assertEqual(self.alex.get(self.path)["imports"], [])
                finally:
                    release.set()
                failed.result()
                self.assertTrue(printed.result().startswith(b"%PDF-"))
        retried = self.alex.post(self.path + "/imports", payload)
        self.assertEqual(retried["fields"]["depart"], "09:50")

    def test_assistants_read_contribute_review_and_revoke(self):
        sam = self.invite("sam")
        noa = self.invite("noa")
        endpoint = self.path + "/credentials"
        issue = lambda person, scopes: person.post(
            endpoint, {"label": "Prueba", "scopes": scopes}
        )
        reader, contributor, reviewer = (
            issue(noa, ["read"]),
            issue(self.alex, ["read", "contribute"]),
            issue(sam, ["read", "review"]),
        )
        noa.post(endpoint, {"label": "No permitido", "scopes": ["review"]}, 403)

        def rpc(key, method, params=None, status=200):
            return self.alex.request(
                "POST",
                "/mcp",
                {"id": 1, "jsonrpc": "2.0", "method": method, "params": params or {}},
                status,
                {
                    "Authorization": "Bearer " + key["token"],
                    "Accept": "application/json, text/event-stream",
                },
            )

        def call(key, name, args):
            return rpc(key, "tools/call", {"name": name, "arguments": args})["result"]

        self.assertEqual(
            rpc(reader, "initialize", {"protocolVersion": "2025-11-25"})["result"][
                "protocolVersion"
            ],
            "2025-11-25",
        )
        visible = {t["name"] for t in rpc(reader, "tools/list")["result"]["tools"]}
        self.assertEqual(visible, {"list_trips", "get_itinerary", "get_changes"})
        itinerary = call(contributor, "get_itinerary", {})["structuredContent"]
        self.assertEqual(itinerary["me"], "alex")
        for value in ["FICT-A7", "NOTA-LILA-42", "allowedMembers", reader["token"]]:
            self.assertNotIn(value, json.dumps(itinerary))
        booking = {
            "requestId": "booking-02",
            "kind": "stay",
            "date": "2027-02-06",
            "location": "Nueva estancia",
            "checkIn": "15:00",
            "travelers": ["alex", "sam"],
        }
        self.assertTrue(call(reader, "add_booking", booking)["isError"])
        saved = call(contributor, "add_booking", booking)["structuredContent"]
        self.assertEqual(
            saved, call(contributor, "add_booking", booking)["structuredContent"]
        )
        self.assertTrue(
            call(contributor, "add_booking", {**booking, "location": "Otra"})["isError"]
        )
        proposal = {
            "requestId": "time-02",
            "booking": saved["id"],
            "time": "16:30",
            "reason": "Confirmación del hotel",
        }
        change = call(contributor, "propose_time", proposal)["structuredContent"]["id"]
        self.assertEqual(
            call(contributor, "propose_time", proposal)["structuredContent"]["id"],
            change,
        )
        self.assertTrue(
            call(contributor, "approve_change", {"change": change})["isError"]
        )
        self.assertEqual(
            call(reviewer, "get_changes", {})["structuredContent"]["changes"][0]["id"],
            change,
        )
        for _ in range(2):
            self.assertEqual(
                call(reviewer, "approve_change", {"change": change})[
                    "structuredContent"
                ]["status"],
                "applied",
            )
        latest = next(
            b for b in self.alex.get(self.path)["bookings"] if b["id"] == saved["id"]
        )
        self.assertEqual(
            (latest["source"], latest["revision"], latest["checkIn"]),
            ("assistant", 1, "16:30"),
        )
        self.assertEqual(sam.get(self.path)["notices"], [change])
        self.assertEqual(
            call(reader, "get_changes", {})["structuredContent"]["changes"], []
        )
        self.assertNotIn(reviewer["token"], json.dumps(sam.get(endpoint)))
        self.alex.post(endpoint + "/" + reviewer["id"] + "/revoke")
        self.assertIn("result", rpc(reviewer, "ping"))
        sam.post(endpoint + "/" + reviewer["id"] + "/revoke")
        rpc(reviewer, "ping", status=401)

    def test_assistant_booking_link_reaches_only_its_travelers(self):
        sam, rai, noa = self.invite("sam"), self.invite("rai"), self.invite("noa")
        guest = self.browser()
        shared = "/s/" + self.alex.post(self.path + "/share")["share"]
        key = self.alex.post(self.path + "/credentials", {"label": "Enlaces", "scopes": ["read", "contribute"]})

        def rpc(method, params):
            return self.alex.request("POST", "/mcp", {"id": 1, "jsonrpc": "2.0", "method": method, "params": params},
                                     200, {"Authorization": "Bearer " + key["token"],
                                           "Accept": "application/json, text/event-stream"})["result"]

        def call(name, args):
            return rpc("tools/call", {"name": name, "arguments": args})

        schema = {t["name"]: t for t in rpc("tools/list", {})["tools"]}["add_booking"]["inputSchema"]["properties"]
        self.assertIn("url", schema)
        self.assertIn("url", schema["additionalLegs"]["items"]["properties"])
        link = "https://reservas.example.test/ferry/ENLACE-PRIVADO-61?ref=ficticia"
        leg_link = "https://reservas.example.test/tramo/ENLACE-TRAMO-62"
        leg = {"kind": "ferry", "date": "2027-02-09", "from": "Isla Prueba", "to": "Bahia Ficticia",
               "depart": "08:00", "travelers": ["alex", "rai"], "url": leg_link}
        args = {"requestId": "enlace-01", "kind": "ferry", "date": "2027-02-08", "from": "Puerto Lila",
                "to": "Isla Prueba", "depart": "10:35", "travelers": ["alex", "sam"], "url": link,
                "additionalLegs": [leg]}
        saved = call("add_booking", args)["structuredContent"]
        first, second = saved["legIds"]
        self.assertEqual(first, saved["id"])

        def links(person, ids=(first, second)):
            return {b["id"]: b.get("private", {}).get("url")
                    for b in person.get(self.path)["bookings"] if b["id"] in ids}

        # Each leg keeps its own link; only its contributor and its travelers receive it.
        self.assertEqual(links(self.alex), {first: link, second: leg_link})
        self.assertEqual(links(sam), {first: link, second: None})
        self.assertEqual(links(rai), {first: None, second: leg_link})
        self.assertEqual(links(noa), {first: None, second: None})
        self.assertEqual(call("add_booking", args)["structuredContent"], saved)
        self.assertTrue(call("add_booking", {**args, "url": link + "-otro"})["isError"])
        # A leg without a link does not inherit the first one, unlike the common locator.
        plain = {k: v for k, v in leg.items() if k != "url"}
        other = call("add_booking", {**args, "requestId": "enlace-02", "additionalLegs": [plain]})["structuredContent"]
        self.assertEqual(links(self.alex, other["legIds"]), {other["legIds"][0]: link, other["legIds"][1]: None})

        count = len(self.alex.get(self.path)["bookings"])
        for n, wrong in enumerate(("javascript:alert(1)", "data:text/plain,abc", "https://usuario:clave@example.test/",
                                   "https://reservas.example.test/a b", "https://example.test/" + "a" * 2048, 42)):
            with self.subTest(wrong=str(wrong)[:40]):
                self.assertTrue(call("add_booking", {**args, "requestId": f"malo-{n}", "url": wrong})["isError"])
                bad_leg = {**leg, "url": wrong}
                self.assertTrue(call("add_booking", {**args, "requestId": f"tramo-malo-{n}",
                                                     "additionalLegs": [bad_leg]})["isError"])
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), count)

        # The owner's own assistant does not read links back; neither do the public summary and calendar.
        summary = guest.get(shared)
        calendar = guest.get(shared + "/calendar.ics").replace(b"\r\n ", b"").replace(b"\n ", b"")
        self.assertIn(b"Isla Prueba", summary)
        self.assertIn(b"Isla Prueba", calendar)
        itinerary = json.dumps(call("get_itinerary", {})["structuredContent"]).encode()
        for body in (summary, calendar, itinerary, json.dumps(noa.get(self.path)).encode()):
            for secret in (b"ENLACE-PRIVADO-61", b"ENLACE-TRAMO-62", b"reservas.example.test"):
                self.assertNotIn(secret, body)

    def links_of(self, person, booking):
        private = next(b for b in person.get(self.path)["bookings"] if b["id"] == booking).get("private", {})
        return private.get("url"), [(link["kind"], link["url"]) for link in private.get("links", [])]

    def test_account_links_are_told_apart_by_host(self):
        for url, account in (("https://mail.google.com/mail/u/0/#inbox/1", True), ("https://outlook.live.com/mail/0/id/2", True),
                             ("https://outlook.office.com/mail/id/3", True), ("https://mail.yahoo.com/d/folders/1/4", True),
                             ("https://mail.proton.me/u/0/inbox/5", True), ("https://www.tripit.com/trip/show/id/6", True),
                             ("https://m.tripit.com/trip/7", True), ("https://www.icloud.com/mail/8", True),
                             ("https://www.icloud.com/iclouddrive/9", False), ("https://www.google.com/travel/10", False),
                             ("https://mail.google.com.example.test/11", False), ("https://evil-tripit.com/12", False),
                             ("https://reservas.example.test/mail/13", False)):
            with self.subTest(url=url):
                self.assertEqual(store.account_link(url), account)

    def test_labelled_links_reach_travelers_and_source_only_its_contributor(self):
        sam, rai, noa = self.invite("sam"), self.invite("rai"), self.invite("noa")
        endpoint = self.path + "/bookings"
        provider = "https://reservas.example.test/ferry/RESERVA-71"
        checkin = "https://reservas.example.test/check-in/CHECKIN-72"
        directions = "https://mapas.example.test/muelle/LLEGAR-73"
        mailbox = "https://mail.google.com/mail/u/0/#inbox/BUZON-74"
        base = {"kind": "ferry", "date": "2027-02-08", "from": "Puerto Lila", "to": "Isla Prueba", "depart": "10:35"}
        links = self.links_of

        # The view keeps booking, check-in, directions and source in this order, whatever the request said.
        shared = rai.post(endpoint, {**base, "travelers": ["rai", "sam"], "url": provider, "links": [
            {"kind": "source", "url": mailbox}, {"kind": "directions", "url": directions}, {"kind": "checkin", "url": checkin},
        ]})["id"]
        self.assertEqual(links(rai, shared), (provider, [("checkin", checkin), ("directions", directions), ("source", mailbox)]))
        self.assertEqual(links(sam, shared), (provider, [("checkin", checkin), ("directions", directions)]))
        for outsider in (self.alex, noa):
            self.assertEqual(links(outsider, shared), (None, []))
        # A mailbox given as the booking link becomes the source link.
        moved = rai.post(endpoint, {**base, "travelers": ["rai", "sam"], "url": mailbox})["id"]
        self.assertEqual(links(rai, moved), (None, [("source", mailbox)]))
        self.assertEqual(links(sam, moved), (None, []))
        # A pasted TripIt link reaches the same confirmation as an imported calendar.
        tripit = "https://www.tripit.com/trip/show/id/PEGADO-76"
        draft = self.path + "/pastes/" + rai.post(self.path + "/pastes", {"url": tripit})["id"]
        self.assertEqual(rai.get(draft)["fields"]["url"], tripit)
        pasted = rai.post(draft + "/confirm", {**base, "travelers": ["rai", "sam"], "url": tripit})["id"]
        self.assertEqual(links(rai, pasted), (None, [("source", tripit)]))
        self.assertEqual(links(sam, pasted), (None, []))
        # An account link saved earlier as the booking link is treated the same way.
        legacy_link = "https://www.tripit.com/trip/show/id/LEGADO-75"
        legacy = rai.post(endpoint, {**base, "travelers": ["rai", "sam"]})["id"]
        with closing(store.connect(self.db_path)) as db:
            data = json.loads(db.execute("SELECT data FROM bookings WHERE trip=? AND id=?", (self.trip_id, legacy)).fetchone()[0])
            data["private"]["url"] = legacy_link
            db.execute("UPDATE bookings SET data=? WHERE trip=? AND id=?", (json.dumps(data), self.trip_id, legacy))
            db.commit()
        self.assertEqual(links(rai, legacy), (None, [("source", legacy_link)]))
        self.assertEqual(links(sam, legacy), (None, []))

        sources = ("BUZON-74", "PEGADO-76", "LEGADO-75")
        for person, own in ((rai, True), (sam, False)):
            with zipfile.ZipFile(io.BytesIO(person.get(self.path + "/export.zip"))) as archive:
                manifest = archive.read("viaje.json").decode()
            self.assertIn("CHECKIN-72", manifest)
            for secret in sources:
                self.assertEqual(secret in manifest, own, (secret, own))
        public = "/s/" + self.alex.post(self.path + "/share")["share"]
        guest = self.browser()
        everything = sources + ("RESERVA-71", "CHECKIN-72", "LLEGAR-73")
        for body, hidden in ((guest.get(public), everything),
                             (guest.get(public + "/calendar.ics").replace(b"\r\n ", b""), everything),
                             (json.dumps(noa.get(self.path)).encode(), everything),
                             (json.dumps(self.alex.get(self.path)).encode(), everything),
                             (json.dumps(sam.get(self.path)).encode(), sources)):
            for secret in hidden:
                self.assertNotIn(secret.encode(), body)

        count = len(self.alex.get(self.path)["bookings"])
        outlook = "https://outlook.live.com/mail/0/id/OTRO-77"
        for wrong in ({"links": provider}, {"links": [provider]}, {"links": [{"kind": "seguro", "url": checkin}]},
                      {"links": [{"kind": "checkin"}]}, {"links": [{"kind": "checkin", "url": ""}]},
                      {"links": [{"kind": "checkin", "url": checkin, "label": "Otro"}]},
                      {"links": [{"kind": "checkin", "url": "javascript:alert(1)"}]},
                      {"links": [{"kind": "checkin", "url": checkin}, {"kind": "checkin", "url": directions}]},
                      {"links": [{"kind": kind, "url": checkin} for kind in (*store.LINK_KINDS, "checkin")]},
                      {"url": provider, "links": [{"kind": "booking", "url": checkin}]},
                      {"url": mailbox, "links": [{"kind": "source", "url": outlook}]},
                      {"links": [{"kind": "checkin", "url": mailbox}, {"kind": "directions", "url": outlook}]}):
            with self.subTest(wrong=wrong):
                rai.post(endpoint, {**base, "travelers": ["rai"], **wrong}, 400)
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), count)
        same = rai.post(endpoint, {**base, "travelers": ["rai"], "url": provider, "links": [{"kind": "booking", "url": provider}]})
        self.assertEqual(links(rai, same["id"]), (provider, []))

    def test_assistant_labelled_links_and_source_notice(self):
        sam, rai = self.invite("sam"), self.invite("rai")
        key = rai.post(self.path + "/credentials", {"label": "Enlaces", "scopes": ["read", "contribute"]})
        checkin = "https://reservas.example.test/check-in/CHECKIN-81"
        directions = "https://mapas.example.test/muelle/LLEGAR-82"
        mailbox = "https://outlook.office.com/mail/id/BUZON-83"
        base = {"kind": "ferry", "date": "2027-02-08", "from": "Puerto Lila", "to": "Isla Prueba", "depart": "10:35"}

        def rpc(method, params):
            return rai.request("POST", "/mcp", {"id": 1, "jsonrpc": "2.0", "method": method, "params": params}, 200,
                               {"Authorization": "Bearer " + key["token"], "Accept": "application/json, text/event-stream"})["result"]

        def call(name, args):
            return rpc("tools/call", {"name": name, "arguments": args})

        schema = {t["name"]: t for t in rpc("tools/list", {})["tools"]}["add_booking"]["inputSchema"]["properties"]
        self.assertEqual(schema["links"]["items"]["properties"]["kind"]["enum"], list(store.LINK_KINDS))
        self.assertIn("links", schema["additionalLegs"]["items"]["properties"])
        leg = {"kind": "ferry", "date": "2027-02-09", "from": "Isla Prueba", "to": "Bahia Ficticia", "depart": "08:00",
               "travelers": ["rai"], "links": [{"kind": "directions", "url": directions}]}
        args = {"requestId": "enlaces-01", **base, "travelers": ["rai", "sam"], "url": mailbox,
                "links": [{"kind": "checkin", "url": checkin}], "additionalLegs": [leg]}
        saved = call("add_booking", args)["structuredContent"]
        self.assertEqual(saved["sourceLinks"], 1)
        self.assertEqual(call("add_booking", args)["structuredContent"], saved)
        first, second = saved["legIds"]
        self.assertEqual(self.links_of(rai, first), (None, [("checkin", checkin), ("source", mailbox)]))
        self.assertEqual(self.links_of(sam, first), (None, [("checkin", checkin)]))
        self.assertEqual(self.links_of(rai, second), (None, [("directions", directions)]))
        plain = call("add_booking", {"requestId": "enlaces-02", **base, "travelers": ["rai"], "url": checkin})["structuredContent"]
        self.assertNotIn("sourceLinks", plain)
        for n, wrong in enumerate(([{"kind": "seguro", "url": checkin}], [{"kind": "checkin"}], "texto",
                                   [{"kind": "checkin", "url": 7}], [{"kind": "checkin", "url": checkin, "label": "x"}],
                                   [{"kind": "checkin", "url": checkin}] * 5)):
            with self.subTest(wrong=wrong):
                self.assertTrue(call("add_booking", {"requestId": f"malo-{n}", **base, "travelers": ["rai"], "links": wrong})["isError"])
                self.assertTrue(call("add_booking", {"requestId": f"tramo-malo-{n}", **base, "travelers": ["rai"],
                                                     "additionalLegs": [{**leg, "links": wrong}]})["isError"])
        itinerary = json.dumps(call("get_itinerary", {})["structuredContent"])
        for secret in ("CHECKIN-81", "LLEGAR-82", "BUZON-83"):
            self.assertNotIn(secret, itinerary)

    def test_tripit_calendar_link_is_kept_as_its_contributors_source(self):
        sam = self.invite("sam")
        link = "https://www.tripit.com/trip/show/id/TRIPIT-91"
        text = "\r\n".join(("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:item-enlace@tripit.com",
                            "DTSTART:20270206T154500Z", "DTEND:20270206T203500Z", "SUMMARY:TP204 NRT to CEB",
                            r"DESCRIPTION:[Flight] NRT to CEB\nConfirmation code: FICT-ENLACE", "URL:" + link,
                            "END:VEVENT", "END:VCALENDAR"))
        entry, = sam.post(self.path + "/migrations", {"format": "ics", "text": text})["entries"]
        draft = self.path + "/pastes/" + entry["id"]
        fields = sam.get(draft)["fields"]
        self.assertEqual(fields["url"], link)
        saved = sam.post(draft + "/confirm", {**fields, "travelers": ["sam", "alex"]})["id"]
        self.assertEqual(self.links_of(sam, saved), (None, [("source", link)]))
        self.assertEqual(self.links_of(self.alex, saved), (None, []))

    def email(self, subject, body, filename=None, *, identifier=None):
        message = EmailMessage()
        message["From"] = "reservas@aerolinea.example"
        message["To"] = "viajero@example.org"
        message["Subject"] = subject
        if identifier:
            message["Message-ID"] = identifier
        message.set_content(body)
        if filename:
            message.add_attachment(
                (store.FIXTURES / filename).read_bytes(),
                maintype="application",
                subtype="pdf",
                filename=filename,
            )
        return message

    def upload_mail(self, message, person=None, path=None):
        return (person or self.alex).post(
            (path or self.path) + "/mail/import",
            {"file": base64.b64encode(message.as_bytes()).decode()},
        )

    def test_mail_replay_permissions_and_two_recipients(self):
        sam = self.invite("sam")
        noa = self.invite("noa")
        inbox = self.path + "/mail"
        original = self.alex.get(self.path)
        shared = "/s/" + self.alex.post(self.path + "/share")["share"]
        for i, m in enumerate(store.REPLAY["messages"]):
            message = self.email(
                m["subject"],
                m["body"] + "\nMARCADOR-CORREO-PRIVADO",
                next(iter(m.get("attachments", [])), None),
            )
            r = self.upload_mail(message)
            self.assertEqual(
                r["state"], ["duplicate", "offer", "proposal", "conflict"][i]
            )
            message["Received"] = "by relay.example"
            self.assertEqual(r["id"], self.upload_mail(message)["id"])
            other = self.upload_mail(message, sam)
            self.assertNotEqual(r["id"], other["id"])
            self.assertEqual(r["change_id"], other["change_id"])
            sam.get(inbox + "/" + r["id"], 404)
            if i == 0:
                self.assertEqual(
                    self.alex.get(inbox + "/" + r["id"] + "/files/0"),
                    (store.FIXTURES / "billete-vuelo.pdf").read_bytes(),
                )
                sam.get(inbox + "/" + r["id"] + "/files/0", 404)
            if i in (0, 1):
                self.assertEqual(
                    self.alex.get(self.path)["bookings"], original["bookings"]
                )
                self.assertEqual(self.alex.get(self.path)["notices"], [])
            if i == 2:
                with ThreadPoolExecutor(2) as pool:
                    self.assertEqual(
                        list(
                            pool.map(
                                lambda person, path=self.path + "/changes/" + r["change_id"] + "/approve": (
                                    person.post(path)
                                ),
                                [self.alex, sam],
                            )
                        ),
                        [{}, {}],
                    )
                self.assertEqual(
                    self.alex.get(inbox + "/" + r["id"])["state"], "applied"
                )
        final = self.alex.get(self.path)
        self.assertEqual(len(final["changes"]), 4)
        self.assertEqual(len(final["notices"]), 1)
        self.assertEqual(
            [
                (b["depart"], b["revision"])
                for b in final["bookings"]
                if b["kind"] == "flight"
            ],
            [("13:00", 1), ("15:40", 0)],
        )
        self.assertNotIn("MARCADOR-CORREO-PRIVADO", json.dumps(sam.get(self.path)))
        self.assertNotIn(b"MARCADOR-CORREO-PRIVADO", noa.get(shared + "/calendar.ics"))
        noa.get(inbox, 403)
        noa.post(inbox + "/import", {"file": ""}, 403)

    def test_price_and_seat_alerts_stay_in_the_personal_inbox(self):
        sam = self.invite("sam")
        inbox = self.path + "/mail"
        original = self.alex.get(self.path)
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        calendar = self.alex.get(share + "/calendar.ics")
        price = self.email("Cambio de tarifa", "Localizador: FICT-A7\nNueva salida: 13:00\n89 EUR", "billete-vuelo.pdf")
        data = {"file": base64.b64encode(price.as_bytes()).decode(), "alert": "price-alert"}
        seat = self.email("Fwd: [TripPanel asiento] Ventanilla disponible", "FICT-A7 · asiento 14A")
        with patch.object(inbound, "reconcile_mail", side_effect=AssertionError("Una alerta entró en reconciliación")):
            with ThreadPoolExecutor(2) as pool:
                first, repeat = pool.map(lambda _: self.alex.post(inbox + "/import", data), range(2))
            self.assertEqual(first, repeat)
            second = self.upload_mail(seat)
        for entry, state in ((first, "price-alert"), (second, "seat-alert")):
            self.assertEqual((entry["state"], entry["booking"], entry["change_id"]), (state, None, None))
            path = inbox + "/" + entry["id"]
            sam.get(path, 404)
            self.alex.post(path + "/link", {"booking": "flight-a"}, 409)
            self.alex.post(path + "/confirm", {}, 409)
            self.alex.get(path + "/draft", 409)
        self.assertEqual(self.alex.get(inbox + "/" + first["id"] + "/files/0"),
                         (store.FIXTURES / "billete-vuelo.pdf").read_bytes())
        sam.get(inbox + "/" + first["id"] + "/files/0", 404)
        self.assertEqual(sam.get(inbox)["receipts"], [])
        self.assertEqual(len(self.alex.get(inbox)["receipts"]), 2)
        view = self.alex.get(self.path)
        for key in ("bookings", "changes", "notices"):
            self.assertEqual(view[key], original[key])
        self.assertEqual(self.alex.get(share + "/calendar.ics"), calendar)
        self.alex.post(inbox + "/import", {**data, "alert": "seat-alert"}, 409)
        self.alex.post(inbox + "/import", {**data, "alert": ["price-alert"]}, 400)
        path = inbox + "/" + first["id"]
        self.alex.post(path + "/discard")
        self.alex.post(path + "/discard")
        deleted = self.alex.post(inbox + "/import", data)
        self.assertEqual((deleted["state"], deleted["body"], deleted["files"]), ("discarded", "", []))

    def test_alert_marker_on_forwarded_attachment_and_preexisting_receipt(self):
        inbox = self.path + "/mail"
        message = self.email("Mi tarifa", "Precio personal 89 EUR")
        prior = self.upload_mail(message)
        self.assertEqual(prior["state"], "review")
        wrapper = self.email("RV: [TripPanel precio] Seguimiento", "Correo adjunto")
        wrapper.add_attachment(message)
        alert = self.upload_mail(wrapper)
        self.assertEqual((alert["id"], alert["state"]), (prior["id"], "price-alert"))
        self.assertEqual(self.upload_mail(message), alert)
        self.assertEqual(len(self.alex.get(inbox)["receipts"]), 1)
        notice = self.email("Reprogramación confirmada", "Localizador: FICT-A7\nNueva salida: 13:00")
        linked = self.upload_mail(notice)
        self.assertIsNotNone(linked["change_id"])
        self.alex.post(inbox + "/import", {"file": base64.b64encode(notice.as_bytes()).decode(),
                                          "alert": "price-alert"}, 409)
        self.assertEqual(self.upload_mail(notice)["change_id"], linked["change_id"])

    def test_mail_review_large_cmyk_jpeg_preserves_original(self):
        from PIL import Image

        ticket = subprocess.check_output([
            "pdftoppm", "-singlefile", "-scale-to-x", "1500", "-scale-to-y", "1000",
            "-png", str(store.FIXTURES / "billete-ferry.pdf"),
        ])
        encoded = io.BytesIO()
        with Image.open(io.BytesIO(ticket)) as preview:
            preview.resize((6000, 4000)).convert("CMYK").save(encoded, format="JPEG", quality=80)
        original = encoded.getvalue()
        message = self.email("Mi billete de ferry", "Adjuntamos el billete.")
        message.add_attachment(original, maintype="image", subtype="jpeg", filename="billete.jpg")
        receipt = self.upload_mail(message)
        source = self.path + "/mail/" + receipt["id"]

        fields = self.alex.get(source + "/draft?file=0")["fields"]
        self.assertEqual((fields["kind"], fields["depart"]), ("ferry", "09:50"))
        self.assertEqual(self.alex.get(source + "/files/0"), original)

    def test_mail_review_attachments_manual_link_and_discard(self):
        path = (
            "/api/trips/"
            + self.alex.post(
                "/api/trips",
                {
                    "name": "Ana",
                    "title": "Mi viaje",
                    "date": "2027-02-06",
                    "timezone": "Asia/Manila",
                },
            )["id"]
        )
        me = self.alex.get(path)["me"]
        msg = self.email("Mi billete", "Billete de ferry", "billete-ferry.pdf")
        r = self.upload_mail(msg, path=path)
        source = path + "/mail/" + r["id"]
        self.assertEqual(r["state"], "review")
        draft = self.alex.get(source + "/draft?file=0")
        self.assertEqual(
            (draft["fields"]["kind"], draft["fields"]["depart"]), ("ferry", "09:50")
        )
        data = {
            **draft["fields"],
            "to": "Cebú corregido",
            "travelers": [me],
            "fileIndex": "0",
        }
        with ThreadPoolExecutor(2) as pool:
            ids = list(
                pool.map(
                    lambda _: self.alex.post(source + "/confirm", data)["id"], range(2)
                )
            )
        self.assertEqual(ids[0], ids[1])
        (booking,) = self.alex.get(path)["bookings"]
        self.assertEqual(
            (booking["to"], booking["source"], booking["contributor"]),
            ("Cebú corregido", "email", me),
        )
        self.assertEqual(
            self.alex.get(path + "/documents/" + ids[0]),
            (store.FIXTURES / "billete-ferry.pdf").read_bytes(),
        )
        self.assertEqual(self.upload_mail(msg, path=path)["state"], "booked")
        unknown = self.email("Duda", "Consulta en ventanilla a las 09:40")
        r = self.upload_mail(unknown, path=path)
        linked = self.alex.post(
            path + "/mail/" + r["id"] + "/link", {"booking": ids[0]}
        )
        self.assertEqual((linked["state"], linked["booking"]), ("conflict", ids[0]))
        self.assertEqual(
            linked,
            self.alex.post(path + "/mail/" + r["id"] + "/link", {"booking": ids[0]}),
        )
        msg = self.email("Descartar", "Marca privada")
        r = self.upload_mail(msg, path=path)
        self.alex.post(path + "/mail/" + r["id"] + "/discard")
        retried = self.upload_mail(msg, path=path)
        self.assertEqual(
            (retried["state"], retried["body"], retried["files"]), ("discarded", "", [])
        )
        self.alex.post(path + "/mail/import", {"file": "AAAA"}, 422)
        self.alex.post(path + "/mail/import", {"file": "$"}, 400)

    @patch.dict(os.environ, {"TRIPPANEL_MAIL_DOMAIN": "entradas.example"})
    def test_mail_mta_verification_revocation_and_rule(self):
        inbox = self.path + "/mail"
        alias = self.alex.post(inbox + "/address", {"enabled": True})["address"]
        self.assertRegex(alias, r"^tp-[a-f0-9]{40}@entradas\.example$")
        args = [
            sys.executable,
            str(store.ROOT / "inbound.py"),
            "--db",
            str(self.db_path),
            "--recipient",
            alias,
            "--verified-sender",
            "reservas@aerolinea.example",
        ]

        def deliver(msg, code=0):
            result = subprocess.run(
                args, input=msg.as_bytes(), capture_output=True, timeout=5, check=False
            )
            self.assertEqual(result.returncode, code, result.stderr)

        body = (
            "Localizador: FICT-A7\nFecha: 2027-02-06\nVuelo anterior: TPF204\nSalida anterior: 15:40\n"
            "Nueva salida: 13:00\nNuevo vuelo: TPF202\nCierre de equipaje: 12:15"
        )
        rule = self.path + "/mail-rule/flight-a"
        self.invite("rai").post(rule, {"sender": "reservas@aerolinea.example"}, 403)
        self.alex.post(rule, {"sender": "reservas@aerolinea.example"})
        marked = self.email("[TripPanel precio] Tarifa disponible", body)
        deliver(marked)
        deliver(marked)
        alert, = self.alex.get(inbox)["receipts"]
        self.assertEqual(alert["state"], "price-alert")
        self.assertEqual(self.alex.get(self.path)["changes"], [])
        forged = self.email("Reprogramación confirmada", body.replace("13:00", "13:15"))
        forged["Authentication-Results"] = "mx.example; dkim=pass"
        r = self.upload_mail(forged)
        self.assertEqual((r["state"], r["verified"]), ("proposal", 0))
        stale = self.email("Reprogramación confirmada", body.replace("15:40", "15:41"))
        deliver(stale)
        self.assertEqual(self.alex.get(inbox)["receipts"][0]["state"], "conflict")
        forwarded = self.email("RV: Reprogramación confirmada", body)
        deliver(forwarded)
        self.assertEqual(self.alex.get(inbox)["receipts"][0]["state"], "proposal")
        msg = self.email(
            "Reprogramación confirmada", body, identifier="<aviso@aerolinea.example>"
        )
        deliver(msg)
        deliver(msg)
        current = self.alex.get(self.path)
        self.assertEqual(
            (current["bookings"][0]["depart"], current["bookings"][0]["revision"]),
            ("13:00", 1),
        )
        self.assertTrue(current["changes"][0]["automatic"])
        self.assertEqual(len(current["notices"]), 1)
        self.assertEqual(self.alex.get(inbox)["receipts"][0]["state"], "automatic")
        revised = self.email(
            "Reprogramación confirmada",
            body.replace("13:00", "14:00"),
            identifier="<aviso@aerolinea.example>",
        )
        deliver(revised)
        self.assertEqual(self.alex.get(inbox)["receipts"][0]["state"], "conflict")
        self.alex.post(inbox + "/address", {"enabled": False})
        deliver(msg, os.EX_NOUSER)
        self.assertIsNone(self.alex.get(inbox)["address"])

    def test_map_endpoint_scope_conflicts_and_optional_offline_export(self):
        sam = self.invite("sam")
        noa = self.invite("noa")
        luz = self.invite("luz")
        path = self.path + "/bookings/flight-a/place"
        shared = "/s/" + self.alex.post(self.path + "/share")["share"]
        calendar = noa.get(shared + "/calendar.ics")
        initial = self.alex.get(self.path)
        self.assertIn("flight-a", initial["places"])
        self.assertNotIn("flight-b", initial["places"])
        self.assertNotIn("flight-a", luz.get(self.path)["places"])
        edit = {"slot": "from", "version": 0, "lat": 20.123456, "lon": -170.234567}
        self.assertEqual(self.alex.post(path, edit), {"version": 1})
        self.assertEqual(sam.post(path, edit), {"version": 1})
        sam.post(path, {**edit, "lon": -166}, 409)
        sam.post(path, {**edit, "lat": 91, "version": 1}, 400)
        sam.post(path, {**edit, "lon": None, "version": 1}, 400)
        noa.post(path, edit, 403)
        luz.post(path, edit, 404)
        edit_display = sam.get(self.path)["places"]["flight-a"]["from"]
        self.assertEqual(
            edit_display, {"lat": 20.123456, "lon": -170.234567, "version": 1}
        )
        self.assertEqual(sam.get(self.path)["bookings"][0]["revision"], 0)
        self.assertEqual(noa.get(shared + "/calendar.ics"), calendar)
        for view in (
            noa.get(shared),
            noa.get(self.path + "/offline?map=1"),
            sam.get(self.path + "/offline"),
        ):
            self.assertNotIn(b"20.123456", view)
            self.assertNotIn(b'id="map-land"', view)
        exported = sam.get(self.path + "/offline?map=1")
        self.assertIn(b"20.123456", exported)
        self.assertIn(b'id="map-land"', exported)
        self.assertNotIn(b"NOTA-LILA-42", exported)
        sam.post(path, {"slot": "from", "version": 1, "lat": None, "lon": None})
        self.assertEqual(
            self.alex.get(self.path)["places"]["flight-a"]["from"],
            {"lat": None, "lon": None, "version": 2},
        )

    def test_connection_estimate_follows_only_its_travelers_and_current_deadline(self):
        sam, luz, noa = (self.invite(person) for person in ("sam", "luz", "noa"))
        endpoint = self.path + "/connection-estimate"
        data = {"arriving": "ferry-a", "departing": "flight-a", "minimum": 20,
                "maximum": 35, "source": "map", "version": 0}
        initial = self.alex.get(self.path)["connections"]
        self.assertEqual(len(initial), 1)
        self.assertIsNone(initial[0]["minimum"])
        self.assertEqual(initial[0]["gross"], 185)
        self.assertEqual(luz.get(self.path)["connections"], [])
        luz.post(endpoint, data, 404)
        noa.post(endpoint, data, 403)
        self.alex.post(endpoint, {**data, "departing": "flight-b"}, 404)
        for wrong in ({"minimum": True}, {"maximum": 8}, {"maximum": 1441}, {"source": "guess"}):
            self.alex.post(endpoint, {**data, **wrong}, 400)
        self.assertEqual(self.alex.post(endpoint, data), {"version": 1})
        self.assertEqual(sam.post(endpoint, data), {"version": 1})
        sam.post(endpoint, {**data, "maximum": 40}, 409)
        self.assertEqual(sam.get(self.path)["connections"][0]["margin"], "Margen estimado de 150 a 165 min")
        for message in ("m01", "m02", "m03"):
            self.alex.post(self.path + "/replay/" + message)
        self.alex.post(self.path + "/changes/m03/approve")
        c = sam.get(self.path)["connections"][0]
        self.assertEqual((c["gross"], c["margin"]), (25, "Margen estimado de -10 a 5 min"))
        self.assertIn(c["margin"].encode(), sam.get(self.path + "/offline"))
        self.assertNotIn(b"Margen estimado", luz.get(self.path + "/offline"))
        link = "/s/" + self.alex.post(self.path + "/share")["share"]
        guest = self.browser()
        self.assertNotIn(b"Margen estimado", guest.get(link))
        calendar = guest.get(link + "/calendar.ics")
        self.assertEqual(sam.post(endpoint, {**data, "version": 1, "clear": True}), {"version": 2})
        self.alex.post(endpoint, data, 409)
        self.assertIsNone(self.alex.get(self.path)["connections"][0]["maximum"])
        self.assertEqual(guest.get(link + "/calendar.ics"), calendar)

    def test_itinerary_pdf_respects_scope_permissions_and_current_schedule(self):
        noa = self.invite("noa")
        for message in ("m01", "m02", "m03"):
            self.alex.post(self.path + "/replay/" + message)
        self.alex.post(self.path + "/changes/m03/approve")
        endpoint = self.path + "/itinerary.pdf"

        def pdf_text(browser, query=""):
            document = browser.get(endpoint + query)
            self.assertTrue(document.startswith(b"%PDF-"))
            return subprocess.run(
                ["pdftotext", "-layout", "-", "-"], input=document, capture_output=True, check=True
            ).stdout.decode()

        group = pdf_text(self.alex)
        for value in ("Filipinas", "Todo el grupo", "Asia/Manila", "13:00", "15:40", "12:15"):
            self.assertIn(value, group)
        for private in ("FICT-A7", "NOTA-LILA-42", "FICT-B9"):
            self.assertNotIn(private, group)
        personal = pdf_text(self.alex, "?scope=mine&private=1")
        for value in ("Para Alex", "25 min de margen bruto", "FICT-A7", "NOTA-LILA-42"):
            self.assertIn(value, personal)
        for value in ("15:40", "FICT-B9"):
            self.assertNotIn(value, personal)
        reader = pdf_text(noa, "?private=1")
        self.assertIn("15:40", reader)
        for private in ("FICT-A7", "FICT-B9", "NOTA-LILA-42"):
            self.assertNotIn(private, reader)
        self.assertIn("No hay reservas", pdf_text(noa, "?scope=mine"))
        self.alex.get(endpoint + "?scope=other", 400)
        self.browser().get(endpoint, 404)
        share = self.alex.post(self.path + "/share")["share"]
        self.browser().get("/s/" + share + "/itinerary.pdf", 404)

    def test_itinerary_pdf_paginated_international_stops(self):
        for number in range(1, 19):
            day = f"2027-03-{number:02d}"
            self.alex.post(self.path + "/bookings", {
                "kind": "ferry", "from": f"Puerto {number:02d}", "to": "東京 <Mar & Sol>",
                "date": day, "depart": "23:50", "arrive": "01:30", "arriveDate": f"2027-03-{number + 1:02d}",
                "travelers": ["alex"], "note": "Puerto " * 110,
            })
        document = self.alex.get(self.path + "/itinerary.pdf?scope=mine&private=1")
        output = subprocess.run(["pdftotext", "-layout", "-", "-"], input=document, capture_output=True, check=True)
        text = output.stdout.decode()
        pages = [page for page in text.split("\f") if page.strip()]
        self.assertGreater(len(pages), 1)
        for index, page in enumerate(pages, 1):
            self.assertIn(f"{index} / {len(pages)}", page)
        self.assertIn("東京", text)
        self.assertIn("<Mar & Sol>", text)
        for number in range(1, 19):
            self.assertIn(f"Puerto {number:02d}", text)
        self.assertIn("Llegada 01:30 · 19/03/2027", pages[-1])

    def test_costs_exact_amounts_refunds_and_concurrent_edits(self):
        base = self.path + "/costs/"
        def entry(amount, currency="EUR", **extra):
            return {"name": "Coste", "day": "2027-02-06", "currency": currency,
                    "amount": amount, "shared": False, "version": 0, **extra}

        for n, (amount, code) in enumerate((("0,10", "EUR"), ("0.20", "eur"), ("-0.05", "EUR"),
                                             ("99999999999999.99", "PHP"), ("0.01", "PHP"),
                                             ("4.001", "KWD"), ("-1.000", "KWD"),
                                             ("1499", "JPY"), ("0.0001", "CLF"))):
            self.alex.post(base + f"coste-de-prueba-{n:02}", entry(amount, code))
        report = self.alex.get(self.path)["costs"]
        self.assertEqual(report["totals"], {"personal": {"EUR": "0.25", "PHP": "100000000000000.00",
                                                         "KWD": "3.001", "JPY": "1499", "CLF": "0.0001"}, "shared": {}})
        self.assertEqual(report["entries"][0]["amount"], "0.10")
        key = "coste-de-prueba-00"
        self.assertEqual(self.alex.post(base + key, entry("0.10")), {"version": 1})
        for invalid in (entry("0.001"), entry("10.9", "JPY"), entry("1", "ZZZ"), entry("1", "XXX"),
                        entry("1e4"), entry("1,20.00"), entry(7.5), entry("1", day="hoy"),
                        entry("1", shared="true")):
            self.alex.post(base + "otro-coste-invalido", invalid, 400)
        self.alex.post(base + "otro-coste-invalido", entry("1", booking="de-otro-viaje"), 404)
        barrier = threading.Barrier(2)
        def edit(amount):
            with closing(http.client.HTTPConnection("127.0.0.1", self.alex.port, timeout=8)) as conn:
                barrier.wait(timeout=3)
                conn.request("POST", base + key, json.dumps(entry(amount, version=1)),
                             {"Content-Type": "application/json", "Cookie": self.alex.cookie})
                return conn.getresponse().status
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(edit, ("1.00", "2.00")))
        self.assertCountEqual(results, [200, 409])
        self.alex.post(base + key + "/remove", {"version": 1}, 409)
        self.alex.post(base + key + "/remove", {"version": 2})
        self.alex.post(base + key + "/remove", {"version": 2})
        self.alex.post(base + key, entry("2.00"), 409)

    def test_cost_visibility_and_optional_portable_exports(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        base = self.path + "/costs/"
        key = "reserva-del-ferry"
        item = {"name": "Tarifa <ferry>", "day": "2027-02-06", "booking": "ferry-a", "currency": "PHP",
                "amount": "1250.25", "shared": True, "version": 0}
        self.alex.post(base + key, item)
        personal = {**item, "shared": False, "name": "Recuerdo personal", "currency": "EUR", "amount": "9.80"}
        self.alex.post(base + "recuerdo-privado", personal)
        shared = self.alex.get(self.path)["costs"]["totals"]["shared"]
        self.assertEqual(shared, {"PHP": "1250.25"})
        for member in (sam, noa):
            result = member.get(self.path)["costs"]
            self.assertEqual([r["id"] for r in result["entries"]], [key])
            self.assertEqual(result["totals"], {"shared": shared, "personal": {}})
        sam.post(base + key, {**item, "name": "Modificado", "version": 1}, 404)
        noa.post(base + "recuerdo-privado", personal, 403)
        self.browser().get(self.path + "/export.zip?costs=all", 404)
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        for public in (share, share + "/calendar.ics"):
            public_data = self.browser().get(public + "?costs=all")
            for private_text in (b"1250.25", b"Tarifa", b"Recuerdo personal"):
                self.assertNotIn(private_text, public_data)

        def exported(member, scope=""):
            with zipfile.ZipFile(io.BytesIO(member.get(self.path + "/export.zip" + scope))) as archive:
                return json.loads(archive.read("viaje.json"))
        self.assertNotIn("costs", exported(self.alex))
        self.assertNotIn(b"Costes del viaje", self.alex.get(self.path + "/offline"))
        for scope, ids in (("all", [key, "recuerdo-privado"]), ("shared", [key]), ("personal", ["recuerdo-privado"])):
            rows = exported(self.alex, "?costs=" + scope)["costs"]["entries"]
            self.assertEqual([r["id"] for r in rows], ids)
        self.assertEqual(exported(noa, "?costs=personal")["costs"]["entries"], [])
        html = noa.get(self.path + "/offline?costs=all")
        self.assertIn(b"Tarifa &lt;ferry&gt;", html)
        self.assertNotIn(b"Recuerdo personal", html)
        self.alex.get(self.path + "/offline?costs=all&costs=shared", 400)
        self.alex.post(base + key, {**item, "shared": False, "version": 1})
        self.assertEqual(noa.get(self.path)["costs"]["entries"], [])
        self.assertEqual(self.alex.get(self.path)["costs"]["totals"]["personal"], {"PHP": "1250.25", "EUR": "9.80"})

    def test_personal_and_assigned_preparations_permissions_and_exports(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        share = "/s/" + self.alex.post(self.path + "/share")["share"]
        calendar = self.browser().get(share + "/calendar.ics")
        base = self.path + "/checklist/"
        task, pack = "reservar-traslado", "medicina-personal"
        shared = {"kind": "task", "name": "Llamar al muelle", "shared": True, "assignee": "sam",
                  "day": "2027-02-05", "version": 0}
        private = {"kind": "packing", "name": "Bolsa <privada>", "shared": False, "version": 0}
        self.assertEqual(self.alex.post(base + task, shared), self.alex.post(base + task, shared))
        self.alex.post(base + pack, private)
        self.assertEqual([i["id"] for i in noa.get(self.path)["checklist"]], [task])
        own = self.alex.get(self.path)["checklist"]
        self.assertEqual({i["assignee"] for i in own}, {"alex", "sam"})
        sam.post(base + pack + "/status", {"done": True, "version": 1}, 404)
        sam.post(base + task, {**shared, "name": "Otro nombre", "version": 1}, 404)
        noa.post(base + task + "/status", {"done": True, "version": 1}, 403)
        for invalid in ({"kind": "unknown"}, {"day": "ayer"}, {"assignee": "ajeno"}, {"shared": "sí"}):
            self.alex.post(base + "otro-preparativo", {**shared, **invalid}, 400)
        with ThreadPoolExecutor(2) as pool:
            responses = list(pool.map(lambda actor: actor.post(base + task + "/status", {"done": True, "version": 1}), (sam, self.alex)))
        self.assertEqual({r["status"] for r in responses}, {"applied", "unchanged"})
        self.assertEqual([r["version"] for r in responses], [2, 2])
        self.alex.post(base + task + "/remove", {"version": 1}, 409)
        self.assertIn(b"Bolsa &lt;privada&gt;", self.alex.get(self.path + "/offline"))
        reader_copy = noa.get(self.path + "/offline")
        self.assertIn(b"Llamar al muelle", reader_copy)
        self.assertNotIn(b"privada&gt;", reader_copy)
        self.assertNotIn(b"save-checklist", reader_copy)
        with zipfile.ZipFile(io.BytesIO(noa.get(self.path + "/export.zip"))) as archive:
            self.assertEqual([i["id"] for i in json.loads(archive.read("viaje.json"))["checklist"]], [task])
        self.assertNotIn(b"Llamar al muelle", self.browser().get(share))
        self.assertEqual(calendar, self.browser().get(share + "/calendar.ics"))
        self.browser().post(base + task + "/status", {"done": False, "version": 2}, 404)
        self.alex.post(base + task + "/remove", {"version": 2})
        self.alex.post(base + task + "/remove", {"version": 2})
        self.alex.post(base + task, shared, 409)
        self.assertEqual(noa.get(self.path)["checklist"], [])

    def test_offline_preparations_merge_conflicts_retries_and_atomic_validation(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        base = self.path + "/checklist/"
        keys = ["preparativo-prueba-" + str(i) for i in range(4)]
        entry = {"kind": "packing", "name": "Linterna", "shared": True, "version": 0}
        for key in keys:
            self.alex.post(base + key, entry)
        self.alex.post(base + keys[1], {**entry, "name": "Dos linternas", "version": 1})
        self.alex.post(base + keys[2] + "/status", {"done": True, "version": 1})
        self.alex.post(base + keys[3], {**entry, "name": "Privado", "shared": False, "version": 1})
        items = [{"id": key, "done": True, "version": 1} for key in keys]
        batch = {"format": "trippanel-checklist-v1", "trip": self.trip_id, "member": "sam", "items": items}
        for invalid in ({"trip": "otro"}, {"member": "alex"}, {"items": [items[0], items[0]]},
                        {"items": [items[0], {**items[1], "version": "inválida"}]}):
            sam.post(base + "reconcile", {**batch, **invalid}, 400)
        noa.post(base + "reconcile", {**batch, "member": "noa"}, 403)
        preview = sam.post(base + "review", batch)["items"]
        self.assertEqual([r["status"] for r in preview], ["pending", "conflict", "unchanged", "unavailable"])
        self.assertFalse(next(i["done"] for i in sam.get(self.path)["checklist"] if i["id"] == keys[0]))
        outcomes = sam.post(base + "reconcile", batch)["items"]
        self.assertEqual([r["status"] for r in outcomes], ["applied", "conflict", "unchanged", "unavailable"])
        self.assertEqual(sam.post(base + "reconcile", batch)["items"][0]["status"], "unchanged")
        result = {i["id"]: i for i in self.alex.get(self.path)["checklist"]}
        self.assertEqual([result[key]["done"] for key in keys], [True, False, True, False])
        self.assertEqual(result[keys[0]]["version"], 2)

    def test_portable_export_preserves_authorized_data_and_selected_originals(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        share = self.alex.post(self.path + "/share")["share"]
        private_idea = {"day": "2027-02-07", "name": "Paseo privado", "note": "Nota de Alex",
                        "lat": 10.25, "lon": 123.85, "version": 0, "shared": False}
        self.alex.post(self.path + "/ideas/escapada-sabado-2027", private_idea)
        for message in ("m01", "m02", "m03"):
            self.alex.post(self.path + "/replay/" + message)
        self.alex.post(self.path + "/changes/m03/approve")
        folder = self.path + "/offline.zip"
        with zipfile.ZipFile(io.BytesIO(sam.get(folder + "?doc=ferry-a&doc=ferry-a"))) as archive:
            self.assertCountEqual(archive.namelist(), ["viaje.html", "adjuntos/0001.pdf"])
            self.assertEqual(archive.read("adjuntos/0001.pdf"), sam.get(self.path + "/documents/ferry-a"))
            agenda = archive.read("viaje.html")
            self.assertIn(b"13:00", agenda)
            self.assertIn(b"Actualizado el", agenda)
            self.assertIn(b' data-file="adjuntos/0001.pdf">adjuntos/0001.pdf</a>', agenda)
            for private in (b"data:application/pdf", b"Paseo privado", b"FICT-A7"):
                self.assertNotIn(private, agenda)
        with zipfile.ZipFile(io.BytesIO(noa.get(folder))) as archive:
            self.assertEqual(archive.namelist(), ["viaje.html"])
        noa.get(folder + "?doc=ferry-a&doc=flight-a", 404)
        self.browser().get("/s/" + share + "/offline.zip", 404)
        endpoint = self.path + "/export.zip"
        raw = self.alex.get(endpoint + "?doc=ferry-a&doc=ferry-a&map=1")
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            manifest = json.loads(archive.read("viaje.json"))
            self.assertNotIn(share, json.dumps(manifest))
            self.assertEqual(manifest["schemaVersion"], 1)
            self.assertEqual(manifest["trip"]["id"], self.trip_id)
            self.assertEqual(manifest["memberId"], "alex")
            self.assertEqual(manifest["ideas"][0]["lat"], 10.25)
            self.assertIn("ferry-a", manifest["places"])
            self.assertNotIn("flight-b", manifest["places"])
            flights = {b["id"]: b for b in manifest["bookings"]}
            self.assertEqual(flights["flight-a"]["depart"], "13:00")
            self.assertNotIn("private", flights["flight-b"])
            self.assertTrue(any(c["id"] == "m03" for c in manifest["changes"]))
            self.assertEqual(manifest["connections"][0]["gross"], 25)
            attachment, = manifest["attachments"]
            self.assertEqual(attachment["bookingId"], "ferry-a")
            self.assertCountEqual(archive.namelist(), ["viaje.json", attachment["path"]])
            original = self.alex.get(self.path + "/documents/ferry-a")
            self.assertEqual(archive.read(attachment["path"]), original)
            self.assertEqual(attachment["sha256"], hashlib.sha256(original).hexdigest())
        for browser in (self.alex, sam, noa):
            with zipfile.ZipFile(io.BytesIO(browser.get(endpoint))) as archive:
                self.assertEqual(archive.namelist(), ["viaje.json"])
                manifest = json.loads(archive.read("viaje.json"))
                self.assertNotIn("places", manifest)
                if browser is self.alex:
                    self.assertNotIn("lat", manifest["ideas"][0])
                    self.assertNotIn("lon", manifest["ideas"][0])
                else:
                    self.assertEqual(manifest["ideas"], [])
                if browser is noa:
                    self.assertEqual(manifest["changes"], [])
                    self.assertEqual(manifest["connections"], [])
                    self.assertNotIn("FICT-A7", json.dumps(manifest))
        self.alex.get(endpoint + "?doc=ferry-a&doc=flight-b", 404)
        noa.get(endpoint + "?doc=ferry-a", 404)
        self.browser().get(endpoint, 404)
        self.browser().get("/s/" + share + "/export.zip", 404)

    def test_trip_notes_permissions_copies_and_exports(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        collection = self.path + "/notes"
        shared = {"title": "Muelle", "body": "Puerta <sur>\n\nEsperar allí", "day": "2027-02-07", "shared": True, "version": 0}
        private = {**shared, "title": "Teléfono personal", "body": "PRIVADO-ALEX", "day": "", "shared": False}
        group_id, personal_id = "indicaciones-muelle", "telefono-personal"
        shared_path, private_path = (collection + "/" + k for k in (group_id, personal_id))
        self.alex.post(private_path, private)
        self.alex.post(shared_path, shared)
        sam.post(collection + "/mensajes-personales", {**private, "body": "PRIVADO-SAM"})
        for reader in (sam, noa):
            reader.get(private_path, 404)
            self.assertEqual(reader.get(shared_path)["body"], shared["body"])
        for reader in (self.alex, sam, noa):
            self.assertEqual([n["id"] for n in reader.get(collection + "?day=2027-02-07")["items"]], [group_id])
            self.assertEqual(reader.get(collection + "?day=2027-02-06")["items"], [])
        self.browser().get(collection, 404)
        noa.post(private_path, private, 403)
        sam.post(shared_path + "/text", {"version": 1, "body": "ajeno"}, 404)
        sam.post(shared_path + "/remove", {"version": 1}, 404)
        self.assertNotIn("PRIVADO-ALEX", json.dumps(self.alex.get(self.path)))
        share = self.alex.post(self.path + "/share")["share"]
        for path in ("/s/" + share, "/s/" + share + "/calendar.ics", self.path + "/offline"):
            output = self.alex.get(path)
            self.assertNotIn(b"PRIVADO-", output)
            self.assertNotIn(b"Esperar", output)
        for reader, scope, expected in ((self.alex, "shared", [group_id]), (self.alex, "personal", [personal_id]),
                                        (self.alex, "all", [group_id, personal_id]), (noa, "all", [group_id])):
            with zipfile.ZipFile(io.BytesIO(reader.get(self.path + "/export.zip?notes=" + scope))) as archive:
                manifest = json.loads(archive.read("viaje.json"))
                entries = json.loads(archive.read(manifest["notesFile"]))
                self.assertEqual([n["id"] for n in entries], expected)
                self.assertNotIn("PRIVADO-SAM", json.dumps(entries))
            html = reader.get(self.path + "/offline?notes=" + scope)
            self.assertEqual(b"PRIVADO-ALEX" in html, personal_id in expected)
            self.assertEqual(b"Puerta &lt;sur&gt;" in html, group_id in expected)
            self.assertEqual(b"Guardar cambio de esta nota" in html, reader is self.alex)
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/export.zip"))) as archive:
            self.assertNotIn("notas.json", archive.namelist())
        self.alex.get(self.path + "/offline?notes=shared&notes=all", 400)
        dest = noa.post(self.path + "/duplicate/copia-notas-lector", {
            "title": "Otra visita", "date": "2028-02-28", "sections": ["notes"]})["id"]
        copy, = noa.get("/api/trips/" + dest + "/notes")["items"]
        self.assertEqual((copy["title"], copy["day"], copy["shared"]), ("Muelle", "2028-02-29", True))
        self.assertEqual(copy["owner"], noa.get("/api/trips/" + dest)["me"])
        self.assertNotEqual(copy["id"], group_id)
        self.alex.post(shared_path, {**shared, "version": 1, "shared": False})
        noa.get(shared_path, 404)
        self.assertEqual(noa.get(collection)["items"], [])

    def test_note_text_conflicts_and_pagination(self):
        collection = self.path + "/notes"
        data = {"title": "Indicaciones", "body": "Línea uno\r\nLínea dos", "day": "", "shared": False, "version": 0}
        first = collection + "/nota-personal-0001"
        self.assertEqual(self.alex.post(first, data), self.alex.post(first, data))
        self.assertEqual(self.alex.get(first)["body"], "Línea uno\nLínea dos")
        self.alex.post(first, {**data, "day": "sin fecha"}, 400)
        self.alex.post(first, {**data, "body": "a" * 8001}, 400)
        for i in range(27):
            self.alex.post(collection + f"/otra-nota-viaje-{i:04d}", {**data, "title": f"Nota {i}"})
        page = self.alex.get(collection)
        self.assertEqual((len(page["items"]), page["items"][0]["title"]), (25, "Nota 26"))
        self.assertNotIn("body", page["items"][0])
        anchor = page["next"]
        self.alex.post(collection + "/" + anchor + "/remove", {"version": 1})
        tail = self.alex.get(collection + "?before=" + anchor)
        self.assertEqual((tail["next"], [x["title"] for x in tail["items"]]), (None, ["Nota 1", "Nota 0", "Indicaciones"]))
        self.alex.post(first, {**data, "version": 1, "title": "Editada en el viaje", "shared": True})
        patch = {"version": 1, "body": "Editada sin red"}
        self.alex.post(first + "/text", patch, 409)
        patch["version"] = 2
        with ThreadPoolExecutor(2) as workers:
            applied = list(workers.map(lambda _: self.alex.post(first + "/text", patch), range(2)))
        self.assertEqual(applied, [{"version": 3}, {"version": 3}])
        note = self.alex.get(first)
        self.assertEqual((note["title"], note["shared"], note["body"]), ("Editada en el viaje", True, patch["body"]))
        self.alex.post(first + "/remove", {"version": 2}, 409)
        self.alex.post(first + "/remove", {"version": 3})
        self.alex.post(first + "/remove", {"version": 3})
        self.alex.post(first + "/text", patch, 409)
        self.alex.get(first, 404)

    def test_duplicate_trip_shifts_the_plan_without_copying_access_or_tickets(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        for msg in ("m01", "m02", "m03"):
            self.alex.post(self.path + "/replay/" + msg)
        self.alex.post(self.path + "/changes/m03/approve")
        self.alex.post(self.path + "/share")
        original = {"kind": "train", "date": "2027-02-07", "from": "Norte", "to": "Sur", "depart": "22:10",
                    "arrive": "09:00", "arriveDate": "2027-02-08", "trainNumber": "IC 30", "platform": "OLD-PLATFORM",
                    "seat": "OLD-SEAT", "travelers": ["alex"], "locator": "OLD-LOC", "url": "https://example.invalid/OLD",
                    "pdf": base64.b64encode((store.FIXTURES / "billete-ferry.pdf").read_bytes()).decode()}
        self.alex.post(self.path + "/bookings", original)
        idea = {"version": 0, "name": "Mercado", "day": "2027-02-08", "lat": None, "lon": None, "shared": True}
        sam.post(self.path + "/ideas/visita-al-mercado", idea)
        sam.post(self.path + "/ideas/actividad-privada", {**idea, "name": "PRIVADO-SAM", "shared": False})
        task = {"name": "Pasaporte", "day": "2027-02-05", "kind": "task", "shared": True, "version": 0, "assignee": "sam"}
        self.alex.post(self.path + "/checklist/guardar-pasaporte", task)
        sam.post(self.path + "/checklist/guardar-pasaporte/status", {"done": True, "version": 1})
        self.alex.post(self.path + "/costs/pago-del-hospedaje", {"name": "Pago", "day": "2027-02-06",
                       "currency": "PHP", "amount": "15", "shared": True, "version": 0})
        route = self.path + "/duplicate/solicitud-copia-01"
        args = {"title": "Segunda visita", "date": "2028-02-28", "sections": ["ideas", "itinerary", "checklist"]}
        self.browser().post(route, args, 404)
        before = self.alex.post("/api/session")["trips"]
        self.alex.post(route, {**args, "date": "9999-12-31"}, 400)
        self.assertEqual(self.alex.post("/api/session")["trips"], before)
        with ThreadPoolExecutor(2) as workers:
            ids = list(workers.map(lambda _: self.alex.post(route, args)["id"], range(2)))
        self.assertEqual(ids[0], ids[1])
        self.alex.post(route, {**args, "title": "Otro"}, 409)
        dest = "/api/trips/" + ids[0]
        sam.get(dest, 404)
        noa.get(dest, 404)
        view = self.alex.get(dest)
        self.assertTrue(view["owner"])
        self.assertIsNone(view["share"])
        self.assertEqual((len(view["members"]), view["timezone"], view["bookings"], view["changes"], view["notices"]),
                         (1, "Asia/Manila", [], [], []))
        self.assertEqual(view["costs"]["entries"], [])
        self.assertEqual([(i["name"], i["day"], i["votesYes"]) for i in view["ideas"]], [("Mercado", "2028-03-01", 0)])
        item, = view["checklist"]
        self.assertEqual((item["day"], item["done"], item["assignee"]), ("2028-02-27", False, None))
        train, = [b for b in view["planned"] if b["kind"] == "train"]
        self.assertEqual((train["date"], train["arriveDate"]), ("2028-02-29", "2028-03-01"))
        self.assertIn("13:00", [b["depart"] for b in view["planned"] if b["kind"] == "flight"])
        for secret in ("OLD-", "PRIVADO-SAM", "FICT-A7", "NOTA-LILA", "billete-ferry.pdf"):
            self.assertNotIn(secret, json.dumps(view))
        token = self.alex.post(dest + "/share")["share"]
        cal = "/s/" + token + "/calendar.ics"
        self.assertNotIn(b"BEGIN:VEVENT", self.alex.get(cal))
        self.assertIn(b"Itinerario por confirmar", self.alex.get(dest + "/offline"))
        with zipfile.ZipFile(io.BytesIO(self.alex.get(dest + "/export.zip"))) as arc:
            manifest = json.loads(arc.read("viaje.json"))
            self.assertEqual((manifest["planned"], manifest["attachments"]), (view["planned"], []))
        trial = self.alex.post(dest + "/duplicate/segunda-copia-prueba", {**args, "sections": ["itinerary"]})
        self.assertEqual(len(self.alex.get("/api/trips/" + trial["id"])["planned"]), len(view["planned"]))
        action = dest + "/planned/" + train["id"]
        invite = self.alex.post(dest + "/invite", {"name": "Noa", "role": "viewer"})["token"]
        noa.post("/api/join", {"token": invite})
        noa.post(action + "/confirm", train, 403)
        noa.post(action + "/discard", {}, 403)
        self.alex.post(action + "/confirm", train, 400)
        data = {**train, "depart": "22:20", "travelers": [view["me"]], "locator": "NUEVO"}
        with ThreadPoolExecutor(2) as workers:
            bookings = list(workers.map(lambda _: self.alex.post(action + "/confirm", data)["id"], range(2)))
        self.assertEqual(bookings[0], bookings[1])
        self.alex.post(action + "/confirm", {**data, "depart": "22:30"}, 409)
        self.alex.post(action + "/discard", {}, 409)
        current, = self.alex.get(dest)["bookings"]
        self.assertEqual((current["source"], current["depart"], current["private"]["locator"]), ("copy", "22:20", "NUEVO"))
        self.assertEqual(self.alex.get(cal).count(b"BEGIN:VEVENT"), 1)
        reader_copy = noa.post(route, {**args, "sections": ["ideas"]})["id"]
        self.assertFalse(noa.get("/api/trips/" + reader_copy)["planned"])
        self.assertEqual(len(self.alex.get(self.path)["bookings"]), len(view["planned"]))

    def test_personal_checklist_templates_scopes_dates_and_retries(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        pref = self.path + "/checklist/"
        public, private = "lista-pasaportes-01", "equipaje-personal-01"
        data = {"name": "Pasaporte", "day": "2027-02-04", "kind": "task", "shared": True, "version": 0}
        self.alex.post(pref + public, {**data, "assignee": "sam"})
        self.alex.post(pref + private, {**data, "name": "PRIV-MALETA", "day": "", "kind": "packing", "shared": False})
        sam.post(pref + public + "/status", {"done": True, "version": 1})
        key = "plantilla-para-viajar"
        templates = self.path + "/checklist-templates"
        payload = {"name": "Equipaje de febrero", "items": [public, private]}
        sam.post(templates + "/" + key, payload, 404)
        self.alex.post(templates + "/" + key, payload)
        self.alex.post(templates + "/" + key, payload)
        self.alex.post(templates + "/" + key, {**payload, "name": "Otro"}, 409)
        self.assertTrue(self.alex.get(templates)["templates"][0]["applied"])
        self.assertEqual(sam.get(templates)["templates"], [])
        noa.get(templates + "/" + key, 404)
        sam.post(templates + "/" + key + "/remove", {}, 404)
        dest = "/api/trips/" + self.alex.post("/api/trips", {"title": "Otro viaje", "name": "Alex", "date": "2028-03-01",
                                              "timezone": "Asia/Manila"})["id"]
        route = dest + "/checklist-templates/" + key
        noa.post(templates + "/" + key, {"name": "Pasaportes", "items": [public]})
        invite = self.alex.post(dest + "/invite", {"name": "Noa", "role": "viewer"})["token"]
        noa.post("/api/join", {"token": invite})
        self.assertFalse(noa.get(route)["applied"])
        noa.post(route + "/apply", {}, 403)
        preview = self.alex.get(route)
        self.assertFalse(preview["applied"])
        self.assertEqual([i["day"] for i in preview["items"]], ["2028-02-28", ""])
        with ThreadPoolExecutor(2) as workers:
            results = list(workers.map(lambda _: self.alex.post(route + "/apply", {}), range(2)))
        self.assertEqual(results[0], results[1])
        view = self.alex.get(dest)
        shared, personal = sorted(view["checklist"], key=lambda i: not i["shared"])
        self.assertEqual((shared["assignee"], shared["done"], shared["day"]), (None, False, "2028-02-28"))
        self.assertEqual((personal["assignee"], personal["done"], personal["name"]), (view["me"], False, "PRIV-MALETA"))
        self.assertEqual(len(self.alex.get(dest)["checklist"]), 2)
        self.alex.post(route + "/remove", {})
        self.alex.post(route + "/remove", {})
        self.alex.get(route, 404)
        self.assertFalse(self.alex.get(templates)["templates"])
        self.assertEqual(len(self.alex.get(dest)["checklist"]), 2)

    def test_shared_idea_votes_roles_retries_and_edits(self):
        sam, rai, noa = (self.invite(p) for p in ("sam", "rai", "noa"))
        guest = self.browser()
        path = self.path + "/ideas/votacion-del-puerto"
        url = path + "/vote"
        idea = {"name": "Visita al puerto", "day": "2027-02-06", "shared": True, "version": 0, "lat": None, "lon": None}
        self.alex.post(path, idea)
        yes = {"choice": "yes", "previous": None, "version": 1}
        no = {**yes, "choice": "no"}
        with ThreadPoolExecutor(3) as workers:
            list(workers.map(lambda pair: pair[0].post(url, pair[1]), ((sam, yes), (sam, yes), (rai, no))))
        self.assertEqual(sam.post(url, yes), {"choice": "yes"})
        noa.post(url, yes, 403)
        guest.post(url, yes, 404)
        self.alex.post(url, {**yes, "choice": "maybe"}, 400)
        sam.post(url, no, 409)

        def ballot(client):
            shown, = client.get(self.path)["ideas"]
            return shown["votesYes"], shown["votesNo"], shown["myVote"]

        self.assertEqual(ballot(noa), (1, 1, None))
        self.assertEqual(ballot(sam), (1, 1, "yes"))
        self.assertEqual(ballot(rai), (1, 1, "no"))
        sam.post(url, {**no, "previous": "yes"})
        self.assertEqual(ballot(noa), (0, 2, None))
        rai.post(url, {**no, "choice": None, "previous": "no"})
        self.assertEqual(ballot(sam), (0, 1, "no"))
        with zipfile.ZipFile(io.BytesIO(noa.get(self.path + "/export.zip"))) as archive:
            record, = json.loads(archive.read("viaje.json"))["ideas"]
            self.assertEqual((record["votesNo"], record["myVote"]), (1, None))
            self.assertNotIn("sam", str(record))
        shared = "/s/" + self.alex.post(self.path + "/share")["share"]
        for link in (shared, shared + "/calendar.ics"):
            self.assertNotIn(b"Visita al puerto", guest.get(link))
        self.alex.post(path, {**idea, "version": 1})
        self.assertEqual(ballot(sam), (0, 1, "no"))
        self.alex.post(path, {**idea, "version": 1, "day": "2027-02-07"})
        self.assertEqual(ballot(sam), (0, 0, None))
        sam.post(url, yes, 409)
        sam.post(url, {**yes, "version": 2})
        self.alex.post(path, {**idea, "version": 2, "shared": False})
        sam.post(url, {**yes, "version": 3}, 404)
        self.assertFalse(sam.get(self.path)["ideas"])
        self.alex.post(path, {**idea, "version": 3})
        self.assertEqual(ballot(sam), (0, 0, None))
        self.alex.post(path + "/remove", {"version": 4})
        sam.post(url, {**yes, "version": 4}, 404)

    def test_offline_schedule_permissions_conflict_and_approval(self):
        rai, luz, noa = self.invite("rai"), self.invite("luz"), self.invite("noa")
        offline = self.path + "/offline"
        html = rai.get(offline + "?schedule=1")
        self.assertIn(b'data-booking="ferry-a"', html)
        self.assertNotIn(b'data-booking="flight-b"', html)
        for private in (b"FICT-A7", b"NOTA-LILA-42", b"data:application/pdf;base64,"):
            self.assertNotIn(private, html)
        self.assertNotIn(b"Preparar cambio de horario", rai.get(offline))
        self.assertNotIn(b"data-schedule=", noa.get(offline + "?schedule=1"))
        rai.get(offline + "?schedule=1&schedule=0", 400)
        token = self.alex.post(self.path + "/share")["share"]
        shared = "/s/" + token
        self.assertNotIn(b"data-schedule=", noa.get(shared + "?schedule=1"))
        patch = {"format": "trippanel-schedule-v1", "trip": self.trip_id, "member": "rai", "booking": "ferry-a",
                 "version": 0, "reason": "Aviso privado del puerto",
                 "base": {"start": ["2027-02-06", "09:50"], "end": ["", "11:50"]},
                 "edits": {"start": ["2027-02-06", "09:10"], "end": ["2027-02-07", "01:00"]}}
        endpoint = self.path + "/proposals"
        def propose_online(clock):
            self.alex.post(endpoint, {"booking": "ferry-a", "time": clock, "reason": "Oficina de Cebú"})
            newest = self.alex.get(self.path)["changes"][0]["id"]
            self.alex.post(self.path + "/changes/" + newest + "/approve")
        for action in ("/review", "/submit"):
            rai.post(endpoint + action, {"patch": {**patch, "trip": "otro-viaje"}}, 400)
            luz.post(endpoint + action, {"patch": patch}, 400)
            luz.post(endpoint + action, {"patch": {**patch, "member": "luz"}}, 404)
            noa.post(endpoint + action, {"patch": {**patch, "member": "noa"}}, 403)
        preview = rai.post(endpoint + "/review", {"patch": patch})
        self.assertFalse(any(c["conflict"] for c in preview["changes"]))
        propose_online("10:10")
        rai.post(endpoint + "/submit", {"patch": patch, "reviewVersion": 0}, 409)
        preview = rai.post(endpoint + "/review", {"patch": patch})
        self.assertEqual([c["field"] for c in preview["changes"] if c["conflict"]], ["start"])
        self.assertEqual(preview["changes"][0]["current"], ["2027-02-06", "10:10"])
        rai.post(endpoint + "/submit", {"patch": patch, "reviewVersion": 1, "choices": {}}, 400)
        before = noa.get(shared + "/calendar.ics")
        prior_notices = rai.get(self.path)["notices"]
        request = {"patch": patch, "reviewVersion": 1, "choices": {"start": "trip"}}
        with ThreadPoolExecutor(2) as pool:
            one, two = pool.map(lambda _: rai.post(endpoint + "/submit", request), range(2))
        self.assertEqual(one, two)
        self.assertEqual(one["status"], "pending")
        self.assertEqual(rai.post(endpoint + "/review", {"patch": patch}), one)
        change = self.alex.get(self.path)["changes"][0]
        self.assertEqual(change["patch"], {"arriveDate": "2027-02-07", "arrive": "01:00"})
        self.assertEqual(change["body"], patch["reason"])
        self.assertEqual(noa.get(shared + "/calendar.ics"), before)
        self.assertEqual(rai.get(self.path)["notices"], prior_notices)
        action = self.path + "/changes/" + one["proposal"] + "/approve"
        rai.post(action, status=403)
        self.alex.post(action)
        self.alex.post(action)
        self.assertEqual(rai.get(self.path)["notices"].count(one["proposal"]), 1)
        self.assertNotIn(one["proposal"], luz.get(self.path)["notices"])
        state = next(b for b in self.alex.get(self.path)["bookings"] if b["id"] == "ferry-a")
        self.assertEqual((state["depart"], state["arriveDate"], state["arrive"], state["revision"]), ("10:10", "2027-02-07", "01:00", 2))
        after = noa.get(shared + "/calendar.ics")
        self.assertIn(b"DTEND:20270206T170000Z", after)
        self.assertNotIn(b"Aviso privado", after)
        self.assertEqual(rai.post(endpoint + "/submit", request), {**one, "status": "applied"})

    def test_offline_schedule_stale_proposal_can_be_resubmitted_once(self):
        action = self.path + "/proposals"
        patch = {"format": "trippanel-schedule-v1", "trip": self.trip_id, "member": "alex", "booking": "flight-a",
                 "version": 0, "reason": "Mostrador 6", "base": {"bagDrop": "14:55"}, "edits": {"bagDrop": "14:30"}}
        req = {"patch": patch, "reviewVersion": 0}
        first = self.alex.post(action + "/submit", req)["proposal"]
        self.alex.post(action, {"booking": "flight-a", "time": "16:00", "reason": "Nueva salida"})
        latest = self.alex.get(self.path)["changes"][0]["id"]
        self.alex.post(self.path + "/changes/" + latest + "/approve")
        closed = self.alex.get(self.path)["changes"][1]
        self.assertEqual((closed["id"], closed["status"], closed["body"]), (first, "closed", patch["reason"]))
        self.alex.post(self.path + "/changes/" + first + "/approve", status=409)
        self.alex.post(action + "/submit", req, 409)
        review = self.alex.post(action + "/review", req)
        self.assertTrue(review["staleProposal"])
        self.assertFalse(review["changes"][0]["conflict"])
        second = self.alex.post(action + "/submit", {**req, "reviewVersion": 1})["proposal"]
        self.assertNotEqual(first, second)
        self.assertEqual(self.alex.post(action + "/submit", {**req, "reviewVersion": 1}),
                         {"proposal": second, "status": "pending"})
        self.alex.post(self.path + "/changes/" + second + "/approve")
        self.assertEqual(self.alex.post(action + "/review", req), {"proposal": second, "status": "applied"})
        self.assertEqual([(c["id"], c["status"]) for c in self.alex.get(self.path)["changes"]],
                         [(second, "applied"), (latest, "applied"), (first, "closed")])

    def test_offline_schedule_validates_original_and_result(self):
        endpoint = self.path + "/proposals/submit"
        patch = {"format": "trippanel-schedule-v1", "trip": self.trip_id, "member": "alex", "booking": "flight-a",
                 "version": 0, "base": {"bagDrop": "14:55"}, "edits": {"bagDrop": "14:30"}, "reason": "Compañía"}
        for bad, status in (({"edits": {"bagDrop": "16:00"}}, 400), ({"base": {"bagDrop": "14:50"}}, 409),
                            ({"edits": {"bagDrop": "14:55"}}, 400), ({"edits": {"bagDrop": "25:00"}}, 400),
                            ({"version": True}, 400), ({"version": 1}, 409), ({"reason": []}, 400),
                            ({"booking": "\ud800"}, 400), ({"reason": "\udc00"}, 400),
                            ({"base": {"private": ""}, "edits": {"private": "x"}}, 400),
                            ({"base": {"start": []}, "edits": {"start": ["2027-02-06", "15:00"]}}, 400)):
            self.alex.post(endpoint, {"patch": {**patch, **bad}, "reviewVersion": 0}, status)
        self.assertFalse(self.alex.get(self.path)["changes"])
        stay = next(b for b in self.alex.get(self.path)["bookings"] if b["id"] == "stay-a")
        update = {**patch, "booking": "stay-a", "base": {"start": [stay["date"], stay["checkIn"]], "checkout": ""},
                  "edits": {"start": ["2027-02-08", "13:45"], "checkout": "2027-02-07"}}
        self.alex.post(endpoint, {"patch": update, "reviewVersion": 0}, 400)
        update["edits"]["checkout"] = "2027-02-10"
        self.alex.post(endpoint, {"patch": update, "reviewVersion": 0})
        self.assertEqual(self.alex.get(self.path)["changes"][0]["patch"],
                         {"date": "2027-02-08", "checkIn": "13:45", "checkOutDate": "2027-02-10"})

    def test_schedule_import_checks_local_time_on_a_date_change(self):
        trip = self.alex.post("/api/trips", {"title": "Tren nocturno", "date": "2027-03-27",
                                             "timezone": "Europe/Madrid", "name": "Alex"})["id"]
        path = "/api/trips/" + trip
        member = self.alex.get(path)["me"]
        train = self.alex.post(path + "/bookings", {"kind": "train", "from": "Norte", "to": "Sur",
            "date": "2027-03-27", "depart": "02:15", "arrive": "08:30", "travelers": [member]})["id"]
        edit = {"format": "trippanel-schedule-v1", "trip": trip, "member": member, "booking": train, "version": 0,
                "base": {"start": ["2027-03-27", "02:15"]}, "reason": "Nuevo día de circulación"}
        for day in ("2027-03-28", "2027-10-31"):
            request = {"patch": {**edit, "edits": {"start": [day, "02:15"]}}, "reviewVersion": 0}
            error = self.alex.post(path + "/proposals/submit", request, 400)
            self.assertIn("inequívoco", error["error"])
        self.assertFalse(self.alex.get(path)["changes"])
        edits = {"start": ["2027-03-28", "23:15"], "end": ["2027-03-29", "08:30"]}
        patch = {**edit, "base": {**edit["base"], "end": ["", "08:30"]}, "edits": edits}
        change = self.alex.post(path + "/proposals/submit", {"patch": patch, "reviewVersion": 0})["proposal"]
        self.alex.post(path + "/changes/" + change + "/approve")
        share = self.alex.post(path + "/share")["share"]
        calendar = self.alex.get("/s/" + share + "/calendar.ics")
        self.assertIn(b"DTSTART:20270328T211500Z", calendar)
        self.assertIn(b"DTEND:20270329T063000Z", calendar)

    def test_offline_idea_selection_authorship_and_coordinate_consent(self):
        sam, noa = self.invite("sam"), self.invite("noa")
        source = {"name": "Punto <privado>", "note": "Avenida & puente", "day": "2027-02-08", "version": 0,
                  "lat": 12.345678, "lon": 0, "shared": False}
        self.alex.post(self.path + "/ideas/idea-personal-alex", source)
        sam.post(self.path + "/ideas/idea-visible-de-sam", {**source, "name": "Mercado de Sam", "shared": True})
        base = self.path + "/offline"
        self.assertNotIn(b'id="trip-ideas"', self.alex.get(base + "?map=1"))
        mine = self.alex.get(base + "?ideas=personal")
        self.assertIn(b"Punto &lt;privado&gt;", mine)
        self.assertIn(b'data-id="idea-personal-alex"', mine)
        self.assertNotIn(b"12.345678", mine)
        self.assertNotIn(b"Mercado de Sam", mine)
        self.assertIn(b"12.345678", self.alex.get(base + "?ideas=personal&map=1"))
        for person in (self.alex, noa):
            shared = person.get(base + "?ideas=shared")
            self.assertIn(b"Mercado de Sam", shared)
            self.assertNotIn(b'data-id="idea-visible-de-sam"', shared)
        readonly = noa.get(base + "?ideas=all&map=1")
        self.assertNotIn(b"Punto &lt;privado&gt;", readonly)
        self.assertNotIn(b"data-new", readonly)
        self.alex.get(base + "?ideas=shared&ideas=all", 400)
        self.alex.get(base + "?ideas=otro", 400)
        patch = {"format": "trippanel-idea-v1", "trip": self.trip_id, "member": "alex", "id": "idea-visible-de-sam",
                 "version": 1, "base": {"name": "Mercado de Sam"}, "edits": {"name": "Otro mercado"}}
        for op in ("/review", "/apply"):
            endpoint = self.path + "/ideas" + op
            self.alex.post(endpoint, {"patch": patch}, 404)
            sam.post(endpoint, {"patch": patch}, 400)
            noa.post(endpoint, {"patch": {**patch, "member": "noa"}}, 403)
        sam.post(self.path + "/ideas/idea-visible-de-sam/remove", {"version": 1})
        sam.post(self.path + "/ideas/apply", {"patch": {**patch, "member": "sam"}, "reviewVersion": 1}, 404)

    def test_offline_idea_review_field_conflicts_votes_and_retries(self):
        key = "idea-mirador-del-sur"
        path = self.path + "/ideas/"
        item = {"name": "Mirador", "day": "2027-02-08", "note": "Puerta A", "lat": 12.5, "lon": 0, "version": 0,
                "shared": False}
        self.alex.post(path + key, item)
        edits = {"format": "trippanel-idea-v1", "trip": self.trip_id, "member": "alex", "id": key, "version": 1,
                 "base": {"day": item["day"], "note": item["note"], "point": [12.5, 0]},
                 "edits": {"day": "2027-02-09", "note": "Puerta B", "point": [0, 120.5]}}
        self.alex.post(path + key, {**item, "version": 1, "name": "Mirador nuevo", "note": "Puerta C", "shared": True})
        self.alex.post(path + key + "/vote", {"version": 2, "previous": None, "choice": "yes"})
        preview = self.alex.post(path + "review", {"patch": edits})
        self.assertTrue(preview["shared"])
        self.assertEqual(preview["name"], "Mirador nuevo")
        self.assertEqual([c["field"] for c in preview["changes"] if c["conflict"]], ["note"])
        self.alex.post(path + "apply", {"patch": edits, "reviewVersion": 2}, 400)
        self.alex.post(path + key, {**item, "version": 2, "name": "Mirador nuevo", "note": "Puerta C",
                                    "shared": True, "lon": 123})
        self.alex.post(path + "apply", {"patch": edits, "reviewVersion": 2, "choices": {"note": "file"}}, 409)
        self.alex.post(path + key + "/vote", {"version": 3, "previous": None, "choice": "yes"})
        preview = self.alex.post(path + "review", {"patch": edits})
        self.assertEqual([c["field"] for c in preview["changes"] if c["conflict"]], ["note", "point"])
        self.assertEqual(preview["changes"][-1]["current"], [12.5, 123])
        self.assertEqual(self.alex.get(self.path)["ideas"][0]["votesYes"], 1)
        request = {"patch": edits, "reviewVersion": 3, "choices": {"note": "file", "point": "file"}}
        with ThreadPoolExecutor(2) as pool:
            responses = list(pool.map(lambda _: self.alex.post(path + "apply", request), range(2)))
        self.assertEqual(responses, [{"id": key, "version": 4}] * 2)
        idea, = self.alex.get(self.path)["ideas"]
        self.assertEqual((idea["name"], idea["day"], idea["note"], idea["lat"], idea["lon"], idea["shared"], idea["votesYes"]),
                         ("Mirador nuevo", "2027-02-09", "Puerta B", 0, 120.5, 1, 0))
        self.assertEqual(self.alex.post(path + "review", {"patch": edits})["changes"], [])
        choice = {**edits, "base": {"note": "Original"}, "edits": {"note": "Otro"}}
        self.alex.post(path + key + "/vote", {"version": 4, "previous": None, "choice": "yes"})
        kept = self.alex.post(path + "apply", {"patch": choice, "reviewVersion": 4, "choices": {"note": "trip"}})
        self.assertEqual(kept["version"], 4)
        self.assertEqual(self.alex.get(self.path)["ideas"][0]["votesYes"], 1)

    def test_new_idea_from_offline_copy_starts_private(self):
        key = "nueva-idea-sin-cobertura"
        patch = {"format": "trippanel-idea-v1", "trip": self.trip_id, "member": "alex", "id": key, "version": 0,
                 "base": {}, "edits": {"name": "Buceo", "day": "2027-02-08", "note": "Con marea baja"}}
        endpoint = self.path + "/ideas/"
        for bad in ({"version": True}, {"trip": "otro"}, {"id": []}, {"edits": {**patch["edits"], "shared": True}},
                    {"edits": {**patch["edits"], "day": "ayer"}}, {"edits": {**patch["edits"], "point": [None, 2]}},
                    {"edits": {**patch["edits"], "point": [5, 181]}}):
            self.alex.post(endpoint + "apply", {"patch": {**patch, **bad}, "reviewVersion": 0}, 400)
        review = self.alex.post(endpoint + "review", {"patch": patch})
        self.assertTrue(review["new"])
        self.assertFalse(self.alex.get(self.path)["ideas"])
        for _ in range(2):
            self.assertEqual(self.alex.post(endpoint + "apply", {"patch": patch, "reviewVersion": 0}),
                             {"id": key, "version": 1})
        other = self.invite("sam")
        self.assertFalse(other.get(self.path)["ideas"])
        self.alex.post(endpoint + "review", {"patch": {**patch, "edits": {**patch["edits"], "name": "Otro plan"}}}, 409)
        token = self.alex.post(self.path + "/share")["share"]
        for path in ("/s/" + token, "/s/" + token + "/calendar.ics"):
            self.assertNotIn(b"Buceo", other.get(path))

    def test_saved_ideas_scopes_versions_and_calendar(self):
        noa = self.invite("noa")
        sam = self.invite("sam")
        guest = self.browser()
        link = "/s/" + self.alex.post(self.path + "/share")["share"]
        event = guest.get(link + "/calendar.ics")
        path = self.path + "/ideas/escapada-sabado-2027"
        idea = {
            "version": 0,
            "day": "2027-02-07",
            "name": "Mirador",
            "note": "IDEA-PRIVADA-34",
            "lat": 0,
            "lon": 0,
            "shared": False,
        }
        first = self.alex.post(path, idea)
        self.assertEqual(first, self.alex.post(path, idea))
        self.assertEqual(len(self.alex.get(self.path)["ideas"]), 1)
        self.assertEqual(sam.get(self.path)["ideas"], [])
        self.assertEqual(self.alex.get(self.path)["ideas"][0]["lat"], 0)
        sam.post(path, idea, 404)
        noa.post(path, idea, 403)
        self.alex.post(
            path, {**idea, "note": "Nota compartida", "shared": True, "version": 1}
        )
        self.assertEqual(noa.get(self.path)["ideas"][0]["note"], "Nota compartida")
        self.assertEqual(self.alex.get(self.path)["notices"], [])
        self.assertEqual(guest.get(link + "/calendar.ics"), event)
        self.assertNotIn(b"Mirador", guest.get(link))
        self.assertNotIn(b"Mirador", self.alex.get(self.path + "/offline?map=1"))
        self.alex.post(path, {**idea, "name": "Antiguo", "version": 1}, 409)
        self.alex.post(path + "/remove", {"version": 2})
        self.alex.post(path + "/remove", {"version": 2})
        self.alex.post(path, idea, 409)
        self.assertEqual(noa.get(self.path)["ideas"], [])
