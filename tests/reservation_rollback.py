"""Ensaya 0.8 → candidata → 0.8 → candidata, incluida la restauración de una copia."""

import argparse
import base64
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "viajes.sqlite3"
    strict = {"TRIPPANEL_REQUIRE_EXISTING_DB": "1"}
    with running(previous, db) as base:
        alex = session(base)
        trip = request(base, "/api/demo", cookie=alex, data={})[1]["id"]
        extra = request(base, "/api/trips", cookie=alex, data={
            "title": "Regreso", "name": "Alex", "date": "2027-02-08", "timezone": "UTC",
        })[1]["id"]
        route = "/api/trips/" + extra
        owner = request(base, route, cookie=alex)[1]["me"]
        other = session(base)
        invite = request(base, route + "/invite", cookie=alex, data={"name": "Mar", "role": "viewer"})[1]
        request(base, "/api/join", cookie=other, data=invite)
        leg = {"kind": "ferry", "date": "2027-02-08", "from": "Puerto", "to": "Isla",
               "depart": "09:00", "travelers": [owner]}
        pdf = (ROOT / "fixtures" / "billete-ferry.pdf").read_bytes()
        encoded = base64.b64encode(pdf).decode()
        first, last = request(base, route + "/bookings", cookie=alex, data={
            **leg, "pdf": encoded, "additionalLegs": [{**leg, "from": "Isla", "to": "Puerto", "depart": "12:30"}],
        })[1]["legIds"]
        path = "/api/trips/" + trip
        public = "/s/" + request(base, path + "/share", cookie=alex, data={})[1]["share"]
        request(base, path + "/documents/flight-a", cookie=alex)
    with running(ROOT, db, strict) as base:
        pending = request(base, path + "/booking-changes", cookie=alex, data={
            "booking": "ferry-a", "operation": "cancel", "reason": "Aviso", "revision": 0,
        })[1]["id"]
        document = request(base, route + "/documents", cookie=alex, data={
            "booking": first, "name": "asiento.pdf", "requestId": "asiento", "file": encoded, "travelers": [],
        })[1]["id"]
        for target, bid in ((path, "flight-a"), (route, first), (route, last)):
            change = request(base, target + "/booking-changes", cookie=alex, data={
                "booking": bid, "operation": "cancel", "reason": "Aviso", "revision": 0,
            })[1]["id"]
            request(base, target + "/changes/" + change + "/approve", cookie=alex, data={"confirmBooking": bid})
            if bid == first:
                assert request(base, route, cookie=alex)[1]["bookings"][0]["ticketChanged"]
                assert request(base, route + "/documents/" + last, cookie=alex)[1] == pdf
                request(base, route + "/documents/" + last, cookie=other, status=404)
                request(base, route + "/documents/" + document, cookie=alex, status=404)
        assert len(request(base, route, cookie=alex)[1]["cancelled"]) == 2
        assert not request(base, route, cookie=other)[1]["cancelled"]
    with running(previous, db, strict) as base:
        old = request(base, path, cookie=alex)[1]
        assert all(b["id"] != "flight-a" for b in old["bookings"])
        assert all(c["booking"] != "flight-a" for c in old["changes"])
        request(base, path + "/changes/" + pending + "/approve", cookie=alex, data={}, status=404)
        assert f"UID:{trip}.flight-a@trippanel".encode() not in request(base, public + "/calendar.ics")[1]
        request(base, path + "/documents/flight-a", cookie=alex, status=404)
        booking = request(base, path + "/bookings", cookie=alex, data={
            "kind": "ferry", "date": "2027-02-08", "from": "Puerto", "to": "Isla", "depart": "11:30",
            "travelers": ["alex"],
        })[1]["id"]
        request(base, path + "/proposals", cookie=alex, data={"booking": booking, "time": "11:45", "reason": "Aviso"})
        proposal = request(base, path, cookie=alex)[1]["changes"][0]["id"]
        request(base, path + "/changes/" + proposal + "/approve", cookie=alex, data={})
        for member in (alex, other):
            old = request(base, route, cookie=member)[1]
            assert old["bookings"] == [] and old["changes"] == []
            request(base, route + "/documents/" + last, cookie=member, status=404)
        request(base, route + "/delete", cookie=other, data={"title": "Regreso"}, status=403)
        request(base, route + "/delete", cookie=alex, data={"title": "Regreso"})
    copy_database(db, directory / "copia")
    restored = directory / "restaurada"
    copy_database(directory / "copia", restored, restore=True)
    with running(ROOT, restored, strict) as base:
        view = request(base, path, cookie=alex)[1]
        assert [b["id"] for b in view["cancelled"]] == ["flight-a"]
        assert next(c for c in view["changes"] if c["id"] == pending)["status"] == "pending"
        assert next(b for b in view["bookings"] if b["id"] == booking)["depart"] == "11:45"
        request(base, path + "/documents/flight-a", cookie=alex, status=404)
    with closing(sqlite3.connect(restored)) as connection:
        assert connection.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert not connection.execute("SELECT 1 FROM trips WHERE id=?", (extra,)).fetchone()
        for table in ("booking_records", "documents", "booking_documents", "booking_document_requests", "notices"):
            assert not connection.execute(f"SELECT 1 FROM {table} WHERE trip=?", (extra,)).fetchone()
        assert connection.execute("SELECT 1 FROM documents WHERE trip=? AND booking='flight-a'", (trip,)).fetchone()
    print("Cancelada oculta en 0.8, alta y corrección conservadas, borrado y restauración íntegros.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
