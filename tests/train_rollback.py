"""Ensaya una reserva nueva con el servidor anterior al soporte para trenes."""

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
def running(root, db):
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRIPPANEL_")}
    with subprocess.Popen([sys.executable, "server.py", "--port", "0", "--db", str(db)],
                          cwd=root, env=env, stdout=subprocess.PIPE, text=True) as app:
        try:
            url = app.stdout.readline().strip().removeprefix("TripPanel en ")
            assert url.startswith("http://127.0.0.1:"), url
            yield url
        finally:
            app.terminate()


def check(previous, db):
    ticket = (ROOT / "fixtures" / "billete-ferry.pdf").read_bytes()
    with running(ROOT, db) as url:
        alex = session(url)
        trip = request(url, "/api/demo", cookie=alex, data={})[1]["id"]
        path = "/api/trips/" + trip
        share = request(url, path + "/share", cookie=alex, data={})[1]["share"]
        bid = request(url, path + "/bookings", cookie=alex, data={
            "kind": "train", "date": "2027-02-10", "from": "Estación Norte", "to": "Estación Sur",
            "depart": "21:00", "arrive": "08:00", "arriveDate": "2027-02-11", "travelers": ["alex"],
            "trainNumber": "IC 82", "platform": "4A", "seat": "PRIV-C2", "pdf": base64.b64encode(ticket).decode(),
        })[1]["id"]

    def booking(url):
        return next(b for b in request(url, path, cookie=alex)[1]["bookings"] if b["id"] == bid)

    def calendar(url):
        result = request(url, "/s/" + share + "/calendar.ics")[1].decode().replace("\r\n ", "")
        assert f"UID:{trip}.{bid}@trippanel" in result and "PRIV-C2" not in result
        return result

    with running(previous, db) as url:
        assert booking(url)["kind"] == "transfer"
        assert request(url, path + "/documents/" + bid, cookie=alex)[1] == ticket
        assert request(url, path + "/itinerary.pdf", cookie=alex, timeout=30)[1].startswith(b"%PDF")
        assert "DTSTART:20270210T130000Z" in calendar(url)
        request(url, path + "/proposals", cookie=alex, data={
            "booking": bid, "time": "21:10", "reason": "Cambio confirmado en taquilla",
        })
        changes = request(url, path, cookie=alex)[1]["changes"]
        proposal, = (c["id"] for c in changes if c["booking"] == bid and c["status"] == "pending")
        request(url, path + "/changes/" + proposal + "/approve", cookie=alex, data={})

    with running(ROOT, db) as url:
        train = booking(url)
        assert (train["kind"], train["trainNumber"], train["platform"], train["private"]["seat"]) == (
            "train", "IC 82", "4A", "PRIV-C2")
        assert (train["depart"], train["revision"]) == ("21:10", 1)
        assert "DTSTART:20270210T131000Z" in calendar(url)
        assert request(url, path + "/documents/" + bid, cookie=alex)[1] == ticket
    print("Retorno verificado entre dos servidores con la misma base, billete, evento y horario aprobado.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True, type=Path)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().previous.resolve(), Path(tmp) / "trip.sqlite3")
