"""Ensaya el retorno a la v0.3.0 con credenciales de asistente de cuenta y de un viaje."""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running

sys.path.insert(0, str(ROOT))
from recovery import copy_database


def tool(url, token, name, args=None, status=200):
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream"}
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args or {}}}
    reply = request(url, "/mcp", headers=headers, data=body, status=status)[1]
    if status != 200:
        return None
    assert not reply["result"].get("isError"), reply
    return reply["result"]["structuredContent"]


def titles(url, cookie):
    return sorted(t["title"] for t in request(url, "/api/session", cookie=cookie, data={})[1]["trips"])


def check(previous, directory):
    db = directory / "trip.sqlite3"
    with running(ROOT, db) as url:
        alex = session(url)
        lisbon = request(url, "/api/trips", cookie=alex, data={
            "title": "Lisboa", "name": "Alex", "date": "2027-05-01", "timezone": "Europe/Lisbon"})[1]["id"]
        scopes = ["read", "contribute", "manage", "delete"]
        account = request(url, "/api/credentials", cookie=alex, data={"label": "Todos", "scopes": scopes})[1]["token"]
        porto = tool(url, account, "create_trip", {
            "requestId": "oporto", "title": "Oporto", "date": "2027-07-01", "timezone": "Europe/Lisbon"})["id"]
        me = request(url, "/api/trips/" + porto, cookie=alex)[1]["me"]
        tool(url, account, "add_booking", {"trip": porto, "requestId": "hotel", "kind": "stay", "date": "2027-07-02",
                                           "location": "Hotel do Porto", "checkIn": "15:00", "travelers": [me]})

    # v0.3.0 keeps the trips and the booking but grants nothing to the new credentials.
    with running(previous, db) as url:
        assert titles(url, alex) == ["Lisboa", "Oporto"]
        stay, = request(url, "/api/trips/" + porto, cookie=alex)[1]["bookings"]
        assert stay["location"] == "Hotel do Porto"
        tool(url, account, "get_itinerary", status=401)
        legacy = request(url, "/api/trips/" + lisbon + "/credentials", cookie=alex,
                         data={"label": "Antigua", "scopes": ["read"]})[1]["token"]
        assert tool(url, legacy, "get_itinerary")["title"] == "Lisboa"

    # Back on v0.4.0 the account credential still works and the v0.3.0 key moves over once.
    with running(ROOT, db) as url:
        assert sorted(t["title"] for t in tool(url, account, "list_trips")["trips"]) == ["Lisboa", "Oporto"]
        assert [t["id"] for t in tool(url, legacy, "list_trips")["trips"]] == [lisbon]
        listed = request(url, "/api/credentials", cookie=alex)[1]["credentials"]
        assert sorted((c["label"], c["trip"]) for c in listed) == [("Antigua", lisbon), ("Todos", None)]
        summary = tool(url, account, "delete_trip", {"trip": porto})
        assert summary["bookings"] == 1
        tool(url, account, "delete_trip", {"trip": porto, "confirmation": summary["confirmation"]})
        assert titles(url, alex) == ["Lisboa"]

    # A restored copy keeps the trips and asks for new credentials.
    backup = directory / "backup.sqlite3"
    restored = directory / "restored.sqlite3"
    copy_database(db, backup)
    copy_database(backup, restored, restore=True)
    with running(ROOT, restored) as url:
        assert titles(url, alex) == ["Lisboa"]
        for token in (account, legacy):
            tool(url, token, "list_trips", status=401)
        assert request(url, "/api/credentials", cookie=alex)[1]["credentials"] == []
    print("Retorno a v0.3.0 verificado: viajes creados por MCP intactos, credenciales nuevas sin acceso en la "
          "versión anterior, clave antigua trasladada al volver y restauración sin credenciales.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True, type=Path)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().previous.resolve(), Path(tmp))
