"""Ensaya un lote interrumpido, la confirmación en la revisión anterior y una restauración."""

import argparse
import base64
import hashlib
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "trip.db"
    with running(previous, db) as base:
        cookie = session(base)
        path = "/api/trips/" + request(base, "/api/demo", cookie=cookie, data={})[1]["id"]
    files = [("viaje.csv", b"id,tipo,fecha,origen,destino,salida\n1,ferry,2027-02-09,Cebu,Bohol,12:00"),
             ("billete.pdf", (ROOT / "fixtures/billete-ferry.pdf").read_bytes())]
    desc = [{"name": name, "size": len(raw), "sha": hashlib.sha256(raw).hexdigest()} for name, raw in files]
    with running(ROOT, db) as base:
        batch = path + "/import-batches/" + request(base, path + "/import-batches", cookie=cookie, data={"files": desc})[1]["id"]
        request(base, batch + "/0", cookie=cookie, data={"file": base64.b64encode(files[0][1]).decode()})
        draft = request(base, batch + "/0", cookie=cookie)[1]["items"][0]["id"]
    with running(previous, db) as base:
        assert draft in {d["id"] for d in request(base, path, cookie=cookie)[1]["imports"]}
        source = path + "/pastes/" + draft
        fields = request(base, source, cookie=cookie)[1]["fields"]
        booking = request(base, source + "/confirm", cookie=cookie, data={**fields, "travelers": ["alex"]})[1]["id"]
    snapshot, restored = directory / "snapshot.db", directory / "restored.db"
    copy_database(db, snapshot)
    copy_database(snapshot, restored, restore=True)
    with running(ROOT, restored) as base:
        assert request(base, batch + "/0", cookie=cookie)[1]["items"][0]["booking"] == booking
        assert request(base, batch + "/1", cookie=cookie)[1]["state"] == "waiting"
        request(base, batch + "/1", cookie=cookie, data={"file": base64.b64encode(files[1][1]).decode()})
        assert request(base, batch + "/1", cookie=cookie)[1]["items"][0]["state"] == "pending"
    print("Lote recuperado tras confirmar en la revisión anterior y restaurar el recibo y el archivo pendiente.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory))
