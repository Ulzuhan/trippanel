import hashlib
import tempfile
import threading
import unittest
import uuid
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path

import server
import store
from test_trip import Browser


class TripLifecycle(unittest.TestCase):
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

    def new_trip(self, person, title="Lisboa", zone="Europe/Lisbon"):
        data = {"title": title, "name": "Alex", "date": "2027-05-01", "timezone": zone}
        trip = person.post("/api/trips", data)["id"]
        return trip, "/api/trips/" + trip

    def invite(self, owner, path, role):
        token = owner.post(path + "/invite", {"name": role.capitalize(), "role": role})["token"]
        person = self.browser()
        person.post("/api/join", {"token": token})
        return person

    def test_owner_edits_title_date_and_zone_until_there_is_content(self):
        alex = self.browser()
        trip, path = self.new_trip(alex)
        reviewer = self.invite(alex, path, "reviewer")
        reviewer.post(path + "/settings", {"title": "Oporto"}, 403)
        for bad in ({"date": "2027-02-30"}, {"timezone": "Europe/Nowhere"}, {"title": 7}):
            alex.post(path + "/settings", bad, 400)
        self.assertEqual(
            alex.post(path + "/settings", {"title": "  Oporto   y Lisboa ", "date": "2027-06-02",
                                           "timezone": "Europe/Madrid"}),
            {"title": "Oporto y Lisboa", "date": "2027-06-02", "timezone": "Europe/Madrid"},
        )
        view = reviewer.get(path)
        self.assertEqual((view["title"], view["date"], view["timezone"]),
                         ("Oporto y Lisboa", "2027-06-02", "Europe/Madrid"))
        self.assertEqual(alex.post(path + "/settings", {"title": "Oporto"})["timezone"], "Europe/Madrid")
        self.assertIn({"id": trip, "title": "Oporto", "date": "2027-06-02",
                       "timezone": "Europe/Madrid", "owner": True, "role": "reviewer"},
                      alex.post("/api/session")["trips"])
        alex.post(path + "/bookings", {"kind": "stay", "date": "2027-06-02", "location": "Hotel",
                                       "checkIn": "14:00", "travelers": [view["me"]]})
        alex.post(path + "/settings", {"timezone": "Europe/Lisbon"}, 409)
        self.assertEqual(alex.post(path + "/settings", {"timezone": "Europe/Madrid", "date": "2027-06-01"}),
                         {"title": "Oporto", "date": "2027-06-01", "timezone": "Europe/Madrid"})
        demo = "/api/trips/" + alex.post("/api/demo")["id"]
        alex.post(demo + "/settings", {"title": "Otro"}, 409)

    def test_delete_removes_the_trip_and_everything_that_hangs_from_it(self):
        alex = self.browser()
        trip = alex.post("/api/demo")["id"]
        path = "/api/trips/" + trip
        kept, kept_path = self.new_trip(alex, "Se queda")
        other = alex.post(kept_path + "/bookings", {"kind": "stay", "date": "2027-05-02", "location": "Hotel",
                                                    "checkIn": "14:00", "travelers": [alex.get(kept_path)["me"]]})["id"]
        token = alex.post(path + "/invite", {"member": "sam"})["token"]
        sam = self.browser()
        sam.post("/api/join", {"token": token})
        for message in ("m01", "m02", "m03"):
            alex.post(path + "/replay/" + message)
        alex.post(path + "/changes/m03/approve")
        alex.post(path + "/ideas/visita-de-prueba-01", {"name": "Visita", "day": "2027-02-06", "note": "", "shared": True,
                                          "lat": 10.3, "lon": 123.9, "version": 0})
        alex.post(path + "/notes/nota-de-prueba-0001", {"title": "Nota", "day": "2027-02-06", "body": "Texto",
                                         "version": 0, "shared": True})
        alex.post(path + "/costs/coste-de-prueba-01", {"name": "Coste", "day": "2027-02-06", "currency": "EUR",
                                          "amount": "12.50", "shared": True, "version": 0})
        alex.post(path + "/checklist/tarea-de-prueba-01", {"kind": "task", "name": "Tarea", "shared": True,
                                              "assignee": "sam", "day": "2027-02-05", "version": 0})
        alex.post(path + "/share")
        copy = alex.post(path + "/duplicate/" + str(uuid.uuid4()),
                         {"title": "Copia", "date": "2027-03-01", "sections": ["itinerary", "ideas"]})["id"]
        alex.post(path + "/credentials", {"label": "Asistente", "scopes": ["read"]})
        only, shared = hashlib.sha256(b"solo").hexdigest(), hashlib.sha256(b"compartido").hexdigest()
        with closing(store.connect(self.db_path)) as db:
            principal = db.execute("SELECT session FROM members WHERE trip=? AND id='alex'", (trip,)).fetchone()[0]
            booking = db.execute("SELECT id FROM bookings WHERE trip=? LIMIT 1", (trip,)).fetchone()[0]
            db.executemany("INSERT INTO wallet_files VALUES(?,?)", ((only, b"a"), (shared, b"b")))
            db.executemany("INSERT INTO booking_wallets VALUES(?,?,?,1,?,NULL)",
                           ((trip, booking, principal, only), (kept, other, principal, shared)))
            before = {t: db.execute(f"SELECT count(*) FROM {t} WHERE trip=?", (trip,)).fetchone()[0]
                      for t in store.TRIP_TABLES}
        self.assertGreaterEqual(sum(1 for n in before.values() if n), 10, before)

        sam.post(path + "/delete", {"title": "Filipinas"}, 403)
        for wrong in ({}, {"title": "filipinas"}, {"title": ["Filipinas"]}):
            alex.post(path + "/delete", wrong, 400)
        self.assertEqual(alex.post(path + "/delete", {"title": " Filipinas "}), {})

        alex.get(path, 404)
        sam.get(path, 404)
        alex.post(path + "/delete", {"title": "Filipinas"}, 404)
        self.assertEqual([t["id"] for t in alex.post("/api/session")["trips"]], [copy, kept])
        self.assertEqual(sam.post("/api/session")["trips"], [])
        self.assertEqual(alex.get("/api/trips/" + copy)["title"], "Copia")
        self.assertEqual(alex.get(kept_path)["title"], "Se queda")
        with closing(store.connect(self.db_path)) as db:
            left = {t: n for t in store.TRIP_TABLES
                    if (n := db.execute(f"SELECT count(*) FROM {t} WHERE trip=?", (trip,)).fetchone()[0])}
            self.assertEqual(left, {})
            self.assertIsNone(db.execute("SELECT 1 FROM trips WHERE id=?", (trip,)).fetchone())
            self.assertEqual(db.execute("SELECT count(*) FROM trip_duplicates WHERE source=? OR destination=?",
                                        (trip, trip)).fetchone()[0], 0)
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual([r[0] for r in db.execute("SELECT sha FROM wallet_files")], [shared])
        self.assertEqual(alex.post("/api/trips/" + copy + "/delete", {"title": "Copia"}), {})
        self.assertEqual([t["id"] for t in alex.post("/api/session")["trips"]], [kept])

    def test_every_table_that_belongs_to_a_trip_is_deleted_with_it(self):
        with closing(store.connect(":memory:")) as db:
            store.initialize(db)
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")]
            with_trip = {t for t in tables
                         if "trip" in [c[1] for c in db.execute(f"PRAGMA table_info({t})")]}
            self.assertEqual(with_trip, set(store.TRIP_TABLES))
            self.assertEqual(len(store.TRIP_TABLES), len(set(store.TRIP_TABLES)))
            for table in sorted(set(tables) - with_trip - {"trips"}):
                for fk in db.execute(f"PRAGMA foreign_key_list({table})"):
                    if fk["table"] in with_trip | {"trips"} and table != "trip_duplicates":
                        with self.subTest(table=table, parent=fk["table"]):
                            self.assertEqual(fk["on_delete"], "CASCADE")


if __name__ == "__main__":
    unittest.main()
