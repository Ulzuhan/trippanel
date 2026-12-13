"""Ensaya el arranque de la imagen y la vuelta a la anterior con un volumen temporal."""

import argparse
import base64
import hashlib
import io
import json
import mmap
import re
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from email.message import EmailMessage
from pathlib import Path
from threading import Barrier
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def request(base, path, *, cookie="", data=None, status=200, timeout=5, headers=None):
    message = Request(
        base + path,
        data=json.dumps(data).encode() if data is not None else None,
        headers={"Cookie": cookie, "Content-Type": "application/json", **(headers or {})},
    )
    try:
        response = urlopen(message, timeout=timeout)
    except HTTPError as exc:
        response = exc
    with response:
        body = response.read()
        assert response.status == status, (
            path.split("?")[0].split("/")[-1],
            response.status,
            status,
        )
        return response.headers, json.loads(
            body
        ) if response.headers.get_content_type() == "application/json" else body


def session(base):
    headers, _ = request(base, "/api/session", data={})
    return headers["Set-Cookie"].split(";")[0]


def historical_flights(base):
    cookie = session(base)
    for number in range(8):
        year = 2008 + number
        first = date(year, 1, 1)
        trip = request(base, "/api/trips", cookie=cookie, data={
            "title": f"Vuelos de {year}", "date": first.isoformat(), "timezone": "Asia/Manila", "name": "Mar",
        })[1]["id"]
        path = "/api/trips/" + trip
        member = request(base, path, cookie=cookie)[1]["me"]
        legs = [{"kind": "flight", "date": (first + timedelta(days=i)).isoformat(), "depart": "12:30",
                 "flightNumber": f"TP{i}", "from": "Cebú", "to": "Coron", "travelers": [member]}
                for i in range(128)]
        booking = request(base, path + "/bookings", cookie=cookie,
                          data={**legs[0], "additionalLegs": legs[1:]})[1]["id"]
        request(base, path + "/bookings/" + booking + "/flight-outcome", cookie=cookie,
                data={"state": "flown", "revision": 0, "version": 0})
    return cookie


def cruise_stages(base):
    cookie = session(base)
    trip = request(base, "/api/trips", cookie=cookie, data={"title": "Escalas", "date": "2027-02-01",
                   "timezone": "Asia/Manila", "name": "Alex"})[1]["id"]
    path = "/api/trips/" + trip
    member = request(base, path, cookie=cookie)[1]["me"]
    start = date(2027, 2, 1)
    stages = [{"kind": "cruise", "date": (start + timedelta(days=i)).isoformat(), "from": f"Puerto {i}",
               "to": f"Puerto {i + 1}", "depart": "08:00", "arrive": "18:00", "ship": "Aurora", "travelers": [member]}
              for i in range(200)]
    ticket = (Path(__file__).resolve().parents[1] / "fixtures/billete-ferry.pdf").read_bytes()
    ids = request(base, path + "/bookings", cookie=cookie, data={**stages[0], "additionalLegs": stages[1:],
                  "pdf": base64.b64encode(ticket).decode()})[1]["legIds"]
    headers, view = request(base, path + "?drafts=first", cookie=cookie)
    assert len(ids) == 200 and len(view["bookings"]) == 200 and not view["gaps"] and not view["connections"]
    assert [b["portCall"]["next"] for b in view["bookings"] if "portCall" in b] == ids[1:]
    assert request(base, path + "/documents/" + ids[-1], cookie=cookie)[1] == ticket
    assert int(headers["Content-Length"]) < 256 * 1024
    return headers["Content-Length"]


def shared_wallets(base):
    from wallet_fixture import air_pass_fields, sample_pass
    alex = session(base)
    path = "/api/trips/" + request(base, "/api/demo", cookie=alex, data={})[1]["id"]
    people = [alex]
    for member in ("sam", "rai"):
        person = session(base)
        token = request(base, path + "/invite", cookie=alex, data={"member": member})[1]["token"]
        request(base, "/api/join", cookie=person, data={"token": token})
        people.append(person)
    booking = request(base, path + "/bookings", cookie=alex, data={
        "kind": "flight", "from": "CEB", "to": "MNL", "date": "2027-02-06", "depart": "23:40",
        "locator": "PRIVADO-PASE", "travelers": ["alex", "sam", "rai"],
    })[1]["id"]
    wallet = path + "/bookings/" + booking + "/wallet"
    original = sample_pass(large=True, fields=air_pass_fields())
    data = {"kind": "apple", "version": 0, "value": base64.b64encode(original).decode()}
    def upload(cookie):
        assert request(base, wallet, cookie=cookie, data=data)[1]["version"] == 1
    with ThreadPoolExecutor(2) as workers:
        list(workers.map(upload, people))
    for person in people:
        headers, file = request(base, wallet + "/apple.pkpass", cookie=person)
        assert headers.get_content_type() == "application/vnd.apple.pkpass" and file == original
        snapshot = request(base, wallet + "/boarding", cookie=person)[1]
        assert (snapshot["match"], snapshot["fields"]["flightCode"], snapshot["departureChangeMinutes"]) == (
            "reservationAndDeparture", "5J572", 45)
    return len(original)


def rescheduled_flight(base):
    alex = session(base)
    trip = "/api/trips/" + request(base, "/api/demo", cookie=alex, data={})[1]["id"]
    case = json.loads((Path(__file__).resolve().parents[1] / "fixtures/reprogramaciones-es-en.json").read_text())["en"]
    def receive(body):
        mail = EmailMessage()
        mail["From"] = "reservas@operador.example"
        mail["Subject"] = case["subject"]
        mail.set_content(body)
        return request(base, trip + "/mail/import", cookie=alex,
                       data={"file": base64.b64encode(mail.as_bytes()).decode()})[1]
    # The caveat follows the stored excerpt. Even linking this message by hand
    # must not turn that excerpt into an approvable change.
    truncated = receive(case["body"].replace("FICT-A7", "OTRA-REFERENCIA") + "\n" + "Datos del vuelo. " * 1600 + case["uncertain"])
    linked = request(base, trip + "/mail/" + truncated["id"] + "/link", cookie=alex, data={"booking": "flight-a"})[1]
    assert linked["state"] == "conflict"
    proposal = receive(case["body"])
    assert proposal["state"] == "proposal"
    request(base, trip + "/changes/" + proposal["change_id"] + "/approve", cookie=alex, data={})
    assert receive(case["body"])["state"] == "applied"
    view = request(base, trip, cookie=alex)[1]
    flights = {b["id"]: b for b in view["bookings"] if b["kind"] == "flight"}
    assert (flights["flight-a"]["date"], flights["flight-a"]["arriveDate"]) == ("2027-02-07", "2027-02-08")
    assert flights["flight-b"]["revision"] == 0 and view["notices"] == [proposal["change_id"]]


