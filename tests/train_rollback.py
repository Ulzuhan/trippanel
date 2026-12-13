"""Ensaya trenes, restaurantes, actividades y alquileres con un servidor anterior a esas categorías."""

import argparse
import base64
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def running(root, db, settings=None, *, port=0):
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRIPPANEL_")}
    env.update(settings or {})
    with subprocess.Popen([sys.executable, "server.py", "--port", str(port), "--db", str(db)],
                          cwd=root, env=env, stdout=subprocess.PIPE, text=True) as app:
        try:
            url = app.stdout.readline().strip().removeprefix("TripPanel en ")
            assert url.startswith("http://127.0.0.1:"), url
            yield url
        finally:
            app.terminate()


def check(previous, db):
    ticket = (ROOT / "fixtures" / "billete-ferry.pdf").read_bytes()
    strict = {"TRIPPANEL_REQUIRE_EXISTING_DB": "1"}
    with running(previous, db) as url:
        alex = session(url)
        trip = request(url, "/api/demo", cookie=alex, data={})[1]["id"]
        path = "/api/trips/" + trip
        share = request(url, path + "/share", cookie=alex, data={})[1]["share"]
    with running(ROOT, db, strict) as url:
        assert request(url, path + "/documents/ferry-a", cookie=alex)[1] == ticket
        bid = request(url, path + "/bookings", cookie=alex, data={
            "kind": "train", "date": "2027-02-10", "from": "Estación Norte", "to": "Estación Sur",
            "depart": "21:00", "arrive": "08:00", "arriveDate": "2027-02-11", "travelers": ["alex"],
            "trainNumber": "IC 82", "platform": "4A", "seat": "PRIV-C2", "pdf": base64.b64encode(ticket).decode(),
        })[1]["id"]
        visits = {}
        car = request(url, path + "/bookings", cookie=alex, data={
            "kind": "car", "date": "2027-02-08", "from": "Oficina Norte", "to": "Oficina Sur",
            "depart": "09:00", "arrive": "10:00", "arriveDate": "2027-02-10", "travelers": ["alex"],
            "returnInstructions": "CAJA-PRIVADA", "pdf": base64.b64encode(ticket).decode(),
        })[1]["id"]
        for kind, name in (("activity", "Observatorio"), ("restaurant", "Casa Lila")):
            visits[kind] = request(url, path + "/bookings", cookie=alex, data={
                "kind": kind, "location": name, "date": "2027-02-10", "depart": "23:15", "arrive": "01:00",
                "arriveDate": "2027-02-11", "travelers": ["alex"], "address": "PUERTA-PRIVADA", "partySize": 4,
                "pdf": base64.b64encode(ticket).decode(),
            })[1]["id"]

    def booking(url, booking_id):
        return next(b for b in request(url, path, cookie=alex)[1]["bookings"] if b["id"] == booking_id)

    def calendar(url):
        result = request(url, "/s/" + share + "/calendar.ics")[1].decode().replace("\r\n ", "")
        assert f"UID:{trip}.{bid}@trippanel" in result and "PRIV-C2" not in result
        assert all(f"UID:{trip}.{vid}@trippanel" in result for vid in visits.values())
        assert "PUERTA-PRIVADA" not in result
        assert f"UID:{trip}.{car}@trippanel" in result and "CAJA-PRIVADA" not in result
        return result

    with running(previous, db) as url:
        assert booking(url, bid)["kind"] == "transfer"
        assert request(url, path + "/documents/" + bid, cookie=alex)[1] == ticket
        assert request(url, path + "/itinerary.pdf", cookie=alex, timeout=30)[1].startswith(b"%PDF")
        assert "DTSTART:20270210T130000Z" in calendar(url)
        for vid in visits.values():
            old = booking(url, vid)
            assert old["kind"] == "transfer" and old["from"] == old["to"] == old["location"]
            assert request(url, path + "/documents/" + vid, cookie=alex)[1] == ticket
        old_car = booking(url, car)
        assert (old_car["kind"], old_car["from"], old_car["to"]) == ("transfer", "Oficina Norte", "Oficina Sur")
        assert request(url, path + "/documents/" + car, cookie=alex)[1] == ticket
        for booking_id, clock in ((bid, "21:10"), (visits["activity"], "23:25"), (car, "09:30")):
            request(url, path + "/proposals", cookie=alex, data={
                "booking": booking_id, "time": clock, "reason": "Cambio confirmado",
            })
            changes = request(url, path, cookie=alex)[1]["changes"]
            proposal, = (c["id"] for c in changes if c["booking"] == booking_id and c["status"] == "pending")
            request(url, path + "/changes/" + proposal + "/approve", cookie=alex, data={})

    with running(ROOT, db, strict) as url:
        train = booking(url, bid)
        rental = booking(url, car)
        assert rental["kind"] == "car" and rental["private"]["returnInstructions"] == "CAJA-PRIVADA"
        assert (rental["depart"], rental["arriveDate"], rental["arrive"]) == ("09:30", "2027-02-10", "10:00")
        assert request(url, path + "/documents/" + car, cookie=alex)[1] == ticket
        assert (train["kind"], train["trainNumber"], train["platform"], train["private"]["seat"]) == (
            "train", "IC 82", "4A", "PRIV-C2")
        assert (train["depart"], train["revision"]) == ("21:10", 1)
        assert "DTSTART:20270210T131000Z" in calendar(url)
        assert request(url, path + "/documents/" + bid, cookie=alex)[1] == ticket
        for kind, vid in visits.items():
            visit = booking(url, vid)
            assert (visit["kind"], visit["arrive"], visit["arriveDate"]) == (kind, "01:00", "2027-02-11")
            assert visit["depart"] == ("23:25" if kind == "activity" else "23:15")
            assert visit["private"]["address"] == "PUERTA-PRIVADA" and visit["private"]["partySize"] == 4
            assert request(url, path + "/documents/" + vid, cookie=alex)[1] == ticket
    print("Retorno verificado entre dos servidores con la misma base, billete, evento y horario aprobado.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True, type=Path)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().previous.resolve(), Path(tmp) / "trip.sqlite3")
