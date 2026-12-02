import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import ThreadingHTTPServer
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
import zipfile

import server
import store
import wallet
from test_trip import Browser
from wallet_fixture import archive, sample_pass

GOOGLE = "https://pay.google.com/gp/v/save/aGVhZGVy.cHJpdmF0ZQ.c2lnbmF0dXJl"


class Wallet(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw = sample_pass()

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "wallet.db"
        with closing(store.connect(self.db)) as db:
            store.initialize(db)
        app = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        app.db_path = self.db
        self.addCleanup(app.server_close)
        threading.Thread(target=app.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(app.shutdown)
        self.alex, self.noa, self.sam = (Browser(app.server_port) for _ in range(3))
        self.trip = "/api/trips/" + self.alex.post("/api/demo")["id"]
        for person, member in ((self.noa, "noa"), (self.sam, "sam")):
            token = self.alex.post(self.trip + "/invite", {"member": member})["token"]
            person.post("/api/join", {"token": token})
        self.path = self.trip + "/bookings/" + self.alex.post(self.trip + "/bookings", {
            "kind": "ferry", "date": "2027-02-11", "from": "A", "to": "B", "depart": "14:00",
            "travelers": ["noa", "sam"]})["id"] + "/wallet"
        self.file = {"version": 0, "kind": "apple", "value": base64.b64encode(self.raw).decode()}

    def test_owner_reader_dedup_removal_conflicts_and_private_exports(self):
        self.alex.get(self.path, 404)
        self.alex.post(self.path, self.file, 404)
        self.assertFalse(self.noa.get(self.path)["apple"])
        with ThreadPoolExecutor(2) as pool:
            states = list(pool.map(lambda person: person.post(self.path, self.file), (self.noa, self.sam)))
        self.assertEqual(states, [{"version": 1, "apple": True, "google": False}] * 2)
        self.assertEqual(self.noa.post(self.path, self.file), states[0])
        self.assertEqual(self.noa.get(self.path + "/apple.pkpass"), self.raw)
        self.assertEqual(self.sam.get(self.path + "/apple.pkpass"), self.raw)
        self.noa.post(self.path, {"version": 0, "kind": "google", "value": GOOGLE}, 409)
        self.noa.post(self.path, {"version": 1, "kind": "google", "value": GOOGLE})
        self.assertEqual(self.noa.get(self.path + "/google"), {"url": GOOGLE})
        self.sam.get(self.path + "/google", 404)
        self.assertFalse(self.sam.get(self.path)["google"])
        self.alex.get(self.path + "/google", 404)
        self.alex.get(self.path + "/apple.pkpass", 404)
        public = "/s/" + self.alex.post(self.trip + "/share")["share"]
        before = [self.noa.get(public), self.noa.get(public + "/calendar.ics"), self.noa.get(self.trip + "/offline"),
                  json.dumps(self.noa.get(self.trip)).encode()]
        with zipfile.ZipFile(io.BytesIO(self.noa.get(self.trip + "/export.zip"))) as exported:
            before.extend(exported.read(n) for n in exported.namelist())
        for content in before:
            self.assertNotIn(GOOGLE.encode(), content)
            self.assertNotIn(b"pase.pkpass", content)
            self.assertNotIn(self.raw, content)
        with closing(store.connect(self.db)) as db:
            self.assertEqual(tuple(db.execute("SELECT count(*),sum(length(content)) FROM wallet_files").fetchone()),
                             (1, len(self.raw)))
            self.noa.post(self.path, {"version": 2, "kind": "apple", "value": None})
            self.noa.get(self.path + "/apple.pkpass", 404)
            self.assertEqual(self.sam.get(self.path + "/apple.pkpass"), self.raw)
            self.sam.post(self.path, {"version": 1, "kind": "apple", "value": None})
            self.sam.post(self.path, self.file, 409)
            self.assertEqual(db.execute("SELECT count(*) FROM wallet_files").fetchone()[0], 0)
            self.assertEqual(self.noa.get(self.path + "/google"), {"url": GOOGLE})
            self.noa.post(self.path, {"version": 3, "kind": "google", "value": None})

    def test_malformed_packages_links_and_permission_on_each_read(self):
        with zipfile.ZipFile(io.BytesIO(self.raw)) as source:
            parts = {n: source.read(n) for n in source.namelist()}
        for raw in (b"", archive({**parts, "icon.png": b"different"}), archive({**parts, "signature": b"x"}),
                    archive({**parts, "manifest.json": parts["manifest.json"] + b" "}), archive({**parts, "../a": b""})):
            with self.subTest(size=len(raw)), self.assertRaises(store.Problem):
                wallet.apple_bytes(base64.b64encode(raw).decode())
        self.noa.post(self.path, self.file)
        for value in ("https://other.invalid/gp/v/save/a.b.c", GOOGLE + "?redir=external", GOOGLE + "\r\n",
                      GOOGLE.replace("pay.google.com", "user@pay.google.com"), GOOGLE.replace("https:", "http:")):
            self.noa.post(self.path, {"version": 1, "kind": "google", "value": value}, 400)
        self.sam.post(self.path, {**self.file, "member": "noa"}, 400)
        with closing(store.connect(self.db)) as db:
            db.execute("""UPDATE bookings SET data=json_set(data,'$.travelers',json('["sam"]')) WHERE trip=? AND id=?""",
                       (self.trip.split("/")[-1], self.path.split("/")[-2]))
        self.noa.get(self.path + "/apple.pkpass", 404)
        self.sam.get(self.path + "/apple.pkpass", 404)
