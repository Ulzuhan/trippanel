"""Ejercita el billete compartido antes y después de volver a una revisión con reservas individuales."""

import argparse
import base64
from pathlib import Path
from tempfile import TemporaryDirectory

from image_smoke import request, session
from trip_copy_rollback import ROOT, running, copy_database


def check(previous, directory):
    db = directory / "trip.sqlite3"
    original = (ROOT / "fixtures" / "billete-ferry.pdf").read_bytes()
    with running(ROOT, db) as url:
        owner, traveler = session(url), session(url)
        path = "/api/trips/" + request(url, "/api/demo", cookie=owner, data={})[1]["id"]
        invite = request(url, path + "/invite", cookie=owner, data={"member": "sam"})[1]
        request(url, "/api/join", cookie=traveler, data=invite)
        leg = {"kind": "ferry", "date": "2027-02-08", "depart": "08:00", "from": "Cebú", "to": "Bohol",
               "departurePier": "Muelle norte"}
        payload = {**leg, "requestId": "cambio-de-version", "travelers": ["alex"], "note": "SOLO-IDA",
                   "baggageAllowance": "MALETA-IDA",
                   "pdf": base64.b64encode(original).decode(), "locator": "FERRY-12",
                   "additionalLegs": [{**leg, "from": "Bohol", "to": "Cebú", "depart": "19:00", "travelers": ["sam"]}]}
        result = request(url, path + "/bookings", data=payload, cookie=owner)[1]
        first, second = result["legIds"]
        schedule = {"format": "trippanel-schedule-v1", "trip": path.split("/")[-1], "member": "sam", "booking": second,
                    "version": 0, "reason": "Aviso del puerto", "base": {"start": ["2027-02-08", "19:00"]},
                    "edits": {"start": ["2027-02-08", "18:30"]}}
        submission = {"patch": schedule, "reviewVersion": 0}
        change_id = request(url, path + "/proposals/submit", cookie=traveler, data=submission)[1]["proposal"]
        text = "Confirmación · solicitud confidencial del tercer pasajero"
        draft = request(url, path + "/pastes", cookie=owner, data={"text": text})[1]["id"]
        pasted = request(url, path + "/pastes/" + draft + "/confirm", cookie=owner,
                         data={**leg, "travelers": ["sam"], "additionalLegs": [{**leg, "travelers": ["alex"]}]})[1]["id"]
        source = path + "/bookings/" + pasted + "/source"

    with running(previous, db) as url:
        state = request(url, path, cookie=traveler)[1]
        legs = [b for b in state["bookings"] if b["id"] in (first, second)]
        assert [b["kind"] for b in legs] == ["ferry", "ferry"]
        assert "SOLO-IDA" not in str(state) and "attachment" not in legs[1]["private"]
        assert "MALETA-IDA" not in str(state)
        assert request(url, path + "/documents/" + first, cookie=owner)[1] == original
        assert not request(url, source, cookie=traveler)[1]["text"]
        request(url, path + "/documents/" + first, cookie=traveler, status=404)
        request(url, path + "/documents/" + second, cookie=traveler, status=404)
        change, = [c for c in request(url, path, cookie=owner)[1]["changes"] if c["booking"] == second]
        assert (change["id"], change["patch"], change["status"]) == (change_id, {"depart": "18:30"}, "pending")
        request(url, path + "/changes/" + change["id"] + "/approve", cookie=owner, data={})

    backup, restored = directory / "backup.db", directory / "restored.db"
    copy_database(db, backup)
    copy_database(backup, restored, restore=True)
    for database in (db, restored):
        with running(ROOT, database) as url:
            assert request(url, path + "/bookings", data=payload, cookie=owner)[1] == result
            state = request(url, path, cookie=traveler)[1]
            a, b = [b for b in state["bookings"] if b["id"] in (first, second)]
            assert (a["depart"], a["revision"], b["depart"], b["revision"]) == ("08:00", 0, "18:30", 1)
            assert b["multiLeg"]["id"] == first and b["ticketChanged"] and "SOLO-IDA" not in str(state)
            assert a["departurePier"] == b["departurePier"] == "Muelle norte"
            owned = request(url, path, cookie=owner)[1]["bookings"]
            assert next(leg for leg in owned if leg["id"] == first)["private"]["baggageAllowance"] == "MALETA-IDA"
            assert "MALETA-IDA" not in str(state)
            assert request(url, path + "/proposals/submit", cookie=traveler, data=submission)[1] == {
                "proposal": change_id, "status": "applied"}
            assert state["notices"].count(change_id) == 1
            assert request(url, path + "/documents/" + second, cookie=traveler)[1] == original
            request(url, path + "/documents/" + first, cookie=traveler, status=404)
            assert request(url, source, cookie=owner)[1]["text"] == text
            request(url, source, cookie=traveler, status=404)
    print("Retorno y restauración verificados con dos tramos, una corrección de horario y un billete compartido.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
