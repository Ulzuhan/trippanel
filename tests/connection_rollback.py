"""Ensayo 0.9.1 → candidata → 0.9.1 → candidata con una única base temporal."""

import argparse
import base64
import hashlib
import json
import re
import secrets
from email.message import EmailMessage
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import urlopen

from assistant_rollback import tool
from image_smoke import request, session
from train_rollback import ROOT, running


CALLBACK = "https://lector.example/retorno"


def oauth_reader(base, owner, trip):
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    client = dict(client_id="lector", redirect_uri=CALLBACK, resource=base + "/mcp")
    state = secrets.token_urlsafe(16)
    path = "/oauth/authorize?" + urlencode(dict(client, response_type="code", scope="read",
                                                code_challenge=challenge, code_challenge_method="S256", state=state))
    page = request(base, path, cookie=owner)[1].decode()
    approval = dict(allow="yes", confirm=re.search(r'data-confirm="(.*?)"', page)[1], trip=trip, scopes=["read"])
    result = request(base, path, cookie=owner, data=approval, headers={"Origin": base})[1]["url"]
    assert result.startswith(CALLBACK + "?")
    reply = parse_qs(urlsplit(result).query)
    assert reply["state"] == [state]
    form = urlencode(dict(client, grant_type="authorization_code", code=reply["code"][0], code_verifier=verifier))
    with urlopen(base + "/oauth/token", data=form.encode(), timeout=5) as response:
        grant = json.load(response)
    assert grant["scope"] == "read"
    token = grant["access_token"]
    assert tool(base, token, "get_itinerary")["title"] == "Ensayo"
    return token


def check(previous, db):
    clients = {"TRIPPANEL_MCP_CLIENTS": json.dumps({"lector": CALLBACK})}
    with running(previous, db, clients) as base:
        # Un puerto distinto cambiaría el recurso OAuth y todos los accesos darían 401.
        port = urlsplit(base).port
        owner = session(base)
        trip = request(base, "/api/trips", cookie=owner, data={
            "title": "Ensayo", "date": "2027-01-02", "name": "Ari", "timezone": "UTC",
        })[1]["id"]
        path = "/api/trips/" + trip
        who = request(base, path, cookie=owner)[1]["me"]
        key = request(base, path + "/credentials", cookie=owner, data={"label": "Agenda", "scopes": ["read"]})[1]
        request(base, path + "/bookings", cookie=owner, data={
            "kind": "flight", "date": "2027-01-02", "from": "A", "to": "B", "flightNumber": "BC101",
            "depart": "12:00", "locator": "FICT-33", "travelers": [who],
        })
        old_reader = oauth_reader(base, owner, trip)
    strict = {**clients, "TRIPPANEL_REQUIRE_EXISTING_DB": "1"}
    with running(ROOT, db, strict, port=port) as base:
        assert tool(base, key["token"], "get_itinerary")["title"] == "Ensayo"
        request(base, path + "/credentials/" + key["id"] + "/revoke", cookie=owner, data={})
        assert tool(base, old_reader, "get_itinerary")["title"] == "Ensayo"
        previous_grant, = request(base, "/api/credentials", cookie=owner)[1]["credentials"]
        assert previous_grant["kind"] == "oauth"
        new_reader = oauth_reader(base, owner, trip)
        request(base, "/api/credentials/" + previous_grant["id"] + "/revoke", cookie=owner, data={})
        tool(base, old_reader, "get_itinerary", status=401)
        closed = {}
        for flight, state in (("BC999", "conflict"), ("BC101", "proposal")):
            message = EmailMessage()
            message["From"] = "personal@example.invalid"
            message["Subject"] = "Confirmed schedule change"
            message.set_content(f"FICT-33\nPrevious flight: {flight}\nNew departure: 13:30")
            data = {"file": base64.b64encode(message.as_bytes()).decode()}
            result = request(base, path + "/mail/import", cookie=owner, data=data)[1]
            assert result["state"] == state
            change = result["change_id"]
            reply = request(base, path + "/changes/" + change + "/decline", cookie=owner, data={})[1]
            assert reply["status"] == "closed"
            closed[change] = data
    for root in (previous, ROOT):
        with running(root, db, strict, port=port) as base:
            tool(base, key["token"], "get_itinerary", status=401)
            tool(base, old_reader, "get_itinerary", status=401)
            assert tool(base, new_reader, "get_itinerary")["title"] == "Ensayo"
            for change, data in closed.items():
                replay = request(base, path + "/mail/import", cookie=owner, data=data)[1]
                assert (replay["change_id"], replay["state"]) == (change, "closed")
            view = request(base, path + "?drafts=first", cookie=owner)[1]
            assert view["bookings"][0]["depart"] == "12:00"
            assert {c["id"]: c["status"] for c in view["changes"]} == dict.fromkeys(closed, "closed")
            assert not view["notices"]
            assert "personal@example.invalid" not in str(view["changes"])
    print("Retorno correcto. Se conservan el acceso OAuth vigente, ambas revocaciones, el horario y los dos cierres.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as directory:
        check(parser.parse_args().previous.resolve(), Path(directory) / "trip.sqlite3")