def bulk_drafts(base):
    cookie = session(base)
    path = "/api/trips/" + request(base, "/api/trips", cookie=cookie, data={
        "title": "Migración", "date": "2027-02-01", "timezone": "Asia/Manila", "name": "Mar",
    })[1]["id"]
    sources = []
    for group in range(5):
        rows = [f"{group}-{i},ferry,2027-02-08,Cebú,Bohol,12:00" for i in range(200)]
        sources.append((f"parte-{group}.csv", ("id,tipo,fecha,origen,destino,salida\n" + "\n".join(rows)).encode()))
    sources.append(("billete.pdf", (Path(__file__).resolve().parents[1] / "fixtures/billete-ferry.pdf").read_bytes()))
    files = [{"name": name, "size": len(raw), "sha": hashlib.sha256(raw).hexdigest()} for name, raw in sources]
    endpoint = path + "/import-batches"
    batch = request(base, endpoint, cookie=cookie, data={"files": files})[1]["id"]
    for i, (_, raw) in enumerate(sources):
        result = request(base, f"{endpoint}/{batch}/{i}", cookie=cookie, data={"file": base64.b64encode(raw).decode()})[1]
        assert (result["entries"], result["issues"]) == (200 if i < 5 else 1, 0)
    headers, trip = request(base, path + "?drafts=first", cookie=cookie)
    assert len(trip["imports"]) == 25 and trip["moreImports"] and not trip["bookings"]
    assert len(request(base, path + "/pending-imports?page=41", cookie=cookie)[1]["entries"]) == 1
    assert int(headers["Content-Length"]) < 12000
    return headers["Content-Length"]


def printable_trip(base, cookie):
    result = request(base, "/api/trips", cookie=cookie, data={
        "title": "Treinta días en Japón", "date": "2027-02-01", "timezone": "Asia/Tokyo", "name": "Ana",
    })[1]
    trip = "/api/trips/" + result["id"]
    member = request(base, trip, cookie=cookie)[1]["me"]
    for n in range(30):
        day = date(2027, 2, 1) + timedelta(days=n)
        request(base, trip + "/bookings", cookie=cookie, data={
            "kind": "stay", "date": day.isoformat(), "checkIn": "16:00",
            "location": f"東京 · 第{n + 1}日", "travelers": [member], "note": "Llegada 到着 " * 70,
        })
    return trip


def concurrent_itineraries(base, cookie):
    trip = printable_trip(base, cookie)
    ready = Barrier(2)

    def download():
        ready.wait(timeout=5)
        return request(base, trip + "/itinerary.pdf?scope=mine&private=1", cookie=cookie, timeout=185)[1]

    with ThreadPoolExecutor(2) as workers:
        downloads = [workers.submit(download) for _ in range(2)]
        return [job.result() for job in downloads]


def mixed_documents(base, cookie, screenshot):
    trip = printable_trip(base, cookie)
    ready = Barrier(2)

    def print_trip():
        ready.wait(timeout=5)
        return request(base, trip + "/itinerary.pdf?scope=mine&private=1", cookie=cookie, timeout=185)[1]

    def import_ticket():
        data = {"file": base64.b64encode(screenshot).decode()}
        ready.wait(timeout=5)
        return request(base, trip + "/imports", cookie=cookie, data=data, timeout=185)[1]

    with ThreadPoolExecutor(2) as workers:
        pdf, imported = workers.submit(print_trip), workers.submit(import_ticket)
        document, draft = pdf.result(), imported.result()
    assert document.startswith(b"%PDF-")
    assert (draft["fields"]["kind"], draft["fields"]["depart"]) == ("ferry", "09:50"), draft["fields"]
    assert request(base, trip + "/imports/" + draft["id"] + "/document", cookie=cookie)[1] == screenshot
    return document


def offline_with_documents(base, cookie, ticket):
    trip = "/api/trips/" + request(base, "/api/trips", cookie=cookie, data={
        "title": "Viaje a Japón", "date": "2027-02-01", "timezone": "Asia/Tokyo", "name": "Ana",
    })[1]["id"]
    member = request(base, trip, cookie=cookie)[1]["me"]
    ids, hashes = [], []
    before_eof, marker, after_eof = ticket.rpartition(b"%%EOF")
    assert marker
    for day in range(1, 13):
        original = before_eof + f"% Reserva {day}\n".encode() + b" " * (2 * 1024**2) + b"\n" + marker + after_eof
        booking = request(base, trip + "/bookings", cookie=cookie, data={
            "kind": "stay", "location": f"東京 · 第{day}日", "checkIn": "16:00",
            "date": f"2027-02-{day:02d}", "travelers": [member], "pdf": base64.b64encode(original).decode(),
        })[1]
        ids.append(booking["id"])
        hashes.append(hashlib.sha256(original).digest())

    url = base + trip + "/offline?" + urlencode({"doc": ids + ids[:1]}, doseq=True)
    with tempfile.TemporaryFile() as output, urlopen(Request(url, headers={"Cookie": cookie}), timeout=90) as response:
        assert response.headers.get_content_type() == "text/html"
        shutil.copyfileobj(response, output)
        size = output.tell()
        assert size == int(response.headers["Content-Length"])
        output.flush()
        with mmap.mmap(output.fileno(), 0, access=mmap.ACCESS_READ) as html:
            files = re.finditer(rb'data:application/pdf;base64,([^"]+)"', html)
            assert [hashlib.sha256(base64.b64decode(f[1], validate=True)).digest() for f in files] == hashes
    return trip, size, dict(zip(ids, hashes))


def offline_folder(base, cookie, trip, documents):
    query = urlencode({"doc": list(documents)}, doseq=True)
    url = base + trip + "/offline.zip?" + query
    with tempfile.TemporaryFile() as output, urlopen(Request(url, headers={"Cookie": cookie}), timeout=90) as response:
        assert response.headers.get_content_type() == "application/zip"
        shutil.copyfileobj(response, output)
        size = output.tell()
        assert size == int(response.headers["Content-Length"])
        with zipfile.ZipFile(output) as archive:
            paths = [f"adjuntos/{i:04d}.pdf" for i in range(1, len(documents) + 1)]
            assert sorted(archive.namelist()) == sorted(["viaje.html", *paths])
            html = archive.read("viaje.html")
            assert b"data:application/pdf" not in html
            # Un visor content: no puede resolver las rutas relativas del ZIP.
            # El navegador activa los enlaces al abrir el HTML extraído con file:.
            assert b'href="adjuntos/' not in html
            assert b"carpeta adjuntos" in html
            for path, digest in zip(paths, documents.values()):
                assert f'data-file="{path}">{path}</a>'.encode() in html
                assert hashlib.sha256(archive.read(path)).digest() == digest
    return size


