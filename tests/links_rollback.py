"""Guarda enlaces con etiqueta, vuelve a la versión anterior, cambia el horario y regresa sin perderlos."""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database

PROVIDER = "https://reservas.example.test/ferry/RESERVA-71"
CHECKIN = "https://reservas.example.test/check-in/CHECKIN-72"
MAILBOX = "https://mail.google.com/mail/u/0/#inbox/BUZON-74"


def links(base, path, cookie, booking):
    private = next(b for b in request(base, path, cookie=cookie)[1]["bookings"] if b["id"] == booking).get("private", {})
    return private.get("url"), [(link["kind"], link["url"]) for link in private.get("links", [])]


def check(previous, directory):
    db = directory / "enlaces.sqlite3"
    with running(ROOT, db) as base:
        alex, sam = session(base), session(base)
        path = "/api/trips/" + request(base, "/api/demo", cookie=alex, data={})[1]["id"]
        token = request(base, path + "/invite", cookie=alex, data={"member": "sam"})[1]["token"]
        request(base, "/api/join", cookie=sam, data={"token": token})
        public = "/s/" + request(base, path + "/share", cookie=alex, data={})[1]["share"]
        booking = request(base, path + "/bookings", cookie=alex, data={
            "kind": "ferry", "date": "2027-02-08", "from": "Puerto Lila", "to": "Isla Prueba", "depart": "10:35",
            "travelers": ["alex", "sam"], "url": PROVIDER,
            "links": [{"kind": "checkin", "url": CHECKIN}, {"kind": "source", "url": MAILBOX}],
        })[1]["id"]
        assert links(base, path, sam, booking) == (PROVIDER, [("checkin", CHECKIN)])
    with running(previous, db) as base:
        # The previous release still opens the booking link and edits the booking.
        assert links(base, path, sam, booking)[0] == PROVIDER
        request(base, path + "/proposals", cookie=alex, data={"booking": booking, "time": "11:15", "reason": "Nueva salida"})
        change = request(base, path, cookie=alex)[1]["changes"][0]["id"]
        request(base, path + "/changes/" + change + "/approve", cookie=alex, data={})
        for page in (public, public + "/calendar.ics"):
            body = request(base, page)[1]
            assert not any(secret in body for secret in (b"RESERVA-71", b"CHECKIN-72", b"BUZON-74")), page
    copy_database(db, directory / "copia")
    copy_database(directory / "copia", directory / "restaurada", restore=True)
    with running(ROOT, directory / "restaurada") as base:
        saved = next(b for b in request(base, path, cookie=sam)[1]["bookings"] if b["id"] == booking)
        assert (saved["depart"], saved["revision"]) == ("11:15", 1), saved
        assert links(base, path, alex, booking) == (PROVIDER, [("checkin", CHECKIN), ("source", MAILBOX)])
        assert links(base, path, sam, booking) == (PROVIDER, [("checkin", CHECKIN)])
    print("Enlaces con etiqueta conservados tras cambiar el horario con la versión anterior y restaurar la copia.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
