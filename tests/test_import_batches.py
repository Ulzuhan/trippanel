import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import io
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch

import capture
import import_batches
import server
import store
from test_trip import Browser


def descriptor(name, raw):
    return {"name": name, "sha": hashlib.sha256(raw).hexdigest(), "size": len(raw)}


def encoded(raw):
    return {"file": base64.b64encode(raw).decode()}


HEADER = b"id,tipo,fecha,origen,destino,salida\n"
ROW = b"A,ferry,2027-02-07,Bohol,Leyte,10:35"
PDF = (Path(__file__).resolve().parents[1] / "fixtures/billete-ferry.pdf").read_bytes()
MAIL = b"From: viajes@example.invalid\r\nSubject: Billete de prueba\r\n\r\nEmbarque con el grupo."
ICS = b"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:test-batch\r\nDTSTART:20270208T231000Z\r\nSUMMARY:Muelle\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"


class ImportBatches(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "viajes.db"
        with closing(store.connect(self.path)) as db:
            store.initialize(db)
        app = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        app.db_path = self.path
        self.addCleanup(app.server_close)
        threading.Thread(target=app.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.addCleanup(app.shutdown)
        self.user = Browser(app.server_port)
        self.trip = "/api/trips/" + self.user.post("/api/trips", {"title": "Filipinas", "date": "2027-02-01",
                                                 "name": "Alex", "timezone": "Asia/Manila"})["id"]
        self.endpoint = self.trip + "/import-batches"

    def test_mixed_sources_errors_confirmation_and_reordered_replay(self):
        sources = [("tabla.csv", HEADER + ROW + b"\nbad,ferry"), ("hora.ics", ICS), ("ferry.pdf", PDF),
                   ("correo.eml", MAIL), ("error.csv", b"\xffX")]
        files = [descriptor(*source) for source in sources]
        receipt = self.user.post(self.endpoint, {"files": files})
        batch = self.endpoint + "/" + receipt["id"]
        self.assertEqual(receipt, self.user.post(self.endpoint, {"files": files[::-1]}))
        self.user.post(batch + "/0", encoded(b"x" * len(sources[0][1])), 409)
        for i, (_, raw) in enumerate(sources):
            path = batch + "/" + str(i)
            meta = self.user.post(path, encoded(raw))
            self.assertEqual(meta["state"], "ready" if i < 4 else "error")
            if i < 4:
                self.assertEqual(meta, self.user.post(path, encoded(raw)))
        self.assertEqual(len(self.user.get(self.trip)["bookings"]), 0)
        self.assertEqual(self.user.get(self.endpoint)["batches"][0]["ready"], 4)
        csv, event, pdf, mail = [self.user.get(batch + "/" + str(i))["items"][0] for i in range(4)]
        self.assertEqual([csv["state"], event["state"], pdf["state"], mail["state"]], ["pending"] * 3 + ["mail"])
        self.assertFalse(self.user.get(self.trip + "/mail/" + mail["id"])["verified"])
        self.assertIn("error", self.user.get(batch + "/0")["items"][1])
        self.assertEqual(self.user.get(batch + "/0")["issues"], 1)
        dest = self.trip + "/pastes/" + csv["id"]
        draft = self.user.get(dest)
        booking = self.user.post(dest + "/confirm", {**draft["fields"], "travelers": [self.user.get(self.trip)["me"]]})["id"]
        self.assertEqual(self.user.get(batch + "/0")["items"][0]["booking"], booking)
        self.user.post(self.trip + "/imports/" + pdf["id"] + "/discard")
        self.assertEqual(self.user.get(batch + "/2")["items"][0]["state"], "unavailable")
        updated = HEADER + ROW.replace(b"10:35", b"10:55")
        revision = self.user.post(self.endpoint, {"files": [descriptor("tabla.csv", updated)]})["id"]
        self.user.post(self.endpoint + "/" + revision + "/0", encoded(updated))
        self.assertEqual(self.user.get(self.endpoint + "/" + revision + "/0")["items"][0]["state"], "changed")
        self.assertEqual(len(self.user.get(self.trip)["bookings"]), 1)

    def test_permissions_expiry_pagination_and_parallel_retry(self):
        raw = HEADER + b"\n".join(ROW.replace(b"A,", str(i).encode() + b",") for i in range(52))
        metadata = [descriptor("itinerario.csv", raw)]
        batch = self.user.post(self.endpoint, {"files": metadata})["id"]
        file = self.endpoint + "/" + batch + "/0"
        with ThreadPoolExecutor(2) as workers:
            repeated = list(workers.map(lambda _: self.user.post(file, encoded(raw)), range(2)))
        self.assertEqual(repeated[0], repeated[1])
        self.assertEqual(len(self.user.get(self.trip)["imports"]), 52)
        compact = self.user.get(self.trip + "?drafts=first")
        pages = [self.user.get(self.trip + "/pending-imports?page=" + str(i)) for i in (1, 2, 3)]
        self.assertEqual(compact["imports"], pages[0]["entries"])
        self.assertEqual([len(p["entries"]) for p in pages], [25, 25, 2])
        self.assertEqual(len({e["id"] for p in pages for e in p["entries"]}), 52)
        self.assertTrue(compact["moreImports"])
        self.user.get(self.trip + "/pending-imports?page=0", 400)
        for role in ("contributor", "viewer"):
            other = Browser(self.user.port)
            token = self.user.post(self.trip + "/invite", {"name": role, "role": role})["token"]
            other.post("/api/join", {"token": token})
            other.get(file, 403 if role == "viewer" else 404)
            other.post(file, encoded(raw), 403 if role == "viewer" else 404)
            self.assertFalse(other.get(self.trip + "/pending-imports")["entries"])
            if role == "viewer":
                other.post(self.endpoint, {"files": metadata}, 403)
            else:
                self.assertFalse(other.get(self.endpoint)["batches"])
        second = "/api/trips/" + self.user.post("/api/demo")["id"]
        self.user.get(second + "/import-batches/" + batch, 404)
        with closing(store.connect(self.path)) as db, db:
            db.execute("UPDATE import_batches SET created=unixepoch()-86401 WHERE id=?", (batch,))
        self.user.get(file, 404)
        self.assertFalse(self.user.get(self.endpoint)["batches"])
        renewed = self.user.post(self.endpoint, {"files": metadata})["id"]
        self.assertNotEqual(renewed, batch)
        self.user.post(self.endpoint + "/" + renewed + "/0", encoded(raw))
        self.assertEqual(len(self.user.get(self.trip)["imports"]), 52)

    def test_screenshot_formats_and_mislabeled_file(self):
        from PIL import Image, ImageDraw

        image = Image.new("RGB", (500, 120), "white")
        ImageDraw.Draw(image).text((24, 24), "Ferry Cebu - Bohol", fill="black")
        sources = []
        for name, fmt in (("captura.PNG", "PNG"), ("bono.jpeg", "JPEG")):
            buffer = io.BytesIO()
            image.save(buffer, format=fmt)
            sources.append((name, buffer.getvalue()))
        sources.append(("mal.pdf", sources[0][1]))
        batch = self.user.post(self.endpoint, {"files": [descriptor(*source) for source in sources]})["id"]
        for i, (_, raw) in enumerate(sources):
            file = self.endpoint + "/" + batch + "/" + str(i)
            result = self.user.post(file, encoded(raw))
            if i == 2:
                self.assertEqual(result["state"], "error")
                self.assertIn("extensión", result["error"])
            else:
                self.assertEqual(result["state"], "ready")
                draft = self.user.get(file)["items"][0]["id"]
                self.assertEqual(self.user.get(self.trip + "/imports/" + draft + "/document"), raw)

    def test_retryable_document_and_limits(self):
        metadata = descriptor("ferry.pdf", PDF)
        for files in ([], [metadata] * 51, [dict(metadata, size=0)], [dict(metadata, name="x/it.pdf")],
                      [dict(metadata, sha="otra")], [dict(metadata, size=524289, name="tabla.csv")]):
            self.user.post(self.endpoint, {"files": files}, 400)
        batch = self.user.post(self.endpoint, {"files": [metadata]})["id"]
        file = self.endpoint + "/" + batch + "/0"
        with import_batches.UPLOAD_SLOTS, import_batches.UPLOAD_SLOTS:
            self.user.post(file, encoded(PDF), 429)
            self.assertEqual(self.user.get(file)["state"], "waiting")
        with patch.object(capture, "extract", side_effect=store.Problem(503, "OCR ocupado")):
            failure = self.user.post(file, encoded(PDF))
        self.assertEqual((failure["state"], failure["retryable"]), ("error", 1))
        self.assertEqual(self.user.post(file, encoded(PDF))["state"], "ready")
