"""Consentimiento real contra el emisor efímero de Account y un cliente público sin secreto."""

import base64
import hashlib
import os
import re
import unittest
from contextlib import closing
import recovery
import store
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

import mcp_oauth
import test_account


class Registration(unittest.TestCase):
    def test_exact_callback(self):
        for uri in ["http://external.test/app", "https://app.test/return#hash", "https://app.test/return?x=y",
                    "https://*.example.org/authorize", "https://example.org/*"]:
            with patch.dict(os.environ, {"TRIPPANEL_MCP_CLIENTS": '{"demo":"' + uri + '"}'}), self.assertRaises(ValueError):
                mcp_oauth.registrations()
        with patch.dict(os.environ, {"TRIPPANEL_MCP_CLIENTS": '{"demo":"http://127.0.0.1:8312/return"}'}):
            self.assertEqual(mcp_oauth.registrations()["demo"], "http://127.0.0.1:8312/return")
        duplicated = '{"demo":"https://first.example/cb","demo":"https://second.example/cb"}'
        with patch.dict(os.environ, {"TRIPPANEL_MCP_CLIENTS": duplicated}), self.assertRaises(ValueError):
            mcp_oauth.registrations()


@unittest.skipUnless(test_account.jwt, "Account requiere PyJWT y cryptography")
class Consent(unittest.TestCase):
    service = test_account.Account.service
    login = test_account.Account.login
    authorize = test_account.Account.authorize
    consent = test_account.Account.consent

    def setUp(self):
        test_account.Account.setUp(self)
        self.app.mcp_clients = {"demo": "https://client.example/return"}
        self.owner = self.login("alex")
        self.trip = self.owner.request("/api/trips", {
            "title": "Viaje a Lisboa", "name": "Alex", "date": "2027-01-01", "timezone": "Europe/Lisbon"})["id"]
        self.verifier = "z" * 48
        challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).decode().rstrip("=")
        self.query = dict(resource=self.cfg.origin + "/mcp", client_id="demo",
                          redirect_uri=self.app.mcp_clients["demo"], code_challenge=challenge,
                          code_challenge_method="S256", state="cliente 1", response_type="code", scope="read")
        self.path = mcp_oauth.AUTHORIZE + "?" + urlencode(self.query)

    def approval(self, browser, path):
        page = browser.request(path).decode()
        scopes = parse_qs(urlsplit(path).query).get("scope", ["read"])[0].split()
        return dict(trip=self.trip, allow="yes", scopes=scopes, confirm=re.search(r'data-confirm="(.*?)"', page)[1])

    def connect(self, browser, person):
        start = browser.request(self.path, self.approval(browser, self.path))
        self.idp.person, self.idp.sid = person, "session-" + person
        browser.request(self.consent(start["url"]), status=303)
        location = browser.headers["Location"]
        self.assertTrue(location.startswith(self.app.mcp_clients["demo"] + "?"))
        result = test_account.query(location)
        self.assertEqual(result["state"], self.query["state"])
        self.assertEqual(result["iss"], self.cfg.origin)
        return {**{key: self.query[key] for key in ("resource", "client_id", "redirect_uri")},
                "code": result["code"], "code_verifier": self.verifier, "grant_type": "authorization_code"}

    def rpc(self, token, status=200):
        return self.owner.request("/mcp", {"id": 7, "jsonrpc": "2.0", "method": "tools/list"}, status=status,
                                  headers={"Accept": "application/json, text/event-stream", "Authorization": "Bearer " + token})

    def test_registration_uses_only_operator_approved_data(self):
        guest = test_account.Client(self.app)
        info = guest.request(mcp_oauth.METADATA)
        self.assertEqual(info["registration_endpoint"], self.cfg.origin + mcp_oauth.REGISTER)
        self.assertEqual(guest.request(mcp_oauth.RESOURCE), guest.request(mcp_oauth.RESOURCE_ROOT))
        callback = self.query["redirect_uri"]
        data = {"redirect_uris": [callback], "client_name": "Otro nombre", "logo_uri": "https://other.example/image",
                "response_types": ["code"], "grant_types": ["authorization_code", "refresh_token"]}
        registered = guest.request(mcp_oauth.REGISTER, data, status=201)
        self.assertEqual(registered, {"client_id": "demo", "redirect_uris": [callback], "scope": "read",
                                     "response_types": ["code"], "grant_types": ["authorization_code"],
                                     "token_endpoint_auth_method": "none"})
        self.assertEqual(guest.request(mcp_oauth.REGISTER, data, status=201), registered)
        for redirects in (None, [], callback, [callback + "/"], [callback, callback], ["https://other.example/cb"]):
            reply = guest.request(mcp_oauth.REGISTER, data | {"redirect_uris": redirects}, status=400)
            self.assertEqual(reply, {"error": "invalid_redirect_uri"})
        for change in ({"token_endpoint_auth_method": "client_secret_post"}, {"client_id": "custom"},
                       {"client_secret": "unused"}, {"grant_types": ["password"]}, {"response_types": ["token"]},
                       {"scope": "read delete"}, {"scope": []}):
            reply = guest.request(mcp_oauth.REGISTER, data | change, status=400)
            self.assertEqual(reply, {"error": "invalid_client_metadata"})
        guest.request(mcp_oauth.REGISTER, data | {"extra": "n" * 8192}, status=400)
        guest.request(mcp_oauth.REGISTER, form={"redirect_uris": callback}, status=400)
        self.assertEqual(self.app.mcp_clients, {"demo": callback})
        self.assertEqual(self.owner.request("/api/credentials")["credentials"], [])
        # Dos clientes pueden compartir destino con credenciales estáticas. No se puede inferir cuál es.
        self.app.mcp_clients["other"] = callback
        self.assertEqual(guest.request(mcp_oauth.REGISTER, data, status=400), {"error": "invalid_redirect_uri"})
        self.assertEqual(self.owner.request(mcp_oauth.TOKEN, form=self.connect(self.owner, "alex"))["scope"], "read")

    def test_public_client_contract_with_canonical_https_issuer(self):
        # Los hosts son ficticios. Verifica el contrato entregado al cliente, sin asumir
        # que el servicio de un tercero ha probado ni aceptado el retorno.
        client = test_account.Client(self.app)
        client.request("/mcp", status=401)
        discovery = re.search(r'resource_metadata="([^"]+)"', client.headers["WWW-Authenticate"])[1]
        self.assertEqual(discovery, self.cfg.origin + mcp_oauth.RESOURCE)
        resource = client.request(urlsplit(discovery).path)
        metadata = client.request(mcp_oauth.METADATA)
        self.assertEqual(resource["authorization_servers"], [metadata["issuer"]])
        self.assertEqual(metadata["issuer"], self.cfg.origin)
        self.assertEqual(resource["resource"], self.query["resource"])
        self.assertEqual(metadata["token_endpoint_auth_methods_supported"], ["none"])
        self.assertTrue(metadata["authorization_response_iss_parameter_supported"])
        self.assertIn("S256", metadata["code_challenge_methods_supported"])
        self.assertEqual(resource["scopes_supported"], metadata["scopes_supported"])
        self.assertEqual(set(resource["scopes_supported"]), {"read", "contribute", "review"})
        self.assertFalse(metadata.get("client_id_metadata_document_supported"))
        for field in ("token_endpoint", "registration_endpoint", "authorization_endpoint"):
            self.assertTrue(metadata[field].startswith(self.cfg.origin + "/"))
        denied = self.owner.request(self.path, {"allow": "no"})
        response = test_account.query(denied["url"])
        self.assertEqual(response, {"error": "access_denied", "state": self.query["state"], "iss": metadata["issuer"]})
        self.assertEqual(self.owner.request("/api/credentials")["credentials"], [])

    def test_consent_informs_before_account_confirmation(self):
        page = self.owner.request(self.path).decode()
        for phrase in ("una hora", "un viaje", "Mis viajes", "confirmarás tu identidad en Account",
                       self.query["redirect_uri"]):
            self.assertIn(phrase, page)
        self.owner.request("/?lang=en")
        page = self.owner.request(self.path).decode()
        for phrase in ("one hour", "one trip", "My trips", "confirm your identity in Account"):
            self.assertIn(phrase, page)
        self.assertNotIn(self.trip, test_account.Client(self.app).request(self.path).decode())

    def test_no_grant_after_role_or_client_change(self):
        self.path = self.path.replace("scope=read", "scope=read+review")
        form = self.connect(self.owner, "alex")
        self.app.mcp_clients["demo"] = "https://client.example/new"
        self.assertEqual(self.owner.request(mcp_oauth.TOKEN, form=form, status=400), {"error": "invalid_grant"})
        self.app.mcp_clients["demo"] = self.query["redirect_uri"]
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE members SET role='viewer' WHERE trip=?", (self.trip,))
        self.assertEqual(self.owner.request(mcp_oauth.TOKEN, form=form, status=400), {"error": "invalid_grant"})
        self.assertEqual(self.owner.request("/api/credentials")["credentials"], [])

    def test_lost_membership_hides_trip_title_and_removes_access(self):
        reader = self.login("sam", sid="other")
        invite = self.owner.request("/api/trips/" + self.trip + "/invite", {"name": "Sam", "role": "viewer"})
        reader.request("/api/join", {"token": invite["token"]})
        token = reader.request(mcp_oauth.TOKEN, form=self.connect(reader, "sam"))["access_token"]
        self.rpc(token)
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE members SET session=NULL WHERE trip=? AND role='viewer'", (self.trip,))
        self.rpc(token, 401)
        entry, = reader.request("/api/credentials")["credentials"]
        self.assertEqual((entry["tripTitle"], entry["effectiveScopes"], entry["status"]), (None, [], "suspended"))
        self.assertEqual(entry["recovery"], "membership")
        reader.request("/api/credentials/" + entry["id"] + "/revoke", {})
        self.assertEqual(reader.request("/api/credentials")["credentials"], [])

    def test_discovery_scope_pkce_and_revoke(self):
        self.rpc("none", 401)
        self.assertIn(self.cfg.origin + mcp_oauth.RESOURCE, self.owner.headers["WWW-Authenticate"])
        self.assertEqual(self.owner.request(mcp_oauth.RESOURCE)["resource"], self.query["resource"])
        self.assertEqual(self.owner.request(mcp_oauth.METADATA)["code_challenge_methods_supported"], ["S256"])
        form = self.connect(self.owner, "alex")
        for change in ({"client_secret": "unused"}, {"client_assertion": "unused"}):
            self.assertEqual(self.owner.request(mcp_oauth.TOKEN, form=form | change, status=400),
                             {"error": "invalid_client"})
        self.owner.request(mcp_oauth.TOKEN, form=form, headers={"Authorization": "Basic invalid"}, status=400)
        self.assertEqual(self.owner.request(mcp_oauth.TOKEN, form={"grant_type": "refresh_token"}, status=400),
                         {"error": "unsupported_grant_type"})
        for change in [{"resource": "https://else.example/mcp"}, {"redirect_uri": "https://else.example/"},
                       {"client_id": "otro"}, {"code_verifier": "b" * 48}]:
            self.owner.request(mcp_oauth.TOKEN, form=form | change, status=400)
        response = self.owner.request(mcp_oauth.TOKEN, form=form)
        self.assertNotIn("refresh_token", response)
        self.assertEqual(response["expires_in"], 3600)
        token = response["access_token"]
        self.owner.request(mcp_oauth.TOKEN, form=form, status=400)
        tools = {tool["name"] for tool in self.rpc(token)["result"]["tools"]}
        self.assertIn("get_itinerary", tools)
        self.assertTrue({"create_trip", "add_booking", "approve_change"}.isdisjoint(tools))
        self.owner.request("/api/demo", {})
        listed = self.owner.request("/mcp", {"id": 8, "jsonrpc": "2.0", "method": "tools/call",
                                    "params": {"name": "list_trips", "arguments": {}}},
                                    headers={"Accept": "application/json, text/event-stream", "Authorization": "Bearer " + token})
        self.assertEqual([self.trip], [t["id"] for t in listed["result"]["structuredContent"]["trips"]])
        credentials = self.owner.request("/api/credentials")["credentials"]
        self.assertEqual([(c["trip"], c["scopes"]) for c in credentials], [(self.trip, ["read"])])
        self.assertEqual(credentials[0]["kind"], "oauth")
        self.assertEqual(credentials[0]["effectiveScopes"], ["read"])
        self.assertEqual(credentials[0]["status"], "active")
        self.assertIsNotNone(credentials[0]["used"])
        self.owner.request("/api/credentials/" + credentials[0]["id"] + "/revoke", {})
        self.rpc(token, 401)

    def test_expiry_role_change_and_restore(self):
        form = self.connect(self.owner, "alex")
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE mcp_grants SET expires=unixepoch()-1")
        self.owner.request(mcp_oauth.TOKEN, form=form, status=400)
        self.path = self.path.replace("scope=read", "scope=read+review")
        token = self.owner.request(mcp_oauth.TOKEN, form=self.connect(self.owner, "alex"))["access_token"]
        self.assertIn("approve_change", {tool["name"] for tool in self.rpc(token)["result"]["tools"]})
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE members SET role='viewer' WHERE trip=?", (self.trip,))
        self.assertNotIn("approve_change", {tool["name"] for tool in self.rpc(token)["result"]["tools"]})
        entry, = self.owner.request("/api/credentials")["credentials"]
        self.assertEqual((entry["status"], entry["effectiveScopes"]), ("limited", ["read"]))
        restored = self.app.db_path.with_name("restored.sqlite3")
        recovery.copy_database(self.app.db_path, restored, restore=True)
        with closing(store.connect(restored)) as copy:
            self.assertEqual([], copy.execute("SELECT * FROM mcp_grants").fetchall())
            self.assertEqual([], copy.execute("PRAGMA foreign_key_check").fetchall())
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE assistant_credentials SET expires=unixepoch()-1")
        self.rpc(token, 401)
        entry, = self.owner.request("/api/credentials")["credentials"]
        self.assertEqual((entry["status"], entry["effectiveScopes"]), ("expired", []))

    def test_consent_without_selection_never_inherits_write_permissions(self):
        self.path = self.path.replace("scope=read", "scope=read+review")
        grant = self.approval(self.owner, self.path)
        del grant["scopes"]
        with patch.object(self, "approval", return_value=grant):
            form = self.connect(self.owner, "alex")
        self.assertEqual(self.owner.request(mcp_oauth.TOKEN, form=form)["scope"], "read")

    def test_consent_is_bound_to_request_account_and_current_membership(self):
        reader = self.login("sam", sid="other")
        invite = self.owner.request("/api/trips/" + self.trip + "/invite", {"name": "Sam", "role": "viewer"})
        reader.request("/api/join", {"token": invite["token"]})
        stronger = self.path.replace("scope=read", "scope=read+review")
        for invalid in ([], ["review"], ["read", "delete"], "read", None):
            self.owner.request(self.path, self.approval(self.owner, self.path) | {"scopes": invalid}, status=403)
        self.owner.request(stronger, self.approval(self.owner, self.path), status=403)
        reader.request(self.path, self.approval(self.owner, self.path), status=403)
        reader.request(stronger, self.approval(reader, stronger), status=403)
        for change in [{"redirect_uri": "https://other.example/cb"}, {"code_challenge_method": "plain"}, {"scope": "manage"}, {"scope": "  "}]:
            reader.request(mcp_oauth.AUTHORIZE + "?" + urlencode(self.query | change), status=400)
        reader.request(self.path + "&client_id=demo", status=400)
        refused = reader.request(self.path, {"allow": "no"})
        self.assertEqual(test_account.query(refused["url"])["error"], "access_denied")
        self.assertEqual(reader.request("/api/credentials")["credentials"], [])
        token1 = self.owner.request(mcp_oauth.TOKEN, form=self.connect(self.owner, "alex"))["access_token"]
        token2 = reader.request(mcp_oauth.TOKEN, form=self.connect(reader, "sam"))["access_token"]
        key = reader.request("/api/credentials")["credentials"][0]["id"]
        reader.request("/api/credentials/" + key + "/revoke", {})
        self.rpc(token2, 401)
        self.rpc(token1)
        self.app.mcp_clients = {"otro": "https://otro.example/return"}
        self.rpc(token1, 401)
        disabled, = self.owner.request("/api/credentials")["credentials"]
        self.assertEqual((disabled["status"], disabled["recovery"]), ("suspended", "registration"))
        self.app.mcp_clients["demo"] = self.query["redirect_uri"]
        self.rpc(token1)
        self.app.mcp_clients = {}
        self.rpc(token1, 401)
        self.owner.request("/api/credentials/" + disabled["id"] + "/revoke", {})
        self.app.mcp_clients["demo"] = self.query["redirect_uri"]
        self.rpc(token1, 401)
