from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
import json
import os
import threading
import time
import unittest

import device_push as push
import notifications
import recovery
import server
import store
from test_trip import Browser

try:
    import http_ece
    import jwt
    from cryptography.hazmat.primitives.asymmetric import ec
except ImportError:
    http_ece = None


@unittest.skipUnless(http_ece, "Web Push requiere http-ece, PyJWT y cryptography")
class DevicePush(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "viajes.db"
        self.db = store.connect(self.path)
        self.addCleanup(self.db.close)
        store.initialize(self.db)
        app = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.addCleanup(app.server_close)
        self.config = push.Config(push.encode(os.urandom(32)), "mailto:pruebas@example.invalid")
        app.db_path, app.push = self.path, self.config
        threading.Thread(target=app.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(app.shutdown)
        self.alex = Browser(app.server_port)
        self.trip = self.alex.post("/api/demo")["id"]
        self.root = "/api/trips/" + self.trip
        self.api = self.root + "/device-push"
        self.private = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)
        self.data = {"action": "save", "device": store.key(), "vapid": self.config.public,
                     "endpoint": "https://fcm.googleapis.com/fcm/send/fictional-token",
                     "p256dh": push.encode(push.public_bytes(self.private.public_key())), "auth": push.encode(self.auth),
                     "lead": 60, "changes": True, "kinds": ["flight"]}
        self.now = int(time.time())

    def change(self):
        for message in ("m01", "m02", "m03"):
            self.alex.post(self.root + "/replay/" + message)
        self.alex.post(self.root + "/changes/m03/approve")

    def tick(self, delta=0):
        push.tick(self.path, self.config, "local", now=self.now + delta)

    def state(self):
        return [r[0] for r in self.db.execute("SELECT state FROM push_outbox ORDER BY rowid")]

    def test_encrypted_changes_scoped_once_and_clickable(self):
        sam, luz = Browser(self.alex.port), Browser(self.alex.port)
        for actor, name in ((sam, "sam"), (luz, "luz")):
            actor.post("/api/join", {"token": self.alex.post(self.root + "/invite", {"member": name})["token"]})
        endpoints = set()
        for actor, name in ((self.alex, "alex"), (sam, "sam"), (luz, "luz")):
            data = dict(self.data, device=store.key(), endpoint=self.data["endpoint"] + name)
            actor.post(self.api, data)
            if name != "luz":
                endpoints.add(data["endpoint"].split(".com")[1])
        self.change()
        calls = []
        def connection(host, timeout):
            self.assertEqual(host, "fcm.googleapis.com")
            conn = Mock()
            conn.request.side_effect = lambda *args: calls.append(args)
            conn.getresponse.return_value.status = 201
            return conn
        with patch("device_push.http.client.HTTPSConnection", side_effect=connection):
            with ThreadPoolExecutor(2) as pool:
                list(pool.map(self.tick, [0, 0]))
            self.tick()
        self.assertEqual(len(calls), 2)
        self.assertEqual({r[1] for r in calls}, endpoints)
        self.assertEqual(self.state(), ["accepted", "accepted"])
        for method, _, body, headers in calls:
            self.assertEqual(method, "POST")
            token, public = headers["Authorization"].removeprefix("vapid t=").split(", k=")
            self.assertEqual(public, self.config.public)
            claims = jwt.decode(token, self.config.private.public_key(), algorithms=["ES256"],
                                audience="https://fcm.googleapis.com")
            self.assertEqual(claims["sub"], self.config.contact)
            self.assertLessEqual(claims["exp"] - self.now, 86400)
            self.assertNotIn(self.trip.encode(), body)
            clear = http_ece.decrypt(body, private_key=self.private, auth_secret=self.auth)
            self.assertEqual(json.loads(clear), {"kind": "change", "trip": self.trip, "id": headers["Topic"]})
            self.assertLessEqual(int(headers["TTL"]), 86401)
        self.assertEqual(calls[0][3]["Authorization"], calls[1][3]["Authorization"])

    def test_reminder_uses_personal_filters_before_network_handoff(self):
        self.alex.post(self.api, self.data)
        data = store.read_booking(self.db.execute("SELECT data FROM bookings WHERE trip=? AND id='flight-a'",
                                                   (self.trip,)).fetchone()[0])
        deadline, _ = notifications.milestone(data, "Asia/Manila")
        no_flight = dict(self.data, kinds=["car"])
        with patch("device_push.http.client.HTTPSConnection") as factory:
            self.alex.post(self.api, no_flight)
            push.tick(self.path, self.config, "local", deadline - 1800)
            factory.assert_not_called()
            self.alex.post(self.api, self.data)
            factory.return_value.connect.side_effect = lambda: self.alex.post(self.api, no_flight)
            push.tick(self.path, self.config, "local", deadline - 1800)
            factory.return_value.request.assert_not_called()
            factory.return_value.connect.side_effect = None
            self.alex.post(self.api, self.data)
            factory.return_value.getresponse.return_value.status = 201
            push.tick(self.path, self.config, "local", deadline - 1800)
            self.assertEqual(self.state(), ["accepted"])
            self.assertEqual(json.loads(http_ece.decrypt(factory.return_value.request.call_args.args[2],
                             private_key=self.private, auth_secret=self.auth))["kind"], "reminder")

    def test_cruise_push_opt_out_survives_a_ferry_scheduler(self):
        leg = {"kind": "cruise", "date": "2027-03-02", "from": "Coron", "to": "Manila", "depart": "16:00",
               "arrive": "22:00", "travelers": ["alex"]}
        bid = self.alex.post(self.root + "/bookings", leg)["id"]
        deadline = int(store.local_instant(leg["date"], leg["depart"], "Asia/Manila").timestamp())
        def queue():
            with self.db:
                self.db.execute("""INSERT INTO push_outbox(subscription,kind,ref,booking,deadline)
                                SELECT id,'reminder','legacy',?,? FROM push_subscriptions""", (bid, deadline))
        self.alex.post(self.api, {**self.data, "kinds": ["cruise"]})
        queue()
        self.assertEqual(self.state(), ["queued"])
        self.alex.post(self.api, {**self.data, "kinds": ["ferry"]})
        self.assertEqual(self.state(), [])
        queue()
        self.assertEqual(self.state(), [])

    def test_backoff_expiry_uncertainty_and_unregister(self):
        self.alex.post(self.api, self.data)
        self.change()
        with patch("device_push.http.client.HTTPSConnection") as factory:
            conn = factory.return_value
            reply = conn.getresponse.return_value
            reply.status = 429
            reply.getheader.return_value = "120"
            self.tick()
            self.tick(119)
            self.assertEqual(conn.request.call_count, 1)
            reply.status = 410
            self.tick(121)
            self.assertEqual(self.state(), [])
            self.assertEqual(self.alex.post(self.api, dict(self.data, action="status"))["state"], "off")
            self.alex.post(self.api, self.data)
            self.db.execute("""INSERT INTO push_outbox(subscription,kind,ref,booking,deadline)
                SELECT id,'change','test','flight-a',? FROM push_subscriptions""", (self.now + 1000,))
            conn.request.side_effect = TimeoutError
            self.tick()
            self.tick(90)
            self.assertEqual(conn.request.call_count, 3)
            self.assertEqual(self.state(), ["uncertain"])
            self.tick(1001)
            self.assertEqual(self.state(), [])

    def test_revocation_device_scope_restore_and_endpoints(self):
        self.alex.post(self.api, self.data)
        for endpoint in ("https://127.0.0.1/secret", self.data["endpoint"] + "?next=1",
                         "https://web.push.apple.com@localhost/abc", "http://fcm.googleapis.com/wp/x"):
            self.alex.post(self.api, dict(self.data, endpoint=endpoint), 400)
        self.alex.post(self.api, dict(self.data, p256dh=push.encode(bytes(65))), 400)
        self.alex.post(self.api, dict(self.data, device=store.key()), 409)
        self.change()
        restored = self.path.with_suffix(".copy")
        recovery.copy_database(self.path, restored, restore=True)
        with closing(store.connect(restored)) as copy:
            for table in ("push_subscriptions", "push_outbox"):
                self.assertEqual(copy.execute("SELECT count(*) FROM " + table).fetchone()[0], 0)
        principal = self.db.execute("SELECT principal FROM push_subscriptions").fetchone()[0]
        for grant in ("mobile", "desktop"):
            self.db.execute("INSERT INTO account_sessions VALUES(?,?,?,? ,0,?)",
                            (grant, principal, "account", grant, self.now + 3600))
        self.db.execute("UPDATE push_subscriptions SET grant_token='mobile', binding='account'")
        self.db.execute("UPDATE account_sessions SET expires=0 WHERE token='mobile'")
        with patch("device_push.http.client.HTTPSConnection") as factory:
            push.tick(self.path, self.config, "account", self.now)
            factory.assert_not_called()
        # The previous recovery client clears account_sessions on a copy with FK checks off.
        self.db.execute("PRAGMA foreign_keys=OFF")
        self.db.execute("DELETE FROM account_sessions WHERE token='mobile'")
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(self.state(), [])
        self.assertEqual(self.db.execute("SELECT count(*) FROM push_subscriptions").fetchone()[0], 0)
