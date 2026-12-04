"""Contrato HTTP de Account con un emisor local, claves efímeras y dos navegadores."""

import base64
import hashlib
import json
import secrets
import tempfile
import threading
import time
import unittest
from contextlib import closing
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

import identity
import inbound
import recovery
import server
import store

try:
    import jwt
    from cryptography.hazmat.primitives.asymmetric import ec
except ImportError:
    jwt = None


def query(url):
    return {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}


def p256_jwk(key, *, private=False):
    # JWK coordinates and the private scalar use the full width of P-256.
    def encode(number):
        return base64.urlsafe_b64encode(number.to_bytes(32, "big")).rstrip(b"=").decode("ascii")

    point = key.public_key().public_numbers()
    jwk = {"kty": "EC", "crv": "P-256", "x": encode(point.x), "y": encode(point.y)}
    if private:
        jwk["d"] = encode(key.private_numbers().private_value)
    return jwk


class Issuer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        lab = self.server
        issuer = lab.issuer
        if self.path == "/auth/v1/.well-known/openid-configuration":
            self.respond(
                {
                    "issuer": issuer,
                    "authorization_endpoint": issuer + "/oauth/authorize",
                    "token_endpoint": issuer + "/oauth/token",
                    "userinfo_endpoint": issuer + "/oauth/userinfo",
                    "jwks_uri": issuer + "/.well-known/jwks.json",
                }
            )
        elif self.path == "/auth/v1/.well-known/jwks.json":
            key = p256_jwk(lab.key)
            self.respond({"keys": [dict(key, kid=lab.kid, alg="ES256", use="sig")]})
        elif self.path == "/auth/v1/oauth/userinfo":
            info = lab.bearers.get(self.headers.get("Authorization"))
            self.respond(info or {}, 200 if info else 401)
        elif urlsplit(self.path).path == "/auth/v1/oauth/authorize":
            params = query(self.path)
            if (
                params.get("response_type"),
                params.get("code_challenge_method"),
                params.get("client_id"),
                params.get("scope"),
                params.get("redirect_uri"),
            ) != ("code", "S256", lab.client, "openid", lab.redirect):
                return self.respond({}, 400)
            code = secrets.token_urlsafe()
            lab.codes[code] = params
            self.send_response(303)
            self.send_header(
                "Location",
                lab.redirect
                + "?"
                + urlencode({"state": params["state"], "code": code}),
            )
            self.end_headers()
        else:
            self.respond({}, 404)

    def do_POST(self):
        lab = self.server
        params = {
            k: v[0]
            for k, v in parse_qs(
                self.rfile.read(int(self.headers["Content-Length"])).decode()
            ).items()
        }
        txn = lab.codes.pop(params.get("code"), None)
        verifier = params.get("code_verifier", "")
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode()
        )
        if (
            self.path != "/auth/v1/oauth/token"
            or not txn
            or (
                challenge,
                params.get("client_id"),
                params.get("client_secret"),
                params.get("redirect_uri"),
                params.get("grant_type"),
            )
            != (
                txn["code_challenge"],
                lab.client,
                lab.secret,
                lab.redirect,
                "authorization_code",
            )
        ):
            return self.respond({}, 400)
        now = int(time.time())
        common = {"iss": lab.issuer, "sub": lab.person, "exp": now + 3600, "iat": now}
        access = lab.sign(
            dict(
                common,
                aud="authenticated",
                client_id=lab.client,
                groups=["trippanel"],
                session_id=lab.sid,
            )
            | lab.access
        )
        fingerprint = (
            base64.urlsafe_b64encode(hashlib.sha256(access.encode()).digest()[:16])
            .rstrip(b"=")
            .decode()
        )
        id_token = lab.sign(
            dict(common, aud=[lab.client], nonce=txn["nonce"], at_hash=fingerprint)
            | lab.id_claims
        )
        lab.bearers["Bearer " + access] = {
            "sub": lab.person,
            "email": lab.email,
        } | lab.info
        self.respond(
            {"id_token": id_token, "access_token": access, "token_type": "Bearer"}
        )


