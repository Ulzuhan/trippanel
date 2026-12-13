"""Laboratorio de iOS con invitación real y datos ficticios. Véase docs/ios-v0.10.0.md."""

import base64
import hashlib
import re
import sys
import tempfile
import threading
import zipfile
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from weasyprint import HTML

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from test_trip import Browser
import server
import store


def pdf(person, departure):
    html = f"""<style>@page {{ size: 145mm 75mm; margin: 12mm }}</style>
        <p>TripPanel · Ensayo sin validez</p>
        <h1>{person} · {departure}</h1><p>Ferry · Cebú a Bohol</p>"""
    return HTML(string=html).write_pdf()


def check_copy(path, departure, ticket, qr):
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        files = archive.infolist()
        assert len(files) == 3 and all(f.date_time[0] > 1980 for f in files)
        for ext, expected in (".pdf", ticket), (".png", qr):
            entry, = [f for f in files if f.filename.startswith("adjuntos/") and f.filename.endswith(ext)]
            assert archive.read(entry) == expected
        page = archive.read("viaje.html").decode().split("<script", 1)[0]
        assert departure in page and "privado-Alex.pdf" not in page
        assert "billete-Sam.pdf" in page and "embarque.png" in page
        assert ("Billete anterior al cambio" in page) == (departure == "10:40")
    print("Copia verificada", departure)


def run(app):
    origin = f"http://127.0.0.1:{app.server_port}"
    owner = Browser(app.server_port)
    day = (datetime.now(timezone.utc) + timedelta(days=3)).date().isoformat()
    trip = owner.post("/api/trips", {"title": "Islas de prueba", "timezone": "Asia/Manila",
                                     "date": day, "name": "Alex"})["id"]
    path = "/api/trips/" + trip
    token = owner.post(path + "/invite", {"name": "Sam", "role": "viewer"})["token"]
    people = {m["name"]: m["id"] for m in owner.get(path)["members"]}
    leg = owner.post(path + "/bookings", {"kind": "ferry", "date": day, "from": "Cebú", "to": "Bohol",
                                          "depart": "09:50", "travelers": list(people.values())})["id"]

    def upload(name, payload, readers, request, **extra):
        print(name, hashlib.sha256(payload).hexdigest())
        return owner.post(path + "/documents", {
            "booking": leg, "requestId": request, "name": name, "travelers": readers,
            "file": base64.b64encode(payload).decode("ascii"), **extra,
        })["id"]

    source = (ROOT / "tests/airport_browser.cjs").read_text(encoding="utf-8")
    qr = base64.b64decode(re.search(r'const qr = Buffer.from\("([^"]+)"', source)[1])
    original, replacement = pdf("Sam", "09:50"), pdf("Sam", "10:40")
    upload("privado-Alex.pdf", pdf("Alex", "09:50"), [], "alex")
    ticket = upload("billete-Sam.pdf", original, [people["Sam"]], "original")
    upload("embarque.png", qr, [people["Sam"]], "qr")
    print(f"{origin}/#invite={token}")
    print(f"{origin}/?viaje={trip}")
    first = input("Descarga la primera copia. Escribe la ruta del ZIP para verificarlo (opcional) y pulsa Intro para actualizar el viaje.\n")
    if first:
        check_copy(first, "09:50", original, qr)
    owner.post(path + "/proposals", {"booking": leg, "time": "10:40", "reason": "Cambio de prueba"})
    proposal = next(c for c in owner.get(path)["changes"] if c["status"] == "pending")
    owner.post(path + "/changes/" + proposal["id"] + "/approve")
    assert owner.get(path)["bookings"][0]["depart"] == "10:40"
    upload("billete-Sam.pdf", replacement, [people["Sam"]], "replacement", replace=ticket, version=1)
    second = input("Descarga la segunda copia. Escribe la ruta del ZIP para verificarlo (opcional) y pulsa Intro para detener el servidor.\n")
    if second:
        check_copy(second, "10:40", replacement, qr)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, server.TripServer(("127.0.0.1", 0), server.Handler) as app:
        app.db_path = Path(tmp) / "trip.db"
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        try:
            run(app)
        finally:
            app.shutdown()