def shared_document(base, cookie, ticket):
    trip = "/api/trips/" + request(base, "/api/trips", cookie=cookie, data={
        "title": "Doce tramos", "date": "2027-02-01", "timezone": "Asia/Manila", "name": "Sam",
    })[1]["id"]
    traveler = request(base, trip, cookie=cookie)[1]["me"]
    legs = [{"kind": "ferry", "date": f"2027-02-{day:02d}", "depart": "08:00", "travelers": [traveler],
             "from": f"Puerto {day}", "to": f"Puerto {day + 1}"} for day in range(1, 13)]
    pdf = ticket.replace(b"%%EOF", b" " * (2 * 1024**2) + b"\n%%EOF")
    encoded = base64.b64encode(pdf)
    ids = request(base, trip + "/bookings", cookie=cookie, data={
        **legs[0], "pdf": encoded.decode("ascii"), "additionalLegs": legs[1:], "requestId": "doce-tramos",
    })[1]["legIds"]
    assert len(ids) == len(legs)
    query = "?" + urlencode({"doc": ids}, doseq=True)
    html = request(base, trip + "/offline" + query, cookie=cookie, timeout=30)[1]
    assert html.count(encoded) == 1 and html.count(b"Ver billete compartido") == len(legs) - 1
    with zipfile.ZipFile(io.BytesIO(request(base, trip + "/export.zip" + query, cookie=cookie, timeout=30)[1])) as archive:
        entries = json.loads(archive.read("viaje.json"))["attachments"]
        assert [e["bookingId"] for e in entries] == ids and len({e["path"] for e in entries}) == 1
        assert len(archive.namelist()) == 2 and archive.read(entries[0]["path"]) == pdf
    return len(pdf), len(html)


