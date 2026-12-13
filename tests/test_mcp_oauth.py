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
from urllib.parse import urlencode

import mcp_oauth
import test_account


class Registration(unittest.TestCase):
    def test_exact_callback(self):
        for uri in ["http://external.test/app", "https://app.test/return#hash", "https://app.test/return?x=y"]:
            with patch.dict(os.environ, {"TRIPPANEL_MCP_CLIENTS": '{"demo":"' + uri + '"}'}), self.assertRaises(ValueError):
                mcp_oauth.registrations()
        with patch.dict(os.environ, {"TRIPPANEL_MCP_CLIENTS": '{"demo":"http://127.0.0.1:8312/return"}'}):
            self.assertEqual(mcp_oauth.registrations()["demo"], "http://127.0.0.1:8312/return")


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
        return dict(trip=self.trip, allow="yes", confirm=re.search(r'data-confirm="(.*?)"', page)[1])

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

    def test_discovery_scope_pkce_and_revoke(self):
        self.rpc("none", 401)
        self.assertIn(self.cfg.origin + mcp_oauth.RESOURCE, self.owner.headers["WWW-Authenticate"])
        self.assertEqual(self.owner.request(mcp_oauth.RESOURCE)["resource"], self.query["resource"])
        self.assertEqual(self.owner.request(mcp_oauth.METADATA)["code_challenge_methods_supported"], ["S256"])
        form = self.connect(self.owner, "alex")
        for change in [{"resource": "https://else.example/mcp"}, {"redirect_uri": "https://else.example/"},
                       {"client_id": "otro"}, {"code_verifier": "b" * 48}]:
            self.owner.request(mcp_oauth.TOKEN, form=form | change, status=400)
        token = self.owner.request(mcp_oauth.TOKEN, form=form)["access_token"]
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
        restored = self.app.db_path.with_name("restored.sqlite3")
        recovery.copy_database(self.app.db_path, restored, restore=True)
        with closing(store.connect(restored)) as copy:
            self.assertEqual([], copy.execute("SELECT * FROM mcp_grants").fetchall())
            self.assertEqual([], copy.execute("PRAGMA foreign_key_check").fetchall())
        with closing(store.connect(self.app.db_path)) as db:
            db.execute("UPDATE assistant_credentials SET expires=unixepoch()-1")
        self.rpc(token, 401)

    def test_consent_is_bound_to_request_account_and_current_membership(self):
        reader = self.login("sam", sid="other")
        invite = self.owner.request("/api/trips/" + self.trip + "/invite", {"name": "Sam", "role": "viewer"})
        reader.request("/api/join", {"token": invite["token"]})
        stronger = self.path.replace("scope=read", "scope=read+review")
        self.owner.request(stronger, self.approval(self.owner, self.path), status=403)
        reader.request(self.path, self.approval(self.owner, self.path), status=403)
        reader.request(stronger, self.approval(reader, stronger), status=403)
        for change in [{"redirect_uri": "https://other.example/cb"}, {"code_challenge_method": "plain"}, {"scope": "manage"}]:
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
        self.app.mcp_clients = {}
        self.rpc(token1, 401)
