"""Comprueba el historial privado al volver a una revisión sin marcas personales."""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "historial.sqlite3"
    with running(previous, db) as base:
        cookie = session(base)
        path = "/api/trips/" + request(base, "/api/trips", cookie=cookie, data={
            "title": "Viaje anterior", "timezone": "Asia/Manila", "date": "2020-02-01", "name": "Alex",
        })[1]["id"]
        me = request(base, path, cookie=cookie)[1]["me"]
        booking = request(base, path + "/bookings", cookie=cookie, data={
            "kind": "flight", "date": "2020-02-01", "depart": "13:00", "flightNumber": "TP123",
            "from": "Cebú", "to": "Coron", "travelers": [me],
        })[1]["id"]
    endpoint = path + "/bookings/" + booking + "/flight-outcome"
    def row(base):
        [result] = request(base, "/api/flight-history", cookie=cookie)[1]["rows"]
        return result
    with running(ROOT, db) as base:
        assert row(base)["state"] == "pending"
        request(base, endpoint, cookie=cookie, data={"state": "flown", "version": 0, "revision": 0})
        assert row(base)["state"] == "flown"
    with running(previous, db) as base:
        request(base, path + "/proposals", cookie=cookie, data={"booking": booking, "time": "12:30", "reason": "Horario"})
        change = request(base, path, cookie=cookie)[1]["changes"][0]["id"]
        request(base, path + "/changes/" + change + "/approve", cookie=cookie, data={})
    with running(ROOT, db) as base:
        current = row(base)
        assert (current["state"], current["review"], current["departure"]) == ("pending", 1, "12:30")
        request(base, endpoint, cookie=cookie, data={"state": "flown", "version": current["version"], "revision": 1})
        snapshot = directory / "snapshot.db"
        copy_database(db, snapshot)
    restored = directory / "restored.db"
    copy_database(snapshot, restored, restore=True)
    with running(ROOT, restored) as base:
        current = row(base)
        assert (current["state"], current["revision"], current["version"]) == ("flown", 1, 2)
    print("Historial verificado tras actualizar, aprobar una reprogramación en la revisión anterior y restaurar.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
