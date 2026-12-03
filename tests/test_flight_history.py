from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest

import flight_history
import recovery
import server
import store
from test_trip import Browser


class FlightHistory(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "viajes.sqlite"
        with closing(store.connect(self.path)) as db:
            store.initialize(db)
        app = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        app.db_path = self.path
        self.addCleanup(app.server_close)
        threading.Thread(target=app.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(app.shutdown)
        self.alex = Browser(app.server_port)
        self.trip, self.alex_id = self.new_trip("Viaje de Alex")
        self.api = "/api/flight-history"

    def new_trip(self, title):
        trip = self.alex.post("/api/trips", {"title": title, "date": "2020-08-01", "timezone": "Asia/Manila",
                                            "name": "Alex"})["id"]
        root = "/api/trips/" + trip
        return root, self.alex.get(root)["me"]

    def flight(self, travelers, **fields):
        return {"kind": "flight", "date": "2020-08-01", "depart": "12:00", "flightNumber": "TP202",
                "from": "Cebú", "to": "Coron", "travelers": travelers, "locator": "OCULTO-12", **fields}

    def member(self, name, role):
        person = Browser(self.alex.port)
        invitation = self.alex.post(self.trip + "/invite", {"name": name, "role": role})
        person.post("/api/join", {"token": invitation["token"]})
        return person, person.get(self.trip)["me"]

    def test_old_flight_with_its_booking_reference_in_the_number_field(self):
        bid = self.alex.post(self.trip + "/bookings", self.flight([self.alex_id], locator="XY1234"))["id"]
        with closing(store.connect(self.path)) as db:
            db.execute("UPDATE bookings SET data=json_set(data,'$.flightNumber','xy-1234') WHERE id=?", (bid,))
        row, = self.alex.get(self.api)["rows"]
        self.assertEqual(row["booking"], bid)
        self.assertEqual(row["number"], "")

    def test_own_legs_statistics_across_trips_and_private_reader_marks(self):
        luz, luz_id = self.member("Luz", "viewer")
        incoming = self.flight([self.alex_id, luz_id], requestId="first-booking",
                               additionalLegs=[self.flight([luz_id], date="2020-08-02", **{"from": "Coron", "to": "Manila"})])
        pair = self.alex.post(self.trip + "/bookings", incoming)
        self.assertEqual(pair, self.alex.post(self.trip + "/bookings", incoming))
        first, other = pair["legIds"]
        dest = self.trip + "/bookings/" + first
        for slot, lon in (("from", 179), ("to", -179)):
            self.alex.post(dest + "/place", {"slot": slot, "lat": 0, "lon": lon, "version": 0})
        second, owner = self.new_trip("Viaje particular")
        booked = self.alex.post(second + "/bookings", self.flight([owner], date="2021-08-01", to="CORON"))["id"]
        self.alex.post(self.trip + "/bookings", self.flight([self.alex_id], date="2099-08-01"))
        self.alex.post(self.trip + "/bookings", {"kind": "ferry", "date": "2020-08-01", "depart": "10:00",
                       "from": "Puerto", "to": "Isla", "travelers": [self.alex_id]})
        demo = "/api/trips/" + self.alex.post("/api/demo")["id"]
        self.alex.post(demo + "/bookings", self.flight(["alex"], date="2018-03-01"))
        self.alex.post(self.trip + "/duplicate/copia-prueba-historial", {"title": "Copia",
                       "date": "2020-09-01", "sections": ["itinerary"]})
        mark = {"revision": 0, "version": 0, "state": "flown"}
        self.alex.post(dest + "/flight-outcome", mark)
        self.alex.post(second + "/bookings/" + booked + "/flight-outcome", mark)
        self.alex.post(self.trip + "/bookings/" + other + "/flight-outcome", mark, 404)
        reader = luz.get(self.api)
        self.assertEqual({r["booking"] for r in reader["rows"]}, {first, other})
        self.assertEqual(reader["stats"]["flown"], 0)
        self.assertEqual(luz.post(dest + "/flight-outcome", dict(mark, state="missed"))["state"], "missed")
        mine = self.alex.get(self.api)
        self.assertEqual(mine["stats"], {"total": 2, "flown": 2, "missed": 0, "pending": 0, "trips": 2,
                                         "destinations": 1, "mapped": 1, "km": 222})
        self.assertNotIn("OCULTO", json.dumps(mine))
        self.assertNotIn("travelers", json.dumps(mine))
        self.assertEqual([r["booking"] for r in mine["rows"]], [booked, first])
        self.assertEqual(self.alex.get(self.api + "?year=2020&state=missed")["matched"], 0)
        stranger = Browser(self.alex.port)
        self.assertEqual(stranger.get(self.api)["rows"], [])
        share = self.alex.post(self.trip + "/share")["share"]
        self.assertNotIn(b"flight-outcome", stranger.get("/s/" + share))
        self.assertNotIn("flown", json.dumps(luz.get(self.trip)))
        future = self.alex.post(second + "/bookings", self.flight([owner], date="2099-01-01"))["id"]
        self.alex.post(second + "/bookings/" + future + "/flight-outcome", mark, 409)
        for query in ("?year=otro", "?page=0", "?state=flown&state=missed", "?member=alex"):
            self.alex.get(self.api + query, 400)

    def test_reapproval_concurrency_restore_and_pagination(self):
        for i in range(29):
            self.alex.post(self.trip + "/bookings", self.flight([self.alex_id], flightNumber="TP" + str(i)))
        first, second = (self.alex.get(self.api + "?page=" + str(p)) for p in (1, 2))
        self.assertEqual([len(first["rows"]), len(second["rows"])], [25, 4])
        self.assertEqual(len({r["booking"] for r in first["rows"] + second["rows"]}), 29)
        bid = first["rows"][0]["booking"]
        endpoint = self.trip + "/bookings/" + bid + "/flight-outcome"
        def compete(state):
            # The two HTTP requests race to write the same personal mark.
            return self.alex.post(endpoint, {"version": 0, "revision": 0, "state": state})
        with ThreadPoolExecutor(2) as pool:
            accepted = list(pool.map(compete, ("flown", "flown")))
        self.assertEqual(accepted, [{"version": 1, "state": "flown"}] * 2)
        self.alex.post(endpoint, {"state": "missed", "version": 0, "revision": 0}, 409)
        self.alex.post(self.trip + "/proposals", {"booking": bid, "time": "11:00", "reason": "Hora corregida"})
        self.assertEqual(self.alex.get(self.api)["stats"]["flown"], 1)
        change = self.alex.get(self.trip)["changes"][0]["id"]
        self.alex.post(self.trip + "/changes/" + change + "/approve")
        self.alex.post(endpoint, {"state": "flown", "version": 1, "revision": 0}, 409)
        self.assertEqual(self.alex.get(self.api)["stats"]["pending"], 29)
        self.alex.post(endpoint, {"state": "flown", "version": 1, "revision": 1})
        restored = self.path.with_suffix(".restored")
        recovery.copy_database(self.path, restored, restore=True)
        with closing(store.connect(restored)) as db:
            principal = store.digest(self.alex.cookie.split("=", 1)[1])
            data = flight_history.history(db, principal, {"state": ["flown"]})
            self.assertEqual(data["matched"], 1)
            self.assertEqual((data["rows"][0]["departure"], data["rows"][0]["version"]), ("11:00", 2))
        self.alex.post(endpoint, {"state": "pending", "version": 2, "revision": 1})
        self.assertEqual(self.alex.get(self.api)["stats"]["flown"], 0)

    def test_local_midnight_and_dst_ambiguity(self):
        check = flight_history.departure_check(datetime(2021, 10, 31, 1, 45, tzinfo=timezone.utc))
        self.assertTrue(check("2021-10-31", "09:40", "Asia/Manila"))
        self.assertFalse(check("2021-10-31", "09:55", "Asia/Manila"))
        self.assertFalse(check("2021-10-31", "02:30", "Europe/Madrid"))
        self.assertTrue(check("2021-10-30", "", "Europe/Madrid"))
        self.assertFalse(check("2021-10-31", "00:01", "America/New_York"))
