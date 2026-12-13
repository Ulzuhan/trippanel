"""MCP con alcance de cuenta: listar, crear, editar y borrar viajes, y recorte por viaje."""

import tempfile
import threading
import time
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path

import server
import store
from test_trip import Browser


class AccountAssistant(unittest.TestCase):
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

    def new_trip(self, person, title="Lisboa", name="Alex"):
        data = {"title": title, "name": name, "date": "2027-05-01", "timezone": "Europe/Lisbon"}
        trip = person.post("/api/trips", data)["id"]
        return trip, "/api/trips/" + trip

    def invite(self, owner, path, role, name, person=None):
        token = owner.post(path + "/invite", {"name": name, "role": role})["token"]
        person = person or self.browser()
        person.post("/api/join", {"token": token})
        return person

    def rpc(self, person, token, method, params=None, status=200):
        return person.request(
            "POST",
            "/mcp",
            {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
            status,
            {"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"},
        )

    def tool(self, person, token, name, args=None):
        result = self.rpc(person, token, "tools/call", {"name": name, "arguments": args or {}})["result"]
        if result.get("isError"):
            return {"error": result["content"][0]["text"]}
        return result["structuredContent"]

    def tools(self, person, token):
        return {t["name"]: t for t in self.rpc(person, token, "tools/list")["result"]["tools"]}

    def test_account_credential_lists_creates_and_edits_with_each_role(self):
        alex = self.browser()
        trip, path = self.new_trip(alex)
        sam = self.browser()
        theirs, their_path = self.new_trip(sam, "Viaje de Sam", "Sam")
        # Alex joins Sam's trip as a viewer with the same session.
        self.invite(sam, their_path, "viewer", "Alex", alex)
        alex_trip_member = alex.get(path)["me"]
        everything = ["read", "contribute", "review", "manage", "delete"]
        # Account scopes are only granted to account credentials.
        alex.post(path + "/credentials", {"label": "x", "scopes": ["read", "manage"]}, 403)
        alex.post("/api/credentials", {"label": "x", "scopes": ["read", "admin"]}, 403)
        key = alex.post("/api/credentials", {"label": "Asistente", "scopes": everything})
        token = key["token"]

        init = self.rpc(alex, token, "initialize", {"protocolVersion": "2025-11-25"})["result"]
        self.assertEqual("0.2.0", init["serverInfo"]["version"])
        listed = self.tools(alex, token)
        self.assertEqual(set(listed), {
            "list_trips", "get_itinerary", "get_changes", "add_booking", "import_email",
            "propose_booking_change", "put_document", "list_own_documents",
            "propose_time", "approve_change", "create_trip", "update_trip", "delete_trip",
        })
        self.assertEqual(["trip"], listed["get_itinerary"]["inputSchema"]["required"])
        self.assertIn("trip", listed["add_booking"]["inputSchema"]["required"])
        self.assertNotIn("trip", listed["create_trip"]["inputSchema"]["properties"])
        self.assertTrue(listed["list_trips"]["annotations"]["readOnlyHint"])
        self.assertTrue(listed["delete_trip"]["annotations"]["destructiveHint"])
        self.assertTrue(listed["create_trip"]["annotations"]["idempotentHint"])

        trips = {t["id"]: t for t in self.tool(alex, token, "list_trips")["trips"]}
        self.assertEqual(set(trips), {trip, theirs})
        self.assertEqual((trips[trip]["role"], trips[trip]["owner"]), ("reviewer", True))
        self.assertEqual((trips[theirs]["role"], trips[theirs]["owner"]), ("viewer", False))
        self.assertEqual(trips[trip]["timezone"], "Europe/Lisbon")

        self.assertEqual(alex_trip_member, self.tool(alex, token, "get_itinerary", {"trip": trip})["me"])
        self.assertIn("error", self.tool(alex, token, "get_itinerary", {}))
        stranger, _ = self.new_trip(self.browser(), "Ajeno", "Noa")
        self.assertIn("Viaje no disponible", self.tool(alex, token, "get_itinerary", {"trip": stranger})["error"])
        # The role in each trip trims the credential.
        booking = {"requestId": "estancia-1", "kind": "stay", "date": "2027-05-02", "location": "Hotel",
                   "checkIn": "15:00"}
        sam_view = sam.get(their_path)
        denied = self.tool(alex, token, "add_booking", {**booking, "trip": theirs, "travelers": [sam_view["me"]]})
        self.assertIn("papel", denied["error"])
        added = self.tool(alex, token, "add_booking", {**booking, "trip": trip, "travelers": [alex_trip_member]})
        self.assertEqual(added, self.tool(alex, token, "add_booking",
                                          {**booking, "trip": trip, "travelers": [alex_trip_member]}))
        self.assertIn("Solo quien creó", self.tool(alex, token, "update_trip", {"trip": theirs, "title": "Mío"})["error"])

        created = self.tool(alex, token, "create_trip", {"requestId": "nuevo-1", "title": "Oporto",
                                                         "date": "2027-07-01", "timezone": "Europe/Lisbon"})
        self.assertEqual(created, self.tool(alex, token, "create_trip", {
            "requestId": "nuevo-1", "title": "Oporto", "date": "2027-07-01", "timezone": "Europe/Lisbon"}))
        self.assertIn("requestId", self.tool(alex, token, "create_trip", {
            "requestId": "nuevo-1", "title": "Otro", "date": "2027-07-01", "timezone": "Europe/Lisbon"})["error"])
        self.assertIn("error", self.tool(alex, token, "create_trip", {
            "requestId": "nuevo-2", "title": "Mal", "date": "2027-02-30", "timezone": "Europe/Lisbon"}))
        new_path = "/api/trips/" + created["id"]
        view = alex.get(new_path)
        self.assertEqual((view["title"], view["members"][0]["name"]), ("Oporto", "Alex"))
        self.assertTrue(view["owner"])

        self.assertEqual(
            self.tool(alex, token, "update_trip", {"trip": created["id"], "title": "Oporto y Braga",
                                                   "timezone": "Europe/Madrid"}),
            {"id": created["id"], "title": "Oporto y Braga", "date": "2027-07-01", "timezone": "Europe/Madrid"},
        )
        self.assertIn("zona", self.tool(alex, token, "update_trip", {"trip": trip, "timezone": "UTC"})["error"])

        # Without manage or delete those tools are not offered.
        reader = alex.post("/api/credentials", {"label": "Lector", "scopes": ["read"]})["token"]
        self.assertEqual(set(self.tools(alex, reader)), {"list_trips", "get_itinerary", "get_changes"})
        self.assertIn("permiso", self.tool(alex, reader, "create_trip", {
            "requestId": "x", "title": "x", "date": "2027-01-01", "timezone": "UTC"})["error"])
        listed = alex.get("/api/credentials")["credentials"]
        self.assertEqual([(c["label"], c["trip"]) for c in listed], [("Lector", None), ("Asistente", None)])

    def test_trip_connections_distinguish_account_and_restrict_current_permissions(self):
        alex = self.browser()
        _, own = self.new_trip(alex)
        sam = self.browser()
        _, shared = self.new_trip(sam, "Viaje de Sam", "Sam")
        self.invite(sam, shared, "viewer", "Alex", alex)
        scopes = ["read", "contribute", "review", "manage", "delete"]
        key = alex.post("/api/credentials", {"label": "Agenda", "scopes": scopes})
        alex.post(own + "/credentials", {"label": "Solo Lisboa", "scopes": ["read"]})
        mine = alex.get(own + "/credentials")
        self.assertEqual([k["label"] for k in mine["credentials"]], ["Solo Lisboa"])
        self.assertEqual(mine["accountCredentials"][0]["effectiveScopes"], sorted(scopes))
        self.assertEqual(sam.get(shared + "/credentials")["accountCredentials"], [])
        other = alex.get(shared + "/credentials")
        self.assertEqual((other["tripTitle"], other["role"]), ("Viaje de Sam", "viewer"))
        self.assertEqual(other["credentials"], [])
        global_key, = other["accountCredentials"]
        self.assertTrue(global_key["accountWide"])
        self.assertEqual(global_key["effectiveScopes"], ["read"])
        self.assertEqual(global_key["status"], "limited")
        self.assertNotIn(key["token"], str(other))
        self.assertNotIn("Solo Lisboa", str(other))
        # Revocar por viaje es idempotente y no afecta a una clave de cuenta.
        alex.post(shared + "/credentials/" + key["id"] + "/revoke", {})
        self.assertIn("create_trip", self.tools(alex, key["token"]))
        alex.post("/api/credentials/" + key["id"] + "/revoke", {})
        self.rpc(alex, key["token"], "tools/list", status=401)
        self.assertEqual(alex.get(own + "/credentials")["accountCredentials"], [])

    def test_trip_credential_stays_in_its_trip(self):
        alex = self.browser()
        trip, path = self.new_trip(alex)
        other, _ = self.new_trip(alex, "Otro")
        token = alex.post(path + "/credentials", {"label": "Viaje", "scopes": ["read", "contribute"]})["token"]
        listed = self.tools(alex, token)
        self.assertNotIn("create_trip", listed)
        self.assertEqual([], listed["get_itinerary"]["inputSchema"]["required"])
        self.assertEqual([trip], [t["id"] for t in self.tool(alex, token, "list_trips")["trips"]])
        self.assertEqual(self.tool(alex, token, "get_itinerary"), self.tool(alex, token, "get_itinerary", {"trip": trip}))
        self.assertIn("Viaje no disponible", self.tool(alex, token, "get_itinerary", {"trip": other})["error"])
        listed = alex.get("/api/credentials")["credentials"]
        self.assertEqual([("Viaje", trip, "Lisboa")], [(c["label"], c["trip"], c["tripTitle"]) for c in listed])
        alex.post("/api/credentials/" + listed[0]["id"] + "/revoke")
        self.rpc(alex, token, "tools/list", status=401)

    def test_delete_trip_needs_a_fresh_confirmation_from_its_owner(self):
        alex = self.browser()
        trip, path = self.new_trip(alex)
        sam = self.invite(alex, path, "reviewer", "Sam")
        alex.post(path + "/bookings", {"kind": "stay", "date": "2027-05-02", "location": "Hotel",
                                       "checkIn": "14:00", "travelers": [alex.get(path)["me"]]})
        token = alex.post("/api/credentials", {"label": "Todo", "scopes": ["read", "delete"]})["token"]
        sams = sam.post("/api/credentials", {"label": "Sam", "scopes": ["read", "delete"]})["token"]
        trip_key = sam.post(path + "/credentials", {"label": "Del viaje", "scopes": ["read"]})["token"]
        self.assertIn("Solo quien creó", self.tool(sam, sams, "delete_trip", {"trip": trip})["error"])

        summary = self.tool(alex, token, "delete_trip", {"trip": trip})
        self.assertEqual(
            (summary["status"], summary["title"], summary["bookings"], summary["losesAccess"]),
            ("confirmation_required", "Lisboa", 1, ["Sam"]),
        )
        self.assertTrue(summary["expires"] > time.time())
        alex.get(path)
        code = summary["confirmation"]
        # The code ends in a hex digit: swap it for one that is always different.
        tampered = code[:-1] + ("1" if code[-1] == "0" else "0")
        expired = str(int(time.time()) - 1) + code[code.index("."):]
        for wrong in ("123.abc", tampered, expired):
            self.assertIn("confirmación", self.tool(alex, token, "delete_trip",
                                                    {"trip": trip, "confirmation": wrong})["error"])
        other = alex.post("/api/credentials", {"label": "Otra", "scopes": ["read", "delete"]})["token"]
        self.assertIn("error", self.tool(alex, other, "delete_trip",
                                         {"trip": trip, "confirmation": summary["confirmation"]}))
        self.assertEqual(
            self.tool(alex, token, "delete_trip", {"trip": trip, "confirmation": summary["confirmation"]}),
            {"id": trip, "status": "deleted"},
        )
        alex.get(path, 404)
        self.assertIn("Viaje no disponible", self.tool(alex, token, "delete_trip",
                                                      {"trip": trip, "confirmation": summary["confirmation"]})["error"])
        self.rpc(sam, trip_key, "tools/list", status=401)
        self.assertEqual([], self.tool(alex, token, "list_trips")["trips"])


if __name__ == "__main__":
    unittest.main()
