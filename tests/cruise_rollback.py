"""Ensaya cambios de horario en la versión anterior y restaura las etapas del crucero."""

import argparse
import base64
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "crucero.sqlite3"
    with running(previous, db) as base:
        owner = session(base)
        path = "/api/trips/" + request(base, "/api/demo", cookie=owner, data={})[1]["id"]
        public = "/s/" + request(base, path + "/share", cookie=owner, data={})[1]["share"]
    with running(ROOT, db) as base:
        ticket = (ROOT / "fixtures/billete-ferry.pdf").read_bytes()
        first = {"kind": "cruise", "date": "2027-02-08", "from": "Cebú", "to": "Coron", "depart": "16:00",
                 "arriveDate": "2027-02-09", "arrive": "08:00", "travelers": ["alex"], "ship": "Sampaguita"}
        a, b = request(base, path + "/bookings", cookie=owner, data={
            **first, "cabin": "CAM-23", "pdf": base64.b64encode(ticket).decode(), "additionalLegs": [
                {**first, "from": "Coron", "to": "Manila", "date": "2027-02-09", "arriveDate": "2027-02-10"}],
        })[1]["legIds"]
    with running(previous, db) as base:
        before = request(base, path, cookie=owner)[1]["bookings"]
        assert all(x["kind"] == "ferry" for x in before if x["id"] in (a, b))
        assert request(base, path + "/documents/" + b, cookie=owner)[1] == ticket
        request(base, path + "/proposals", cookie=owner, data={"booking": b, "time": "17:30", "reason": "Aviso de la naviera"})
        change = request(base, path, cookie=owner)[1]["changes"][0]["id"]
        request(base, path + "/changes/" + change + "/approve", cookie=owner, data={})
        ics = request(base, public + "/calendar.ics")[1].replace(b"\r\n ", b"")
        assert b"CAM-23" not in ics and (b + "@trippanel").encode() in ics
    copy_database(db, directory / "copia")
    copy_database(directory / "copia", directory / "restaurada", restore=True)
    with running(ROOT, directory / "restaurada") as base:
        stages = {x["id"]: x for x in request(base, path, cookie=owner)[1]["bookings"] if x["kind"] == "cruise"}
        assert stages[a]["portCall"]["depart"] == "17:30" and stages[a]["private"]["cabin"] == "CAM-23"
        assert stages[b]["ship"] == "Sampaguita" and request(base, path + "/documents/" + b, cookie=owner)[1] == ticket
        request(base, public, status=404)
        request(base, public + "/calendar.ics", status=404)
        renewed = request(base, path + "/share", cookie=owner, data={})[1]["share"]
        calendar = request(base, "/s/" + renewed + "/calendar.ics")[1].replace(b"\r\n ", b"")
        assert all((stage + "@trippanel").encode() in calendar for stage in (a, b))
        assert calendar.count(b"CATEGORIES:CRUISE") == 2 and b"CAM-23" not in calendar
    print("Crucero recuperado con las dos etapas, sus permisos, el billete y el horario aprobado durante el retorno.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
