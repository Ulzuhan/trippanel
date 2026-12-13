"""Aislamiento de billetes personales, sustituciones y exportaciones de un tramo compartido."""

import base64
import hashlib
import io
import json
import tempfile
import threading
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path

import server
import store
from test_trip import Browser


PDF = (store.FIXTURES / "billete-ferry.pdf").read_bytes()
PNG = (store.ROOT / "web" / "app-icon.png").read_bytes()


def encoded(data):
    return base64.b64encode(data).decode("ascii")


def upload(request, people=(), name="asiento.pdf", raw=PDF, **fields):
    return dict(requestId=request, name=name, file=encoded(raw), booking="ferry-a", travelers=list(people)) | fields


class BookingDocuments(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        cls.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.http.db_path = Path(directory.name) / "trip.sqlite3"
        cls.addClassCleanup(cls.http.server_close)
        with closing(store.connect(cls.http.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.http.shutdown)

    def setUp(self):
        self.alex = Browser(self.http.server_port)
        self.trip = self.alex.post("/api/demo")["id"]
        self.path = "/api/trips/" + self.trip
        self.files = self.path + "/documents"
        self.sam, self.rai = self.invite("sam"), self.invite("rai")

    def invite(self, person):
        token = self.alex.post(self.path + "/invite", {"member": person})["token"]
        other = Browser(self.http.server_port)
        other.post("/api/join", {"token": token})
        return other

    def documents(self, browser, bid="ferry-a"):
        entry = next(b for b in browser.get(self.path)["bookings"] if b["id"] == bid)
        return entry.get("private", {}).get("documents", [])

    def test_individual_and_shared_documents_and_offline_exports(self):
        a = self.alex.post(self.files, upload("1", name="privado-alex.pdf"))["id"]
        s = self.sam.post(self.files, upload("2", name="privado-sam.pdf"))["id"]
        pic = self.rai.post(self.files, upload("3", ["alex", "sam"], "qr & puerta.PNG", PNG))["id"]
        self.assertEqual({f["id"] for f in self.documents(self.alex)}, {a, pic})
        self.assertEqual({f["id"] for f in self.documents(self.sam)}, {s, pic})
        self.assertEqual({f["id"] for f in self.documents(self.rai)}, {pic})
        self.assertFalse(self.documents(self.alex)[1]["canReplace"])
        self.assertNotIn("travelers", self.documents(self.sam)[1])
        self.assertNotIn("privado-alex", json.dumps(self.sam.get(self.path)))
        self.assertEqual(self.sam.get(self.files + "/" + pic), PNG)
        self.sam.get(self.files + "/" + a, 404)
        self.alex.get(self.files + "/" + s, 404)
        self.invite("luz").get(self.files + "/" + pic, 404)
        for export in ("/offline", "/offline.zip", "/export.zip"):
            error = self.alex.get(self.path + export + "?doc=" + pic + "&doc=" + s, 404)
            self.assertEqual(set(error), {"error"})
        public = "/s/" + self.alex.post(self.path + "/share")["share"]
        for path in (public, public + "/calendar.ics", self.path + "/share/preview", self.path + "/offline"):
            page = self.alex.get(path)
            for marker in [a.encode(), pic.encode(), b"privado-", b"qr &"]:
                self.assertNotIn(marker, page)
        query = f"?doc=ferry-a&doc={a}&doc={pic}&doc={pic}"
        html = self.alex.get(self.path + "/offline" + query)
        self.assertIn(encoded(PNG).encode(), html)
        self.assertIn(b"qr &amp; puerta.png", html)
        self.assertNotIn(b"privado-sam", html)
        # ZIP trunca la hora a múltiplos de dos segundos.
        earliest = datetime.now() - timedelta(seconds=2)
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/offline.zip" + query))) as archive:
            page = archive.read("viaje.html")
            self.assertLessEqual(earliest, datetime(*archive.getinfo("viaje.html").date_time))
            self.assertLessEqual(datetime(*archive.getinfo("viaje.html").date_time), datetime.now())
            self.assertEqual(len(archive.namelist()), 4)
            self.assertEqual(archive.read("adjuntos/0003.png"), PNG)
            self.assertIn(b'data-file="adjuntos/0003.png"', page)
            self.assertNotIn(b'href="adjuntos/', page)
            self.assertIn(b"qr &amp; puerta.png", page)
            self.assertNotIn(b"privado-sam", page)
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/export.zip?doc=" + pic))) as archive:
            raw = archive.read("viaje.json")
            self.assertNotIn(b"privado-", raw)
            self.assertNotIn(a.encode(), raw)
            item, = json.loads(raw)["attachments"]
            self.assertEqual(item["documentId"], pic)
            self.assertEqual(item["bookingId"], "ferry-a")
            self.assertEqual(item["mediaType"], "image/png")
            self.assertEqual(item["sha256"], hashlib.sha256(PNG).hexdigest())
            self.assertEqual(archive.read(item["path"]), PNG)

    def test_offline_same_name_by_revision_then_audience(self):
        other = (store.FIXTURES / "billete-vuelo.pdf").read_bytes()
        shared = self.sam.post(self.files, upload("shared", ["alex"], raw=other))["id"]
        sent = self.alex.post(self.files, upload("sent", ["rai"]))["id"]
        own = self.alex.post(self.files, upload("own"))["id"]
        self.sam.get(self.files + "/" + own, 404)
        query = f"?doc={shared}&doc={sent}&doc={own}"
        session = self.alex.cookie
        for lang, name, labels in (("es", "viaje.html", ("Solo tú", "Compartido contigo", "Compartido por ti")),
                                   ("en", "trip.html", ("Only you", "Shared with you", "Shared by you"))):
            self.alex.cookie = session + "; tp_lang=" + lang
            html = self.alex.get(self.path + "/offline" + query).decode()
            with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/offline.zip" + query))) as archive:
                page = archive.read(name).decode()
                self.assertEqual(archive.read("adjuntos/0003.pdf"), PDF)
                self.assertEqual(archive.read("adjuntos/0001.pdf"), other)
            for source in (html, page):
                indices = [source.index("asiento.pdf</strong> · " + label) for label in labels]
                self.assertEqual(indices, sorted(indices))
            self.assertLess(page.index("adjuntos/0003.pdf"), page.index("adjuntos/0001.pdf"))
        self.alex.cookie = session
        change = self.alex.post(self.path + "/booking-changes", {
            "booking": "ferry-a", "operation": "correct", "revision": 0, "reason": "Prueba", "time": "10:40"})
        self.alex.post(self.path + "/changes/" + change["id"] + "/approve")
        self.sam.post(self.files, upload("new", ["alex"], replace=shared, version=1))
        with zipfile.ZipFile(io.BytesIO(self.alex.get(self.path + "/offline.zip" + query))) as archive:
            page = archive.read("viaje.html").decode()
        self.assertLess(page.index("Compartido contigo"), page.index("Solo tú"))
        self.assertLess(page.index("adjuntos/0001.pdf"), page.index("Billete anterior al cambio"))

    def test_copy_receipt_is_private_and_only_signals_generated_itineraries(self):
        state = self.alex.get(self.path)["offlineCopy"]
        sam = self.sam.get(self.path)["offlineCopy"]
        self.assertNotEqual(sam["owner"], state["owner"])
        self.assertNotEqual(sam["version"], state["version"])
        doc = self.sam.post(self.files, upload("personal"))["id"]
        self.assertEqual(self.alex.get(self.path)["offlineCopy"], state)
        self.assertNotEqual(self.sam.get(self.path)["offlineCopy"]["version"], sam["version"])
        nonce = "1" * 32
        receipt = "?receipt=" + nonce
        session = self.alex.cookie
        self.alex.get(self.path + "/offline.zip" + receipt + "&doc=" + doc, 404)
        self.alex.get(self.path + "/offline.zip" + receipt + "x")
        self.alex.get(self.path + "/export.zip" + receipt)
        self.assertEqual(self.alex.cookie, session)
        for path in ("/offline.zip", "/offline"):
            self.alex.get(self.path + path + receipt)
            self.assertRegex(self.alex.cookie, rf"^tp_copy={nonce}\.\d+\.{state['version']}$")
            self.alex.cookie = session
        self.alex.post(self.path + "/proposals", {"booking": "ferry-a", "time": "10:40", "reason": "Prueba"})
        pending = next(c for c in self.alex.get(self.path)["changes"] if c["status"] == "pending" and c["booking"] == "ferry-a")
        self.assertEqual(self.alex.get(self.path)["offlineCopy"], state)
        self.alex.post(self.path + "/changes/" + pending["id"] + "/approve")
        changed = self.alex.get(self.path)["offlineCopy"]
        self.assertEqual(changed["owner"], state["owner"])
        self.assertNotEqual(changed["version"], state["version"])

    def test_replace_ownership_idempotency_and_lost_access(self):
        first = upload("save", ["sam"])
        with ThreadPoolExecutor(2) as pool:
            one, two = pool.map(lambda _: self.alex.post(self.files, first), range(2))
        self.assertEqual(one, two)
        self.assertEqual(len(self.documents(self.alex)), 1)
        doc = one["id"]
        self.alex.post(self.files, first | {"name": "otra.pdf"}, 409)
        second = upload("edit", ["rai"], "nuevo.png", PNG, replace=doc, version=1)
        self.sam.post(self.files, second, 404)
        self.alex.post(self.files, second | {"booking": "flight-a"}, 404)
        self.assertEqual(self.sam.get(self.files + "/" + doc), PDF)
        self.assertEqual(self.alex.post(self.files, second), {"id": doc, "version": 2})
        self.assertEqual(self.alex.post(self.files, second)["version"], 2)
        self.alex.post(self.files, second | {"requestId": "old"}, 409)
        self.sam.get(self.files + "/" + doc, 404)
        self.assertEqual(self.rai.get(self.files + "/" + doc), PNG)
        self.assertEqual(self.documents(self.sam), [])
        self.assertEqual(self.alex.post(self.files, first), one)
        self.assertEqual(self.documents(self.alex)[0]["version"], 2)
        self.alex.post(self.path + "/delete", {"title": "Filipinas"})
        with closing(store.connect(self.http.db_path)) as db:
            for table in ("booking_documents", "booking_document_requests"):
                self.assertFalse(db.execute(f"SELECT 1 FROM {table} WHERE trip=?", (self.trip,)).fetchall())

    def test_access_validation_and_limits(self):
        viewer = self.invite("noa")
        viewer.post(self.files, upload("read"), 403)
        self.invite("luz").post(self.files, upload("other"), 404)
        for invalid in ({"travelers": ["luz"]}, {"travelers": [1]}, {"name": "../x.pdf"},
                        {"name": "foto.jpg"}, {"name": "foto.\u202epdf"}, {"name": "a"*121 + ".pdf"},
                        {"file": "invalid!"}, {"version": 1}, {"replace": "ferry-a"}):
            self.alex.post(self.files, upload("bad") | invalid, 400)
        self.alex.post(self.files, upload("bad", raw=b"<svg/>"), 415)
        self.alex.post(self.files, upload("huge", raw=PDF + bytes(4 * 1024 * 1024)), 400)
        self.assertEqual(self.documents(self.alex), [])
        for index in range(10):
            doc = self.alex.post(self.files, upload(str(index)))["id"]
        self.alex.post(self.files, upload("limit"), 409)
        self.alex.post(self.files, upload("replace", replace=doc, version=1))
        self.sam.post(self.files, upload("other-allowed"))
        self.assertEqual(len(self.documents(self.alex)), 10)

    def test_original_replacement_and_cancelled_reservation(self):
        payload = upload("original", ["rai"], "qr.png", PNG, booking="flight-a", replace="flight-a", version=1)
        self.sam.post(self.files, payload, 404)
        self.sam.get(self.files + "/flight-a")
        changed = self.alex.post(self.files, payload)
        self.assertEqual(changed, self.alex.post(self.files, payload))
        doc = changed["id"]
        self.sam.get(self.files + "/flight-a", 404)
        self.sam.get(self.files + "/" + doc, 404)
        self.assertEqual(self.rai.get(self.files + "/" + doc), PNG)
        edit = {"booking": "flight-a", "operation": "cancel", "revision": 0, "reason": "Cancelado por el operador"}
        change = self.alex.post(self.path + "/booking-changes", edit)["id"]
        self.alex.post(self.path + "/changes/" + change + "/approve", {"confirmBooking": "flight-a"})
        self.rai.get(self.files + "/" + doc, 404)
        self.alex.post(self.files, upload("again", booking="flight-a"), 404)
        self.assertNotIn(doc, json.dumps(self.alex.get(self.path)))
        self.alex.get(self.path + "/offline.zip?doc=" + doc, 404)

    def test_separate_legs_reader_jpeg_and_previous_revision(self):
        from PIL import Image

        reader = self.invite("noa")
        leg = {"kind": "ferry", "date": "2027-03-01", "from": "Cebú", "to": "Bohol",
               "depart": "09:00", "travelers": ["alex", "noa"]}
        other = leg | {"depart": "18:00", "from": "Bohol", "to": "Cebú", "travelers": ["sam"]}
        first, second = self.alex.post(self.path + "/bookings", leg | {
            "additionalLegs": [other], "pdf": encoded(PDF)})["legIds"]
        with io.BytesIO() as buffer:
            Image.new("RGB", (12, 12), "white").save(buffer, "JPEG")
            jpeg = buffer.getvalue()
        payload = upload("individual", ["noa"], "embarque.jpeg", jpeg, booking=first)
        self.alex.post(self.files, payload | {"travelers": ["sam"]}, 400)
        self.alex.post(self.files, payload | {"replace": first, "version": 1}, 404)
        doc = self.alex.post(self.files, payload)["id"]
        self.assertEqual(reader.get(self.files + "/" + doc + "?open=1"), jpeg)
        self.sam.get(self.files + "/" + doc + "?open=1", 404)
        self.assertEqual(self.sam.get(self.files + "/" + second), PDF)
        self.assertFalse(self.documents(reader, first)[0]["previous"])
        change = self.alex.post(self.path + "/booking-changes", {
            "booking": first, "operation": "correct", "revision": 0, "reason": "Reprogramado", "time": "09:50"})
        self.alex.post(self.path + "/changes/" + change["id"] + "/approve")
        self.assertTrue(self.documents(reader, first)[0]["previous"])
        self.alex.post(self.files, payload | {"requestId": "new", "replace": doc, "version": 1})
        current, = self.documents(reader, first)
        self.assertEqual(current["mediaType"], "image/jpeg")
        self.assertFalse(current["previous"] or current["canReplace"])

    def test_mcp_scoped_upload_and_replacement_without_private_reads(self):
        def key(browser, scopes):
            return browser.post(self.path + "/credentials", {"label": "Prueba", "scopes": scopes})["token"]

        def tool(token, name, data):
            return self.alex.request("POST", "/mcp", {
                "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": data}},
                extra_headers={"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"}
            )["result"]

        reader = key(self.alex, ["read"])
        author = key(self.alex, ["read", "contribute"])
        other = key(self.sam, ["read", "contribute"])
        item = upload("assistant", name="secreto.pdf")
        listing = {"booking": "ferry-a"}
        self.assertTrue(tool(reader, "put_document", item)["isError"])
        entry = tool(author, "put_document", item)["structuredContent"]
        self.assertEqual(entry, tool(author, "put_document", item)["structuredContent"])
        self.assertEqual(tool(author, "list_own_documents", listing)["structuredContent"], {"documents": [entry]})
        self.assertEqual(tool(other, "list_own_documents", listing)["structuredContent"],
                         {"documents": [{"id": "ferry-a", "version": 1}]})
        updated = upload("new", ["sam"], "qr.png", PNG, replace=entry["id"], version=1)
        self.assertTrue(tool(other, "put_document", updated)["isError"])
        self.assertEqual(tool(author, "put_document", updated)["structuredContent"]["version"], 2)
        self.assertEqual(self.sam.get(self.files + "/" + entry["id"]), PNG)
        for token in (reader, author, other):
            projection = json.dumps(tool(token, "get_itinerary", {}))
            for text in ("secreto.pdf", "qr.png", entry["id"], encoded(PNG)):
                self.assertNotIn(text, projection)