def check(args):
    engine = [args.engine]
    if args.connection:
        engine += ["--connection", args.connection]

    def cli(*cmd):
        return subprocess.run(
            [*engine, *cmd], check=True, text=True, stdout=subprocess.PIPE
        ).stdout.strip()

    def image(ref):
        arch = cli("image", "inspect", "--format", "{{.Architecture}}", ref)
        assert arch == args.arch, (arch, args.arch)
        return cli("image", "inspect", "--format", "{{.Id}}", ref)

    candidate = image(args.candidate)
    with Path(__file__).with_name("test_account.py").open("rb") as contract:
        subprocess.run(
            [
                *engine,
                "run",
                "--rm",
                "-i",
                "--pull=never",
                "--network=none",
                "--read-only",
                "--cap-drop=ALL",
                "--security-opt=no-new-privileges",
                "--tmpfs",
                "/tmp:rw,nosuid,nodev,noexec,size=96m",
                candidate,
                "python3",
                "-",
            ],
            stdin=contract,
            check=True,
        )
    if args.previous and not re.fullmatch(
        r"[a-z0-9./_-]+@sha256:[a-f0-9]{64}", args.previous
    ):
        raise ValueError("La versión anterior debe estar fijada por digest.")
    previous = image(args.previous) if args.previous else candidate
    name = "trippanel-qa-" + secrets.token_hex(8)
    volume = name + "-data"
    live = False

    def stop():
        nonlocal live
        if live:
            cli("rm", "-f", name)
            live = False

    def start(ref, *options, database=None):
        nonlocal live
        stop()
        cli(
            "run",
            "-d",
            "--name",
            name,
            "--pull=never",
            "--read-only",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--pids-limit=120",
            "--memory=384m",
            "--memory-swap=384m",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,noexec,size=96m",
            "-v",
            volume + ":/data",
            "-p",
            "127.0.0.1::8765",
            *options,
            ref,
            *(["python3", "server.py", "--listen", "0.0.0.0", "--port", "8765", "--db", database] if database else []),
        )
        live = True
        port = cli("port", name, "8765/tcp").splitlines()[0].rsplit(":", 1)[1]
        base = "http://127.0.0.1:" + port
        deadline = time.monotonic() + 30
        while True:
            try:
                if request(base, "/healthz")[1] == {"status": "ok"}:
                    return base
            except (ConnectionError, URLError, TimeoutError):
                pass
            if time.monotonic() >= deadline:
                raise TimeoutError("La imagen no respondió a /healthz.")
            time.sleep(0.2)

    cli("volume", "create", volume)
    try:
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w") as bundle:
            for source in (
                "test_account.py",
                "account_image_phase.py",
                "test_planning_alerts.py",
                "test_trip.py",
            ):
                bundle.add(Path(__file__).with_name(source), arcname=source)
        for ref, phase in (
            (previous, "seed"),
            (candidate, "update"),
            (previous, "return"),
        ):
            subprocess.run(
                [
                    *engine,
                    "run",
                    "--rm",
                    "-i",
                    "--pull=never",
                    "--network=none",
                    "--read-only",
                    "--cap-drop=ALL",
                    "--security-opt=no-new-privileges",
                    "--tmpfs",
                    "/tmp:rw,nosuid,nodev,noexec,size=96m",
                    "-v",
                    volume + ":/data",
                    ref,
                    "sh",
                    "-ec",
                    'cd /tmp && tar -xf - && PYTHONPATH=/app python3 account_image_phase.py "$1"',
                    "phase",
                    phase,
                ],
                input=archive.getvalue(),
                check=True,
            )
        base = start(previous)
        alex = session(base)
        trip = request(base, "/api/demo", cookie=alex, data={})[1]["id"]
        path = "/api/trips/" + trip
        noa = session(base)
        invite = request(base, path + "/invite", cookie=alex, data={"member": "noa"})[
            1
        ]["token"]
        request(base, "/api/join", cookie=noa, data={"token": invite})
        share = request(base, path + "/share", cookie=alex, data={})[1]["share"]
        pdf = request(base, path + "/documents/flight-a", cookie=alex)[1]
        for msg in ("m01", "m02", "m03"):
            request(base, path + "/replay/" + msg, cookie=alex, data={})
        flight_fields = {"kind": "flight", "date": "2027-02-12", "depart": "10:30",
                         "from": "Cebú", "to": "Manila", "travelers": ["alex"]}
        legacy_id = request(base, path + "/bookings", cookie=alex, data={
            **flight_fields, "flightNumber": "AB-1234", "locator": "AB1234",
        })[1]["id"]
        base = start(candidate)
        private_id = request(base, path + "/bookings", cookie=alex, data={
            **flight_fields, "locator": "GH3456",
        })[1]["id"]
        for filename, expected in (
            ("leaflet.js", "20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="),
            ("leaflet.css", "p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY="),
        ):
            _, asset = request(base, "/vendor/leaflet/" + filename)
            assert base64.b64encode(hashlib.sha256(asset).digest()).decode() == expected
        for relative in ("kaicorp-mark.png", "fonts/sofia-sans-latin.woff2", "fonts/sofia-sans-extra-condensed-latin.woff2",
                         "mcp-consent.js", "booking-documents.js", "reservation-review.js"):
            assert request(base, "/" + relative)[1] == (Path(__file__).resolve().parents[1] / "web" / relative).read_bytes()
        _, planner = request(base, "/day-route.js")
        assert planner == (Path(__file__).resolve().parents[1] / "web/day-route.js").read_bytes()
        assert request(base, path, cookie=alex)[1]["routingAvailable"] is False
        _, offline = request(base, path + "/offline?map=1", cookie=alex)
        assert b'id="offline-route"' in offline and planner in offline
        assert b'id="offline-route"' not in request(base, "/s/" + share)[1]
        headers, asset = request(base, "/vendor/leaflet/images/marker-icon.png")
        assert headers.get_content_type() == "image/png" and asset.startswith(b"\x89PNG")
        cli(
            "exec",
            name,
            "python3",
            "-c",
            "import os; assert os.getuid()==1001 and os.statvfs('/').f_flag & os.ST_RDONLY",
        )
        payload = {
            "file": base64.b64encode(
                (
                    Path(__file__).resolve().parents[1]
                    / "fixtures"
                    / "billete-ferry.pdf"
                ).read_bytes()
            ).decode()
        }
        draft = request(base, path + "/imports", cookie=alex, data=payload)[1]
        assert draft["fields"]["depart"] == "09:50"
        assert {"eng", "spa"}.issubset(
            cli("exec", name, "tesseract", "--list-langs").splitlines()
        )
        for _ in range(2):
            request(base, path + "/changes/m03/approve", cookie=alex, data={})
        estimate = {"arriving": "ferry-a", "departing": "flight-a", "minimum": 20,
                    "maximum": 35, "source": "provider", "version": 0}
        request(base, path + "/connection-estimate", cookie=alex, data=estimate)
        checklist_url = path + "/checklist/preparar-equipaje"
        request(base, checklist_url, cookie=alex, data={
            "kind": "packing", "name": "Guardar pasaporte", "shared": False, "version": 0,
        })
        request(base, checklist_url + "/status", cookie=alex, data={"done": True, "version": 1})
        request(base, path + "/costs/tarifa-ferry-local", cookie=alex, data={
            "name": "Tarifa de Alex", "currency": "PHP", "amount": "1250.25", "day": "2027-02-06",
            "booking": "ferry-a", "shared": False, "version": 0,
        })
        sam = session(base)
        invite = request(base, path + "/invite", cookie=alex, data={"member": "sam"})[1]["token"]
        request(base, "/api/join", cookie=sam, data={"token": invite})
        mail = EmailMessage()
        mail["From"] = "asientos@operador.example"
        mail["Subject"] = "[TripPanel asiento] Ventanilla disponible"
        mail.set_content("Asiento personal 14A")
        seat_pdf = pdf.replace(b"%%EOF", b"% aviso personal 14A\n%%EOF")
        assert seat_pdf != pdf
        mail.add_attachment(seat_pdf, maintype="application", subtype="pdf", filename="asiento.pdf")
        assistant = request(base, path + "/credentials", cookie=alex,
                            data={"label": "Ensayo de correo", "scopes": ["contribute"]})[1]
        headers = {"Authorization": "Bearer " + assistant["token"], "Accept": "application/json, text/event-stream"}
        arguments = {"requestId": "aviso-de-asiento", "eml": base64.b64encode(mail.as_bytes()).decode("ascii")}
        _, envelope = request(base, "/mcp", headers=headers, data={
            "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "import_email", "arguments": arguments},
        })
        alert = envelope["result"]["structuredContent"]
        receipt = path + "/mail/" + alert["id"]
        def verify_receipt(url):
            saved = request(url, receipt, cookie=alex)[1]
            assert (saved["state"], saved["booking"], saved["change_id"]) == ("seat-alert", None, None)
            assert request(url, receipt + "/files/0", cookie=alex)[1] == seat_pdf
            request(url, receipt, cookie=sam, status=404)
            request(url, receipt + "/files/0", cookie=sam, status=404)

        selected_ticket = {"flight-a": hashlib.sha256(pdf).digest()}
        verify_receipt(base)
        offline_folder(base, alex, path, selected_ticket)
        cli(
            "exec",
            name,
            "python3",
            "recovery.py",
            "backup",
            "--db",
            "/data/trippanel.sqlite3",
            "--output",
            "/tmp/backup.sqlite3",
        )
        cli(
            "exec",
            name,
            "python3",
            "recovery.py",
            "restore",
            "--backup",
            "/tmp/backup.sqlite3",
            "--db",
            "/data/restored.sqlite3",
        )

        def verify(url):
            state = request(url, path, cookie=alex)[1]
            flights = {b["id"]: b for b in state["bookings"] if b["kind"] == "flight"}
            assert (flights["flight-a"]["depart"], flights["flight-a"]["revision"]) == (
                "13:00",
                1,
            )
            assert flights["flight-b"]["depart"] == "15:40"
            assert state["notices"] == ["m03"]
            assert sum(c["status"] == "applied" for c in state["changes"]) == 1
            assert request(url, path + "/documents/flight-a", cookie=alex)[1] == pdf
            request(url, path + "/documents/flight-a", cookie=noa, status=404)
            calendar = request(url, "/s/" + share + "/calendar.ics")[1]
            for bid, locator in ((legacy_id, "AB1234"), (private_id, "GH3456")):
                assert flights[bid]["private"]["locator"] == locator and flights[bid]["flightNumber"] == ""
            assert not any(code in calendar for code in (b"AB-1234", b"AB1234", b"GH3456"))
            assert (
                b"FICT-A7" not in calendar and b"DTSTART:20270206T050000Z" in calendar
            )
            return calendar

        pasted = {"text": "Hotel: Amapola\n2027-02-12\nCheck-in: 15:30", "url": "https://hotel.example.test/v/privada"}
        paste = request(base, path + "/pastes", cookie=alex, data=pasted)[1]
        booking_id = request(base, path + "/pastes/" + paste["id"] + "/confirm", cookie=alex,
                             data={**paste["fields"], "travelers": ["alex"]})[1]["id"]
        pending = request(base, path + "/pastes", cookie=alex, data={"text": "Texto pendiente del viajero"})[1]["id"]
        evidence_path = path + "/bookings/" + booking_id + "/source"
        table = {"format": "csv", "text": "id,tipo,fecha,lugar,entrada\nA,estancia,2027-02-18,Panay,15:10"}
        csv_id = request(base, path + "/migrations", cookie=alex, data=table)[1]["entries"][0]["id"]
        cal = {"format": "ics", "text": "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:kaicorp-test\r\n"
               "DTSTART:20270220T020500Z\r\nSUMMARY:Ferry\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"}
        ics_id = request(base, path + "/migrations", cookie=alex, data=cal)[1]["entries"][0]["id"]
        rail_trip = request(base, "/api/trips", cookie=alex, data={
            "title": "Ensayo de tren", "date": "2027-02-20", "timezone": "Asia/Manila", "name": "Alex",
        })[1]["id"]
        rail_path = "/api/trips/" + rail_trip
        car_path = "/api/trips/" + request(base, "/api/trips", cookie=alex, data={
            "title": "Alquiler en Cebú", "date": "2027-02-20", "timezone": "Asia/Manila", "name": "Alex"})[1]["id"]
        driver = request(base, car_path, cookie=alex)[1]["me"]
        car_id = request(base, car_path + "/bookings", cookie=alex, data={
            "kind": "car", "date": "2027-02-20", "depart": "09:30", "from": "Aeropuerto", "to": "Puerto",
            "arriveDate": "2027-02-23", "arrive": "18:00", "returnInstructions": "BUZON-PRIVADO",
            "travelers": [driver], "pdf": base64.b64encode(pdf).decode()})[1]["id"]
        rider = request(base, rail_path, cookie=alex)[1]["me"]
        request(base, rail_path + "/bookings", cookie=alex, data={
            "kind": "train", "date": "2027-02-20", "from": "Norte", "to": "Sur", "depart": "18:50",
            "travelers": [rider], "trainNumber": "IC 20", "seat": "PRIV-3B",
        })
        plan = {"name": "Visitar el puerto", "day": "2027-02-21", "lat": None, "lon": None, "shared": True, "version": 0}
        keep_idea, edit_idea = (rail_path + "/ideas/" + suffix for suffix in ("idea-para-conservar", "idea-para-corregir"))
        for idea_path in (keep_idea, edit_idea):
            request(base, idea_path, cookie=alex, data=plan)
            request(base, idea_path + "/vote", cookie=alex, data={"previous": None, "choice": "yes", "version": 1})
        spec = {"title": "Repetir recorrido", "date": "2027-03-20", "sections": ["itinerary", "ideas"]}
        duplicated = request(base, rail_path + "/duplicate/copia-para-retorno", cookie=alex, data=spec)[1]["id"]
        copied = "/api/trips/" + duplicated
        template = "/checklist-templates/equipaje-para-retorno"
        request(base, path + template, cookie=alex, data={"name": "Básicos", "items": ["preparar-equipaje"]})
        request(base, copied + template + "/apply", cookie=alex, data={})
        before = verify(base)
        unfolded = before.replace(b"\r\n ", b"")
        previous_clocks = unfolded
        for clock in (b"12:15", b"14:55"):
            dated = b"Fin de facturaci\xc3\xb3n: 2027-02-06 " + clock + b"+08:00"
            assert previous_clocks.count(dated) == 1
            previous_clocks = previous_clocks.replace(dated, b"Cierre de equipaje: " + clock, 1)
        legacy_feed = previous_clocks
        for lodging in (b"Coron", b"Amapola"):
            summary = b"SUMMARY:" + lodging + b"\r\n"
            details = summary + b"CATEGORIES:STAY\r\nLOCATION:" + lodging + b"\r\n"
            assert legacy_feed.count(details) == 1
            legacy_feed = legacy_feed.replace(details, summary, 1)
        base = start(candidate, database="/data/restored.sqlite3")
        verify_receipt(base)
        offline_folder(base, sam, path, selected_ticket)
        request(base, path + "/offline.zip?doc=flight-a", cookie=noa, status=404)
        request(base, "/s/" + share + "/calendar.ics", status=404)
        base = start(previous)
        assert verify(base).replace(b"\r\n ", b"") in (unfolded, previous_clocks, legacy_feed), (
            "El retorno cambió el calendario fuera del formato de cierres de equipaje y estancias.")
        madrid_path = "/api/trips/" + request(base, "/api/trips", cookie=alex, data={
            "title": "Horarios en Madrid", "timezone": "Europe/Madrid", "name": "Alex", "date": "2027-02-06",
        })[1]["id"]
        calendar_import = {"format": "ics", "text": before.decode()}
        entries = request(base, madrid_path + "/migrations", cookie=alex, data=calendar_import)[1]["entries"]
        flight_draft = next(row["id"] for row in entries if "TPF202" in row["label"])
        verify_receipt(base)
        previous_rail, = request(base, rail_path, cookie=alex)[1]["bookings"]
        old_car, = request(base, car_path, cookie=alex)[1]["bookings"]
        assert old_car["kind"] in ("car", "transfer") and old_car["to"] == "Puerto"
        assert request(base, car_path + "/documents/" + car_id, cookie=alex)[1] == pdf
        assert previous_rail["kind"] in ("transfer", "train") and previous_rail["depart"] == "18:50"
        old_copy = request(base, copied, cookie=alex)[1]
        assert old_copy["bookings"] == [] and old_copy["checklist"][0]["done"] is False
        request(base, edit_idea, cookie=alex, data={**plan, "version": 1, "day": "2027-02-22"})
        old_booking = next(b for b in request(base, path, cookie=alex)[1]["bookings"] if b["id"] == booking_id)
        assert old_booking["location"] == "Amapola" and old_booking["private"]["url"] == pasted["url"]
        base = start(candidate, "-e", "TRIPPANEL_REQUIRE_EXISTING_DB=1")
        assert verify(base) == before
        draft_path = madrid_path + "/pastes/" + flight_draft
        local_flight = request(base, draft_path, cookie=alex)[1]["fields"]
        assert (local_flight["depart"], local_flight["bagDropCloses"]) == ("06:00", "05:15")
        traveler = request(base, madrid_path, cookie=alex)[1]["me"]
        saved = request(base, draft_path + "/confirm", cookie=alex, data={**local_flight, "travelers": [traveler]})[1]["id"]
        repeated = request(base, madrid_path + "/migrations", cookie=alex, data=calendar_import)[1]["entries"]
        assert any(row.get("booking") == saved and row["state"] == "saved" for row in repeated)
        print(f"{args.arch} · vuelo importado durante el retorno y confirmado al actualizar · Madrid 05:15 / 06:00")
        verify_receipt(base)
        offline_folder(base, sam, path, selected_ticket)
        request(base, path + "/offline.zip?doc=flight-a", cookie=noa, status=404)
        print(f"{args.arch} · alerta personal y billete recuperados tras el retorno y en una restauración independiente")
        database = "/data/trippanel.sqlite3"
        permissions = cli("exec", name, "stat", "-c", "%a", database)
        cli("exec", name, "chmod", "400", database)
        try:
            assert request(base, "/healthz", status=503)[1] == {"status": "unavailable"}
        finally:
            cli("exec", name, "chmod", permissions, database)
        assert request(base, "/healthz")[1] == {"status": "ok"}
        print(f"{args.arch} · volumen inscrito: sonda 503 en solo lectura y 200 al recuperar escritura")
        assert request(base, evidence_path, cookie=alex)[1] == pasted
        request(base, evidence_path, cookie=noa, status=404)
        assert request(base, path + "/pastes/" + pending, cookie=alex)[1]["text"] == "Texto pendiente del viajero"
        assert request(base, path + "/pastes", cookie=alex, data=pasted)[1]["booking"] == booking_id
        csv_draft = request(base, path + "/pastes/" + csv_id, cookie=alex)[1]
        current_rail, = request(base, rail_path, cookie=alex)[1]["bookings"]
        current_car, = request(base, car_path, cookie=alex)[1]["bookings"]
        assert current_car["kind"] == "car" and current_car["private"]["returnInstructions"] == "BUZON-PRIVADO"
        assert (current_car["arriveDate"], current_car["arrive"]) == ("2027-02-23", "18:00")
        assert request(base, car_path + "/documents/" + car_id, cookie=alex)[1] == pdf
        assert (current_rail["kind"], current_rail["trainNumber"], current_rail["private"]["seat"]) == ("train", "IC 20", "PRIV-3B")
        votes = {i["id"]: (i["myVote"], i["votesYes"]) for i in request(base, rail_path, cookie=alex)[1]["ideas"]}
        assert votes == {"idea-para-conservar": ("yes", 1), "idea-para-corregir": (None, 0)}
        assert request(base, rail_path + "/duplicate/copia-para-retorno", cookie=alex, data=spec)[1]["id"] == duplicated
        request(base, copied + template + "/apply", cookie=alex, data={})
        state = request(base, copied, cookie=alex)[1]
        assert len(state["planned"]) == len(state["checklist"]) == 1
        assert state["planned"][0]["trainNumber"] == "IC 20" and "PRIV-3B" not in json.dumps(state)
        assert (csv_draft["format"], csv_draft["fields"]["location"]) == ("csv", "Panay")
        new_stay = request(base, path + "/pastes/" + csv_id + "/confirm", cookie=alex,
                           data={**csv_draft["fields"], "travelers": ["alex"]})[1]["id"]
        assert request(base, path + "/migrations", cookie=alex, data=table)[1]["entries"][0]["booking"] == new_stay
        request(base, path + "/bookings/" + new_stay + "/source", cookie=noa, status=404)
        assert request(base, path + "/pastes/" + ics_id, cookie=alex)[1]["fields"]["depart"] == "10:05"
        preparation, = request(base, path, cookie=alex)[1]["checklist"]
        assert (preparation["name"], preparation["done"], preparation["version"]) == ("Guardar pasaporte", True, 2)
        assert not request(base, path, cookie=noa)[1]["checklist"]
        assert request(base, path, cookie=alex)[1]["costs"]["totals"]["personal"] == {"PHP": "1250.25"}
        assert not request(base, path, cookie=noa)[1]["costs"]["entries"]
        connection = request(base, path, cookie=alex)[1]["connections"][0]
        assert (connection["gross"], connection["minimum"], connection["maximum"]) == (25, 20, 35)
        assert not request(base, path, cookie=noa)[1]["connections"]

        def pdf_text(document):
            return subprocess.run([*engine, "exec", "-i", name, "pdftotext", "-layout", "-", "-"],
                                  input=document, capture_output=True, check=True).stdout.decode()

        for visitor, scope in ((alex, "mine"), (noa, "group")):
            headers, document = request(base, path + "/itinerary.pdf?private=1&scope=" + scope,
                                        cookie=visitor, timeout=95)
            assert headers.get_content_type() == "application/pdf" and document.startswith(b"%PDF-")
            itinerary_text = pdf_text(document)
            assert "13:00" in itinerary_text and "FICT-B9" not in itinerary_text
            assert ("FICT-A7" in itinerary_text) == (scope == "mine")
        for document in concurrent_itineraries(base, alex):
            itinerary_text = pdf_text(document)
            assert all(value in itinerary_text for value in ("東京", "第30日", "02/03/2027"))
            assert itinerary_text.count("\f") > 1
        peak = cli("exec", name, "sh", "-c", "if test -r /sys/fs/cgroup/memory.peak; then cat /sys/fs/cgroup/memory.peak; fi")
        print(f"{args.arch} · dos itinerarios internacionales simultáneos", f"· pico {peak} bytes" if peak else "")
        screenshot = subprocess.check_output([
            *engine, "run", "--rm", "--pull=never", "--network=none", "--read-only", "--entrypoint", "pdftoppm",
            args.candidate, "-singlefile", "-scale-to-x", "6000", "-scale-to-y", "4000",
            "-png", "/app/fixtures/billete-ferry.pdf",
        ])
        printed = mixed_documents(base, alex, screenshot)
        assert "第30日" in pdf_text(printed)
        events = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in events.splitlines())["oom_kill"] == "0", events
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        print(f"{args.arch} · OCR de 24 MP y PDF · pico del ensayo",
              cli("exec", name, "cat", "/sys/fs/cgroup/memory.peak"), "bytes · cero muertes OOM")
        headers, raw = request(base, path + "/export.zip?doc=flight-a&map=1", cookie=alex)
        assert headers.get_content_type() == "application/zip"
        with zipfile.ZipFile(io.BytesIO(raw)) as export:
            manifest = json.loads(export.read("viaje.json"))
            attachment, = manifest["attachments"]
            assert attachment["bookingId"] == "flight-a" and export.read(attachment["path"]) == pdf
            estimate = manifest["connections"][0]
            assert (estimate["gross"], estimate["minimum"], estimate["maximum"]) == (25, 20, 35)
        request(base, path + "/export.zip?doc=flight-a", cookie=noa, status=404)
        base = start(candidate)
        library_owner = session(base)
        library, size, documents = offline_with_documents(base, library_owner, pdf)
        events = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in events.splitlines())["oom_kill"] == "0", events
        proc = dict(line.split(":", 1) for line in cli("exec", name, "cat", "/proc/1/status").splitlines() if ":" in line)
        print(f"{args.arch} · HTML con doce billetes · {size} bytes · pico RSS del servidor {proc['VmHWM'].strip()}"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        base = start(candidate)
        size = offline_folder(base, library_owner, library, documents)
        events = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in events.splitlines())["oom_kill"] == "0", events
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        print(f"{args.arch} · Carpeta ZIP con doce billetes · {size} bytes"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        base = start(candidate)
        fresh_copy = request(base, library + "/duplicate/copia-ensayo-memoria", cookie=library_owner, data={
            "title": "Ruta prevista", "date": "2028-02-01", "sections": ["itinerary"],
        })[1]["id"]
        copied_view = request(base, "/api/trips/" + fresh_copy, cookie=library_owner)[1]
        assert len(copied_view["planned"]) == 12 and not copied_view["bookings"]
        copy_peak = cli("exec", name, "cat", "/sys/fs/cgroup/memory.peak")
        counts = cli("exec", name, "python3", "-c",
                     "import sqlite3,sys; db=sqlite3.connect('/data/trippanel.sqlite3'); "
                     "print(*[db.execute('SELECT count(*),coalesce(sum(length(content)),0) FROM documents WHERE trip=?', "
                     "(trip,)).fetchone() for trip in sys.argv[1:]])", library.rsplit("/", 1)[-1], fresh_copy)
        assert counts.endswith("(0, 0)") and counts.startswith("(12, "), counts
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · Copia de doce reservas · documentos y bytes en origen y destino {counts}"
              f" · pico del contenedor {copy_peak} bytes")
        base = start(candidate)
        view = request(base, library, cookie=library_owner)[1]
        html = request(base, library + "/offline?schedule=1", cookie=library_owner)[1]
        assert html.count(b'data-schedule="') == 12 and b"data:application/pdf;base64," not in html
        stay = view["bookings"][0]
        patch = {"format": "trippanel-schedule-v1", "trip": view["id"], "member": view["me"],
                 "booking": stay["id"], "version": 0, "base": {"start": [stay["date"], stay["checkIn"]]},
                 "edits": {"start": [stay["date"], "17:15"]}, "reason": "Aviso de recepción"}
        review = request(base, library + "/proposals/review", cookie=library_owner, data={"patch": patch})[1]
        assert len(review["changes"]) == 1 and not review["changes"][0]["conflict"]
        submission = {"patch": patch, "reviewVersion": review["version"]}
        proposal = request(base, library + "/proposals/submit", cookie=library_owner, data=submission)[1]
        assert proposal["status"] == "pending"
        assert request(base, library + "/proposals/submit", cookie=library_owner, data=submission)[1] == proposal
        events = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in events.splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · Edición offline de 12 reservas con billetes en origen · {len(html)} bytes de HTML"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        base = start(candidate)
        pdf_bytes, html_bytes = shared_document(base, library_owner, pdf)
        events = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in events.splitlines())["oom_kill"] == "0", events
        print(f"{args.arch} · Doce tramos comparten un PDF de {pdf_bytes} bytes · HTML de {html_bytes} bytes"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes · cero muertes OOM")
        base = start(candidate)
        calendar_file = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", *(
            f"BEGIN:VEVENT\r\nUID:qa-{i}\r\nSUMMARY:Hotel {i}\r\nDTSTART:20270220T020500Z\r\n"
            f"DESCRIPTION:{'Información de la estancia. ' * 75}\r\nEND:VEVENT"
            for i in range(200)
        ), "END:VCALENDAR"])
        batch = {"format": "ics", "text": calendar_file}
        first = request(base, path + "/migrations", cookie=alex, data=batch, timeout=30)[1]["entries"]
        retry = request(base, path + "/migrations", cookie=alex, data=batch, timeout=30)[1]["entries"]
        assert len(first) == 200 and all(row["state"] == "new" for row in first)
        assert [(r["state"], r["id"]) for r in retry] == [("pending", r["id"]) for r in first]
        memory = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in memory.splitlines())["oom_kill"] == "0"
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        print(f"{args.arch} · ICS de 200 eventos y reimportación · {len(calendar_file.encode())} bytes"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        notes_trip = "/api/trips/" + request(base, "/api/trips", cookie=alex, data={
            "title": "Cuaderno de ruta", "date": "2027-02-01", "timezone": "Asia/Manila", "name": "Alex",
        })[1]["id"]
        body = "Viajar en ferry. " * 470
        for i in range(256):
            request(base, notes_trip + f"/notes/anotacion-viaje-{i:04d}", cookie=alex, data={
                "title": f"Nota {i}", "version": 0, "body": body, "shared": i % 2 == 0,
            })
        base = start(candidate)
        summaries = request(base, notes_trip + "/notes", cookie=alex)[1]
        assert len(summaries["items"]) == 25 and not any("body" in row for row in summaries["items"])
        notes_state = request(base, notes_trip, cookie=alex)[1]
        assert body not in json.dumps(notes_state)
        html = request(base, notes_trip + "/offline?notes=personal", cookie=alex)[1]
        assert html.count(body.encode()) == 128
        raw = request(base, notes_trip + "/export.zip?notes=all", cookie=alex)[1]
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            manifest = json.loads(archive.read("viaje.json"))
            entries = json.loads(archive.read(manifest["notesFile"]))
            assert len(entries) == 256 and all(n["body"] == body for n in entries)
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        events = dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())
        assert events["oom_kill"] == "0", events
        print(f"{args.arch} · 256 notas · {len(body.encode()) * 256} bytes de texto · página de 25, HTML de 128 y ZIP de 256"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        idea_note = "Puesto de artesanía. " * 45
        for i in range(256):
            request(base, notes_trip + f"/ideas/idea-de-excursion-{i:04d}", cookie=alex, data={
                "name": f"Visita {i}", "day": "2027-02-03", "note": idea_note, "shared": i % 2 == 0,
                "lat": 0, "lon": 120.123456, "version": 0})
        base = start(candidate)
        html = request(base, notes_trip + "/offline?ideas=personal", cookie=alex)[1]
        assert html.count(idea_note.strip().encode()) == 128 and b"120.123456" not in html
        assert html.count(b'data-version="1"') == 128
        patch = {"format": "trippanel-idea-v1", "trip": notes_state["id"], "member": notes_state["me"],
            "id": "idea-de-excursion-0001", "version": 1, "base": {"day": "2027-02-03"}, "edits": {"day": "2027-02-04"}}
        preview = request(base, notes_trip + "/ideas/review", cookie=alex, data={"patch": patch})[1]
        assert len(preview["changes"]) == 1 and not preview["changes"][0]["conflict"]
        result = request(base, notes_trip + "/ideas/apply", cookie=alex, data={"patch": patch, "reviewVersion": 1})[1]
        assert result["version"] == 2
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        events = cli("exec", name, "cat", "/sys/fs/cgroup/memory.events")
        assert dict(line.split() for line in events.splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · 128 de 256 ideas en HTML · {len(html)} bytes · revisión de un cambio"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        # Compare cold starts on the same populated volume and with the same request.
        device = {"action": "status", "device": secrets.token_urlsafe(24)}
        profile_peaks = []
        for options in ((), ("-e", "TRIPPANEL_PUSH_PRIVATE_KEY=" + secrets.token_urlsafe(32),
                             "-e", "TRIPPANEL_PUSH_CONTACT=mailto:prueba@example.invalid")):
            base = start(candidate, *options)
            prefs = request(base, path + "/device-push", cookie=alex, data=device)[1]
            assert prefs["state"] == "off" and bool(prefs["key"]) == bool(options)
            if options:
                saved = request(base, path + "/device-push", cookie=alex, data={
                    **device, "action": "save", "vapid": prefs["key"], "p256dh": prefs["key"],
                    "auth": secrets.token_urlsafe(16), "endpoint": "https://fcm.googleapis.com/fcm/send/ficticio",
                    "kinds": [], "lead": 30, "changes": False,
                })[1]
                assert saved["state"] == "active"
                request(base, path + "/device-push", cookie=alex, data={**device, "action": "disable"})
            profile_peaks.append(int(cli("exec", name, "cat", "/sys/fs/cgroup/memory.peak")))
            assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
            assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · arranque sin push {profile_peaks[0]} bytes · arranque y alta con push {profile_peaks[1]} bytes")
        history_cookie = historical_flights(base)
        base = start(candidate)
        started = time.monotonic()
        headers, history = request(base, "/api/flight-history", cookie=history_cookie)
        milliseconds = (time.monotonic() - started) * 1000
        assert history["stats"] == {"total": 1024, "flown": 8, "trips": 8, "missed": 0, "pending": 1016,
                                    "destinations": 1, "km": None, "mapped": 0}
        assert history["pages"] == 41 and len(history["rows"]) == 25
        assert int(headers["Content-Length"]) < 24000
        assert len(request(base, "/api/flight-history?page=41", cookie=history_cookie)[1]["rows"]) == 24
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · historial de 1024 tramos en ocho viajes · primera respuesta {milliseconds:.1f} ms"
              f" · {headers['Content-Length']} bytes · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        base = start(candidate)
        length = bulk_drafts(base)
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · lote de 1000 filas y un PDF · vista inicial {length} bytes"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes · cero muertes OOM")
        base = start(candidate)
        length = cruise_stages(base)
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · crucero de 200 etapas y 199 escalas con billete compartido · vista {length} bytes"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes · cero muertes OOM")
        base = start(candidate)
        length = shared_wallets(base)
        counts = cli("exec", name, "python3", "-c",
                     "import sqlite3; db=sqlite3.connect('/data/trippanel.sqlite3'); "
                     "print(*db.execute('SELECT count(*),sum(length(content)) FROM wallet_files').fetchone(), "
                     "db.execute('SELECT count(*) FROM booking_wallets WHERE apple IS NOT NULL').fetchone()[0])")
        assert counts == f"1 {length} 3"
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · cartera de tres viajeros · una copia de {length} bytes"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes · cero muertes OOM")
        base = start(candidate)
        rescheduled_flight(base)
        assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
        assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
        print(f"{args.arch} · correo con cambio de día, reintento y aviso incompleto"
              f" · pico del contenedor {cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes")
        # The test mailbox shares only the network namespace. Its memory belongs to a separate cgroup.
        from imap_fixture import certificate
        base = start(candidate, "-e", "TRIPPANEL_IMAP_HOST=localhost", "-e", "TRIPPANEL_IMAP_PORT=19993",
                     "-e", "TRIPPANEL_IMAP_KEY=" + base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
                     "-e", "SSL_CERT_FILE=/tmp/imap-ca.pem")
        peer = name + "-mail"
        cli("run", "-d", "--pull=never", "--name", peer, "--network=container:" + name,
            "--read-only", "--cap-drop=ALL", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=32m", candidate, "sleep", "150")
        try:
            with tempfile.TemporaryDirectory() as folder:
                cert, key = certificate(Path(folder))
                for container, source, target in ((name, cert, "imap-ca.pem"), (peer, cert, "ca.pem"), (peer, key, "tls.key"),
                                               (peer, Path(__file__).with_name("imap_fixture.py"), "imap_fixture.py")):
                    with source.open("rb") as stream:
                        subprocess.run([*engine, "exec", "-i", container, "python3", "-c",
                                        "from pathlib import Path; import sys; Path(sys.argv[1]).write_bytes(sys.stdin.buffer.read())",
                                        "/tmp/" + target], stdin=stream, check=True)
            cli("exec", "-d", peer, "python3", "/tmp/imap_fixture.py", "/tmp/ca.pem", "/tmp/tls.key")
            cli("exec", peer, "python3", "-c",
                "import socket,time\nfor _ in range(50):\n try:\n  socket.create_connection(('localhost',19993),1).close(); break"
                "\n except OSError: time.sleep(.1)\nelse: raise TimeoutError('IMAPS')")
            cookie = session(base)
            inbox = "/api/trips/" + request(base, "/api/demo", cookie=cookie, data={})[1]["id"] + "/mail"
            link = request(base, inbox + "/imap", cookie=cookie, data={"action": "connect", "username": "viajero",
                           "folder": "Filipinas", "password": "clave-de-prueba", "automatic": False})[1]["source"]
            for _ in range(2):
                state = request(base, inbox + "/imap", cookie=cookie, timeout=30,
                                data={"action": "sync", "id": link["id"]})[1]["source"]
                assert state["status"] == "ok" and state["processed"] == 2 and state["skipped"] == 0, state
            request(base, inbox + "/imap", cookie=cookie, data={"action": "disconnect", "id": link["id"]})
            assert len(request(base, inbox, cookie=cookie)[1]["receipts"]) == 2
            assert cli("exec", name, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
            assert dict(line.split() for line in cli("exec", name, "cat", "/sys/fs/cgroup/memory.events").splitlines())["oom_kill"] == "0"
            print(f"{args.arch} · carpeta IMAP con dos correos y reintento · pico del contenedor "
                  f"{cli('exec', name, 'cat', '/sys/fs/cgroup/memory.peak')} bytes · cero muertes OOM")
        finally:
            cli("rm", "-f", peer)
        cli("stop", "-t", "6", name)
        assert cli("inspect", "--format", "{{.State.ExitCode}}", name) == "0"
        base = start(candidate, "-e", "TRIPPANEL_REQUIRE_EXISTING_DB=1")
        assert request(base, path + "/documents/flight-a", cookie=alex)[1] == pdf
        mode = (
            "retorno a " + args.previous
            if args.previous
            else "reinicio de la candidata"
        )
        print(
            f"{args.arch} · {candidate} · {mode} · permisos, PDF, revisión, ICS y aviso recuperados"
        )
    finally:
        stop()
        cli("volume", "rm", volume)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=["podman", "docker"], default="docker")
    parser.add_argument("--connection")
    parser.add_argument("--arch", choices=["amd64", "arm64"], required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--previous", help="Imagen anterior ya descargada por digest.")
    check(parser.parse_args())
