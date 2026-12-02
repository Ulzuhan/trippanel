"""Ensaya el retorno y la restauración de un itinerario duplicado sobre SQLite."""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, directory):
    db = directory / "trip.sqlite3"
    with running(ROOT, db) as url:
        alex = session(url)
        src = "/api/trips/" + request(url, "/api/demo", cookie=alex, data={})[1]["id"]
        template = "/checklist-templates/plantilla-de-viaje"
        task = {"version": 0, "kind": "packing", "name": "Adaptador", "shared": False}
        request(url, src + "/checklist/equipaje-adaptador", cookie=alex, data=task)
        request(url, src + template, cookie=alex, data={"name": "Maleta", "items": ["equipaje-adaptador"]})
        note = {"version": 0, "title": "Muelle", "body": "Privada\nSegunda planta", "day": "2027-02-07", "shared": False}
        request(url, src + "/notes/indicaciones-muelle", cookie=alex, data=note)
        spec = {"title": "Segunda visita", "date": "2028-03-01", "sections": ["itinerary", "notes"]}
        duplicate = src + "/duplicate/segunda-visita-2028"
        dst = "/api/trips/" + request(url, duplicate, cookie=alex, data=spec)[1]["id"]
        request(url, dst + template + "/apply", cookie=alex, data={})
        state = request(url, dst, cookie=alex)[1]
        patch = {"format": "trippanel-idea-v1", "trip": state["id"], "member": state["me"], "id": "idea-para-el-puerto",
                 "version": 0, "base": {}, "edits": {"name": "Puerto", "day": "2028-03-01", "note": "Entrada este"}}
        request(url, dst + "/ideas/apply", cookie=alex, data={"patch": patch, "reviewVersion": 0})
        patch = {**patch, "version": 1, "base": {"note": "Entrada este"}, "edits": {"note": "Entrada oeste"}}
        assert b"Entrada este" in request(url, dst + "/offline?ideas=personal", cookie=alex)[1]
        ferry = next(b for b in state["planned"] if b["kind"] == "ferry")
        booking = request(url, dst + "/planned/" + ferry["id"] + "/confirm", cookie=alex,
                          data={**ferry, "travelers": [state["me"]], "locator": "NUEVO-FERRY"})[1]["id"]
        remaining = request(url, dst, cookie=alex)[1]["planned"]
        assert remaining

    with running(previous, db) as url:
        state = request(url, dst, cookie=alex)[1]
        confirmed, = state["bookings"]
        assert "planned" not in state and confirmed["id"] == booking
        request(url, dst + "/notes", cookie=alex, status=404)
        idea, = state["ideas"]
        assert (idea["id"], idea["note"], idea["version"]) == (patch["id"], "Entrada este", 1)
        request(url, dst + "/ideas/" + idea["id"], cookie=alex,
                data={**idea, "shared": False, "note": "Entrada norte", "day": "2028-03-02"})
        item, = state["checklist"]
        request(url, dst + "/checklist/" + item["id"] + "/status", cookie=alex,
                data={"done": True, "version": item["version"]})

    backup = directory / "backup.sqlite3"
    restored = directory / "restored.sqlite3"
    copy_database(db, backup)
    copy_database(backup, restored, restore=True)
    for database in (db, restored):
        with running(ROOT, database) as url:
            assert dst.endswith(request(url, duplicate, cookie=alex, data=spec)[1]["id"])
            assert request(url, dst + template, cookie=alex)[1]["applied"]
            request(url, dst + template + "/apply", cookie=alex, data={})
            state = request(url, dst, cookie=alex)[1]
            confirmed, = state["bookings"]
            item, = state["checklist"]
            assert confirmed["id"] == booking and confirmed["private"]["locator"] == "NUEVO-FERRY"
            assert state["planned"] == remaining and (item["name"], item["done"]) == ("Adaptador", True)
            summary, = request(url, dst + "/notes", cookie=alex)[1]["items"]
            recovered = request(url, dst + "/notes/" + summary["id"], cookie=alex)[1]
            assert (recovered["body"], recovered["day"], recovered["shared"]) == (note["body"], "2028-03-02", False)
            review = request(url, dst + "/ideas/review", cookie=alex, data={"patch": patch})[1]
            conflict, = review["changes"]
            assert conflict == {"field": "note", "current": "Entrada norte", "edited": "Entrada oeste", "conflict": True}
            request(url, dst + "/ideas/apply", cookie=alex, data={"patch": patch, "reviewVersion": 2, "choices": {"note": "file"}})
            idea, = request(url, dst, cookie=alex)[1]["ideas"]
            assert (idea["version"], idea["day"], idea["note"], idea["shared"]) == (3, "2028-03-02", "Entrada oeste", 0)
    print("Retorno y restauración verificados con tramos, plantilla, nota personal e importación de ideas sin conexión.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().previous.resolve(), Path(tmp))
