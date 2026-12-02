"""Revisa una propuesta de correo antigua antes de aprobarla tras una actualización."""

import argparse
import base64
from email.message import EmailMessage
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "avisos.sqlite3"
    example = json.loads((ROOT / "fixtures/reprogramaciones-es-en.json").read_text())["es"]
    msg = EmailMessage()
    msg["From"] = "reservas@operador.example"
    msg["Subject"] = example["subject"]
    msg.set_content(example["body"].replace("Fecha: 6 de febrero de 2027", "Fecha: 2027-02-06"))
    upload = {"file": base64.b64encode(msg.as_bytes()).decode()}
    with running(previous, db) as base:
        alex, sam = session(base), session(base)
        path = "/api/trips/" + request(base, "/api/demo", cookie=alex, data={})[1]["id"]
        token = request(base, path + "/invite", cookie=alex, data={"member": "sam"})[1]["token"]
        request(base, "/api/join", cookie=sam, data={"token": token})
        old = request(base, path + "/mail/import", cookie=alex, data=upload)[1]["change_id"]
        view = request(base, path, cookie=alex)[1]
        assert view["changes"][0]["patch"] == {"depart": "23:30", "bagDropCloses": "22:45"}
        old_url = path + "/changes/" + old + "/approve"
    with running(ROOT, db) as base:
        token = request(base, path + "/credentials", cookie=sam, data={"label": "Revisor de prueba", "scopes": ["review"]})[1]["token"]
        rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": "approve_change", "arguments": {"change": old}}}
        response = request(base, "/mcp", data=rpc, headers={"Authorization": "Bearer " + token,
                           "Accept": "application/json, text/event-stream"})[1]
        review = response["result"]["structuredContent"]
        assert review["status"] == "review" and review["id"] != old
        assert request(base, old_url, cookie=alex, data={})[1] == review
        assert request(base, path + "/mail/import", cookie=sam, data=upload)[1]["change_id"] == review["id"]
        view = request(base, path, cookie=sam)[1]
        assert not view["notices"] and view["bookings"][0]["revision"] == 0
        assert view["changes"][0]["patch"]["arriveDate"] == "2027-02-08"
    with running(previous, db) as base:
        request(base, old_url, cookie=alex, data={}, status=404)
        request(base, path + "/changes/" + review["id"] + "/approve", cookie=sam, data={})
    copy_database(db, directory / "copia")
    copy_database(directory / "copia", directory / "recuperada", restore=True)
    with running(ROOT, directory / "recuperada") as base:
        view = request(base, path, cookie=alex)[1]
        flight = next(b for b in view["bookings"] if b["id"] == "flight-a")
        assert (flight["date"], flight["arriveDate"], flight["flightNumber"]) == ("2027-02-07", "2027-02-08", "Q7202")
        assert view["notices"] == [review["id"]] and flight["revision"] == 1
        assert request(base, path + "/mail/import", cookie=alex, data=upload)[1]["state"] == "applied"
    print("Aviso antiguo comparado de nuevo, una aprobación del cambio completo y una sola notificación tras restaurar.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