class Client:
    def __init__(self, app):
        self.app = app
        self.cookies = {}

    def request(self, path, data=None, *, form=None, status=200, headers=None):
        cfg = self.app.provider.cfg
        fields = {
            "Host": urlsplit(cfg.origin).netloc,
            "Cookie": "; ".join(k + "=" + v for k, v in self.cookies.items()),
        }
        body = None
        if form is not None:
            body = urlencode(form)
            fields["Content-Type"] = "application/x-www-form-urlencoded"
        elif data is not None:
            body = json.dumps(data)
            fields.update({"Content-Type": "application/json", "Origin": cfg.origin})
        with closing(
            HTTPConnection("127.0.0.1", self.app.server_port, timeout=5)
        ) as conn:
            conn.request(
                "GET" if body is None else "POST", path, body, fields | (headers or {})
            )
            resp = conn.getresponse()
            raw = resp.read()
            assert resp.status == status, (resp.status, status, raw[:200])
            self.headers = resp.headers
            for value in resp.headers.get_all("Set-Cookie", []):
                for k, morsel in SimpleCookie(value).items():
                    if morsel["max-age"] == "0":
                        self.cookies.pop(k, None)
                    else:
                        self.cookies[k] = morsel.value
            return (
                json.loads(raw)
                if resp.headers.get_content_type() == "application/json"
                else raw
            )


