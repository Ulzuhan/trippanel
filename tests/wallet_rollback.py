"""Guarda el pase, modifica la reserva con el servidor anterior y restaura la cartera."""

import argparse
import base64
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running
from wallet_fixture import air_pass_fields, sample_pass

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "cartera.sqlite3"
    with running(previous, db) as base:
        alex, sam = session(base), session(base)
        path = "/api/trips/" + request(base, "/api/demo", cookie=alex, data={})[1]["id"]
        token = request(base, path + "/invite", cookie=alex, data={"member": "sam"})[1]["token"]
        request(base, "/api/join", cookie=sam, data={"token": token})
        public = "/s/" + request(base, path + "/share", cookie=alex, data={})[1]["share"]
    original = sample_pass(fields=air_pass_fields())
    google = "https://pay.google.com/gp/v/save/dW5v.ZG9z.dHJlcw"
    wallet = path + "/bookings/flight-a/wallet"
    with running(ROOT, db) as base:
        request(base, wallet, cookie=sam, data={"kind": "apple", "value": base64.b64encode(original).decode(), "version": 0})
        request(base, wallet, cookie=sam, data={"kind": "google", "value": google, "version": 1})
    with running(previous, db) as base:
        request(base, wallet, cookie=sam, status=404)
        request(base, path + "/proposals", cookie=alex, data={"booking": "flight-a", "time": "18:30", "reason": "Nueva salida"})
        change = request(base, path, cookie=alex)[1]["changes"][0]["id"]
        request(base, path + "/changes/" + change + "/approve", cookie=alex, data={})
        assert google.encode() not in request(base, public + "/calendar.ics")[1]
    copy_database(db, directory / "copia")
    copy_database(directory / "copia", directory / "restaurada", restore=True)
    with running(ROOT, directory / "restaurada") as base:
        bookings = request(base, path, cookie=sam)[1]["bookings"]
        assert next(b for b in bookings if b["id"] == "flight-a")["depart"] == "18:30"
        assert request(base, wallet, cookie=sam)[1] == {"version": 2, "apple": True, "google": True}
        assert request(base, wallet + "/apple.pkpass", cookie=sam)[1] == original
        assert request(base, wallet + "/boarding", cookie=sam)[1]["fields"]["departureGate"] == "F12"
        assert request(base, wallet + "/google", cookie=sam)[1]["url"] == google
        assert request(base, wallet, cookie=alex)[1] == {"version": 0, "apple": False, "google": False}
    print("Cartera personal recuperada con firma original y horario aprobado durante el retorno.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