@unittest.skipUnless(jwt, "Account requiere PyJWT y cryptography")
class Account(unittest.TestCase):
    def service(self, handler):
        http = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.addCleanup(http.server_close)
        threading.Thread(
            target=http.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        ).start()
        self.addCleanup(http.shutdown)
        return http

    def setUp(self):
        self.idp = self.service(Issuer)
        self.app = self.service(server.Handler)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app.db_path = Path(temp.name) / "trips.db"
        with closing(store.connect(self.app.db_path)) as db:
            store.initialize(db)
        lab = self.idp
        lab.issuer = "https://issuer.example/auth/v1"
        lab.client, lab.secret, lab.redirect = (
            "trippanel-test",
            secrets.token_urlsafe(),
            "https://trip.example/api/auth/callback",
        )
        lab.codes, lab.bearers, lab.access, lab.id_claims, lab.info = {}, {}, {}, {}, {}
        lab.email = "correo@example.invalid"
        lab.kid = "lab"
        lab.key = ec.generate_private_key(ec.SECP256R1())
        lab.sign = lambda claims: jwt.encode(
            claims, lab.key, algorithm="ES256", headers={"kid": lab.kid}
        )
        self.cfg = identity.Config(
            lab.issuer,
            lab.client,
            lab.secret,
            lab.redirect,
            "http://127.0.0.1:" + str(lab.server_port),
            "trippanel",
            7200,
            "",
        )
        self.app.provider = identity.Provider(self.cfg)

    def authorize(self, browser, data=None):
        url = browser.request("/api/auth/login", data or {})["url"]
        assert url.startswith(self.idp.issuer + "/oauth/authorize?")
        assert self.idp.secret not in url
        if data and data.get("invite"):
            assert data["invite"] not in url
        with closing(
            HTTPConnection("127.0.0.1", self.idp.server_port, timeout=5)
        ) as conn:
            u = urlsplit(url)
            conn.request("GET", u.path + "?" + u.query)
            resp = conn.getresponse()
            self.assertEqual(303, resp.status)
            return resp.headers["Location"].removeprefix(self.cfg.origin)

    def login(self, person, sid="device", data=None, status=303):
        b = Client(self.app)
        self.idp.person, self.idp.sid = person, sid
        b.request(self.authorize(b, data), status=status)
        return b

    def logout_token(self, **extra):
        now = int(time.time())
        return self.idp.sign(
            {
                "iss": self.cfg.issuer,
                "aud": self.cfg.client,
                "iat": now,
                "exp": now + 120,
                "jti": secrets.token_urlsafe(),
                "events": {identity.LOGOUT_EVENT: {}},
            }
            | extra
        )

    def test_view_session_changes_between_logins(self):
        first = self.login("alice")
        first_marker = first.request("/api/session", {})["viewSession"]
        self.assertEqual(first.request("/api/session"), {"viewSession": first_marker})
        second = self.login("alice")
        second_marker = second.request("/api/session")["viewSession"]
        self.assertNotEqual(first_marker, second_marker)
        first.request("/api/auth/logout", {})
        first.request("/api/session", status=401)
        self.assertEqual(second.request("/api/session"), {"viewSession": second_marker})

    def test_public_demo_and_closed_private_access(self):
        guest = Client(self.app)
        guest.cookies["tp_session"] = "old-browser"
        bootstrap = guest.request("/api/session", {})
        self.assertEqual(
            (False, [], "account"),
            (bootstrap["authenticated"], bootstrap["trips"], bootstrap["mode"]),
        )
        guest.request("/api/trips", {}, status=401)
        self.assertNotIn("viewSession", bootstrap)
        guest.request("/api/session", status=401)
        guest.request("/api/flight-history", status=401)
        guest.request(
            "/api/auth/login",
            {},
            status=403,
            headers={"Origin": "https://elsewhere.example"},
        )
        guest.request("/api/session", {}, status=403, headers={"Host": "localhost"})
        guest.request("/healthz", headers={"Host": "127.0.0.1:8765"})
        for step in range(5):
            html = guest.request("/demo?paso=" + str(step)).decode()
            self.assertIn("Filipinas", html)
        self.assertIn("13:00", html)
        self.assertIn("15:40", html)
        self.assertNotIn("FICT-A7", html)
        self.assertTrue(guest.request("/demo/billete-ferry.pdf").startswith(b"%PDF"))
        with closing(store.connect(self.app.db_path)) as db:
            self.assertEqual(0, db.execute("SELECT count(*) FROM trips").fetchone()[0])

    def test_identity_survives_devices_and_invitation_is_single_use(self):
        alice = self.login("alice", "first", {"create": True})
        self.assertEqual("/?crear=1", alice.headers["Location"])
        cookie = next(
            v
            for v in alice.headers.get_all("Set-Cookie")
            if v.startswith("__Host-tp_account=")
        )
        for flag in ("Path=/", "HttpOnly", "Secure", "SameSite=Lax"):
            self.assertIn(flag, cookie)
        self.assertNotIn("Domain=", cookie)
        trip = alice.request(
            "/api/trips",
            {
                "title": "Viaje privado",
                "name": "A",
                "date": "2027-04-01",
                "timezone": "UTC",
            },
        )["id"]
        path = "/api/trips/" + trip
        invite = alice.request(path + "/invite", {"name": "B", "role": "viewer"})[
            "token"
        ]
        bob = self.login("bob", data={"invite": invite})
        self.assertEqual("/#invite=" + invite, bob.headers["Location"])
        bob.request(path, status=404)
        bob.request("/api/join", {"token": invite})
        bob.request(path + "/invite", {"member": "new"}, status=403)
        self.login("other").request("/api/join", {"token": invite}, status=404)
        self.idp.email = "nuevo@example.invalid"
        other_device = self.login("alice", "second")
        self.assertEqual(alice.request(path)["me"], other_device.request(path)["me"])
        booking = alice.request(path + "/bookings", {
            "kind": "flight", "date": "2020-02-01", "depart": "11:00", "flightNumber": "TP42",
            "from": "Cebú", "to": "Coron", "travelers": [alice.request(path)["me"], bob.request(path)["me"]],
        })["id"]
        alice.request(path + "/bookings/" + booking + "/flight-outcome", {"state": "flown", "revision": 0, "version": 0})
        self.assertEqual(other_device.request("/api/flight-history")["rows"][0]["state"], "flown")
        self.assertEqual(bob.request("/api/flight-history")["rows"][0]["state"], "pending")
        self.assertNotIn("Viaje privado", bob.request("/demo").decode())
        alice.request("/api/auth/logout", {})
        alice.request(path, status=401)
        alice.request("/api/flight-history", status=401)
        self.assertEqual(
            trip, other_device.request("/api/session", {})["trips"][0]["id"]
        )
        self.assertEqual(trip, bob.request("/api/session", {})["trips"][0]["id"])
        self.app.provider = identity.Provider(self.cfg)
        self.assertEqual(trip, other_device.request(path)["id"])

    def test_restore_requires_fresh_login_and_keeps_membership(self):
        owner = self.login("alice")
        trip = owner.request("/api/demo", {})["id"]
        pending = Client(self.app)
        callback = self.authorize(pending)
        snapshot = self.app.db_path.with_name("backup.db")
        restored = self.app.db_path.with_name("restored.db")
        recovery.copy_database(self.app.db_path, snapshot)
        recovery.copy_database(snapshot, restored, restore=True)
        self.app.db_path = restored
        owner.request("/api/trips/" + trip, status=401)
        pending.request(callback, status=400)
        self.assertEqual(
            trip, self.login("alice").request("/api/session", {})["trips"][0]["id"]
        )

    @patch.dict("os.environ", {"TRIPPANEL_MAIL_DOMAIN": "example.invalid"})
    def test_restore_requires_reissuing_delegated_access(self):
        owner = self.login("alice")
        path = "/api/trips/" + owner.request("/api/demo", {})["id"]
        guest = Client(self.app)
        invite = owner.request(path + "/invite", {"member": "noa"})["token"]
        public = "/s/" + owner.request(path + "/share", {})["share"]
        grant = {"label": "agenda", "scopes": ["read"]}
        key = owner.request(path + "/credentials", grant)
        alias = owner.request(path + "/mail/address", {"enabled": True})["address"]
        sender = {"sender": "vuelos@example.invalid"}
        self.assertEqual(owner.request(path + "/mail-rule/flight-a", sender), sender)

        def list_tools(token, status):
            return guest.request("/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                 headers={"Authorization": "Bearer " + token,
                                          "Accept": "application/json, text/event-stream"}, status=status)

        calendar = guest.request(public + "/calendar.ics")
        self.assertIn("tools", list_tools(key["token"], 200)["result"])
        snapshot = self.app.db_path.with_name("backup.db")
        restored = self.app.db_path.with_name("restored.db")
        recovery.copy_database(self.app.db_path, snapshot)
        self.login("bob").request("/api/join", {"token": invite})
        owner.request(path + "/share", {"revoke": True})
        owner.request(path + "/credentials/" + key["id"] + "/revoke", {})
        owner.request(path + "/mail/address", {"enabled": False})
        owner.request(path + "/mail-rule/flight-a", {"sender": ""})

        recovery.copy_database(snapshot, restored, restore=True)
        self.app.db_path = restored
        owner = self.login("alice")
        viewer = self.login("bob")
        viewer.request("/api/join", {"token": invite}, status=404)
        guest.request(public, status=404)
        guest.request(public + "/calendar.ics", status=404)
        list_tools(key["token"], 401)
        self.assertIsNone(owner.request(path + "/mail")["address"])
        self.assertEqual(owner.request(path + "/mail-rule/flight-a"), {"sender": ""})
        with closing(store.connect(restored)) as db, self.assertRaises(store.Problem) as denied:
            inbound.deliver(db, alias, b"")
        self.assertEqual(denied.exception.status, 404)

        renewed = owner.request(path + "/invite", {"member": "noa"})["token"]
        viewer.request("/api/join", {"token": renewed})
        self.assertEqual(viewer.request(path)["me"], "noa")
        share = owner.request(path + "/share", {})["share"]
        self.assertEqual(guest.request("/s/" + share + "/calendar.ics"), calendar)
        list_tools(owner.request(path + "/credentials", grant)["token"], 200)
        self.assertNotEqual(owner.request(path + "/mail/address", {"enabled": True})["address"], alias)

    def test_state_one_use_and_browser_binding(self):
        a, b = Client(self.app), Client(self.app)
        callback = self.authorize(a)
        cookies = a.cookies.copy()
        b.request(callback, status=400)
        self.idp.person, self.idp.sid = "alice", "device"
        a.request(callback, status=303)
        b.cookies.update(cookies)
        b.request(callback, status=400)
        self.assertFalse(b.request("/api/session", {})["authenticated"])

    def test_rotation_of_provider_signing_key(self):
        self.login("alice")
        self.idp.kid = "second"
        self.idp.key = ec.generate_private_key(ec.SECP256R1())
        alice = self.login("alice")
        self.assertTrue(alice.request("/api/session", {})["authenticated"])

    def test_requires_signed_claims_and_matching_userinfo(self):
        for target, modification in [
            ("access", {"groups": [], "user_metadata": {"groups": ["trippanel"]}}),
            ("access", {"client_id": "another"}),
            ("access", {"sub": "different"}),
            ("access", {"aud": "another"}),
            ("access", {"exp": int(time.time()) - 1}),
            ("access", {"iss": self.cfg.issuer[:-1]}),
            ("id_claims", {"aud": "another"}),
            ("id_claims", {"nonce": "another"}),
            ("id_claims", {"at_hash": "another"}),
            ("info", {"sub": "different"}),
        ]:
            with self.subTest(claim=modification):
                setattr(self.idp, target, modification)
                b = self.login("alice", status=403)
                self.assertFalse(b.request("/api/session", {})["authenticated"])
                setattr(self.idp, target, {})
        self.idp.sign = lambda claims: jwt.encode(
            claims,
            ec.generate_private_key(ec.SECP256R1()),
            algorithm="ES256",
            headers={"kid": "lab"},
        )
        self.login("alice", status=403)

    def test_backchannel_scopes_and_defers_delegated_channels(self):
        first = self.login("alice", "first")
        second = self.login("alice", "second")
        other = self.login("bob", "third")
        trip = first.request("/api/demo", {})["id"]
        token = first.request(
            "/api/trips/" + trip + "/credentials",
            {"label": "agenda", "scopes": ["read"]},
        )["token"]
        with patch.dict("os.environ", {"TRIPPANEL_MAIL_DOMAIN": "example.invalid"}):
            alias = first.request(
                "/api/trips/" + trip + "/mail/address", {"enabled": True}
            )["address"]

        def rpc(status):
            Client(self.app).request(
                "/mcp",
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
                status=status,
                headers={
                    "Authorization": "Bearer " + token,
                    "Accept": "application/json, text/event-stream",
                },
            )

        def revoke(signed, status=200):
            Client(self.app).request(
                "/api/auth/backchannel", form={"logout_token": signed}, status=status
            )

        revoke(self.logout_token(sub="alice", sid="third"))
        revoke(self.logout_token(sid="first", nonce="invalid"), 400)
        revoke(self.logout_token(sid="first"))
        self.assertFalse(first.request("/api/session", {})["authenticated"])
        self.assertTrue(second.request("/api/session", {})["authenticated"])
        rpc(200)
        message = self.logout_token(sub="alice")
        revoke(message)
        self.app.provider = identity.Provider(self.cfg)
        revoke(message)
        self.assertFalse(second.request("/api/session", {})["authenticated"])
        self.assertTrue(other.request("/api/session", {})["authenticated"])
        rpc(401)
        with (
            patch("identity.Config.environment", return_value=self.cfg),
            patch.dict("os.environ", {"TRIPPANEL_MAIL_DOMAIN": "example.invalid"}),
            closing(store.connect(self.app.db_path)) as db,
        ):
            with self.assertRaises(store.Problem) as denied:
                inbound.deliver(db, alias, b"Subject: Example\r\n\r\nExample")
            self.assertEqual(503, denied.exception.status)

    def test_logout_during_exchange_and_session_expiry(self):
        browser = Client(self.app)
        callback = self.authorize(browser)
        self.idp.person, self.idp.sid = "alice", "first"
        real_exchange = self.app.provider.exchange

        def interleaved(code, row):
            result = real_exchange(code, row)
            second_browser = Client(self.app)
            second_browser.cookies = browser.cookies.copy()
            second_browser.request("/api/auth/logout", {})
            return result

        with patch.object(self.app.provider, "exchange", side_effect=interleaved):
            browser.request(callback, status=403)
        b = self.login("alice")
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE account_sessions SET expires=unixepoch()")
        self.assertFalse(b.request("/api/session", {})["authenticated"])
        b.request("/api/demo", {}, status=401)

    def test_issuer_pads_p256_coordinates(self):
        # The y coordinate of this synthetic test point begins with zero.
        key = ec.derive_private_key(43, ec.SECP256R1())
        self.assertEqual(len(jwt.utils.base64url_decode(p256_jwk(key)["y"])), 32)
        self.assertNotIn("d", p256_jwk(key))
        self.assertEqual(len(jwt.utils.base64url_decode(p256_jwk(key, private=True)["d"])), 32)
        self.idp.key = key
        self.login("alice")


class Configuration(unittest.TestCase):
    def test_partial_configuration_fails_closed(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertIsNone(identity.Config.environment())
        for env in (
            {"TRIPPANEL_AUTH_MODE": "account"},
            {"TRIPPANEL_OIDC_CLIENT_ID": "partial"},
            {"TRIPPANEL_AUTH_MODE": "local", "TRIPPANEL_OIDC_CLIENT_ID": "partial"},
        ):
            with (
                self.subTest(env=env),
                patch.dict("os.environ", env, clear=True),
                self.assertRaises(ValueError),
            ):
                identity.Config.environment()


if __name__ == "__main__":
    if jwt is None:
        raise SystemExit("Faltan las dependencias de Account en la imagen.")
    unittest.main()
