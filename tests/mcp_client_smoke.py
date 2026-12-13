"""Recorrido de dos cuentas con el cliente oficial. Se ejecuta aparte de unittest."""

import asyncio
import base64
import logging
import os
import re
import sqlite3
from urllib.parse import parse_qs, urlsplit
import subprocess
import sys
import tempfile
from contextlib import asynccontextmanager, closing
from email.message import EmailMessage
from importlib.metadata import version
from pathlib import Path

from mcp import ClientSession
from mcp.client.auth import OAuthClientProvider
from mcp.shared.auth import OAuthClientInformationFull, OAuthClientMetadata
from mcp.client.streamable_http import streamable_http_client


SDK1 = version("mcp").startswith("1.")
if SDK1:
    import httpx
else:
    import httpx2 as httpx
    from mcp.shared.auth import AuthorizationCodeResult

CALLBACK = "https://client.example/return"


async def call(session, name, arguments):
    # Los dos SDK exponen atributos distintos. Ambos serializan con los alias del protocolo.
    return (await session.call_tool(name, arguments)).model_dump(by_alias=True)


async def delegated_read(base, browser, trip, *, preregistered, db_path, scenario):
    """El SDK realiza descubrimiento, PKCE, canje y la llamada contra el recurso protegido."""
    metadata = OAuthClientMetadata(redirect_uris=[CALLBACK], token_endpoint_auth_method="none", scope="read")
    client = OAuthClientInformationFull(client_id="test-sdk", **metadata.model_dump()) if preregistered else None

    class Storage:
        tokens = None
        registered = client

        async def get_client_info(self):
            return self.registered

        async def set_client_info(self, info):
            assert not preregistered and self.registered is None
            assert info.client_id == "test-sdk" and info.client_secret is None
            assert info.grant_types == ["authorization_code"]
            self.registered = info

        async def get_tokens(self):
            return self.tokens

        async def set_tokens(self, value):
            self.tokens = value

    result = {}
    approve = True

    class Declined(Exception):
        """El navegador devuelve una denegación al adaptador de la prueba."""

    async def redirect(url):
        assert url.startswith(base + "/oauth/authorize?")
        page = (await browser.get(url)).raise_for_status().text
        confirmation = re.search(r'data-confirm="(.*?)"', page)[1]
        target = (await browser.post(url, headers={"Origin": base},
                  json={"trip": trip, "allow": "yes" if approve else "no", "confirm": confirmation})).raise_for_status().json()["url"]
        assert target.startswith(CALLBACK + "?")
        result.clear()
        result.update(parse_qs(urlsplit(target).query))
        assert result["state"] == parse_qs(urlsplit(url).query)["state"]

    async def callback():
        assert result["iss"] == [base]
        if not approve:
            assert result["error"] == ["access_denied"] and "code" not in result
            raise Declined()
        if SDK1:
            return result["code"][0], result["state"][0]
        return AuthorizationCodeResult(code=result["code"][0], state=result["state"][0], iss=result["iss"][0])

    storage = Storage()
    auth = OAuthClientProvider(base + "/mcp", metadata, storage, redirect, callback)
    async with (
        httpx.AsyncClient(auth=auth) as delegated,
        streamable_http_client(base + "/mcp", http_client=delegated) as streams,
        ClientSession(*streams[:2]) as session,
    ):
        await session.initialize()
        tools = {tool.name for tool in (await session.list_tools()).tools}
        assert "get_itinerary" in tools and "add_booking" not in tools
        assert [t["id"] for t in (await call(session, "list_trips", {}))["structuredContent"]["trips"]] == [trip]
    assert storage.registered and storage.tokens.scope == "read" and storage.tokens.refresh_token is None
    grants = (await browser.get("/api/credentials")).raise_for_status().json()["credentials"]
    assert len(grants) == 1 and grants[0]["trip"] == trip
    path = "/api/credentials/" + grants[0]["id"] + "/revoke"
    if scenario == "revocación":
        (await browser.post(path, json={})).raise_for_status()
    else:
        with closing(sqlite3.connect(db_path, isolation_level=None)) as db:
            if scenario == "caducidad":
                db.execute("UPDATE assistant_credentials SET expires=unixepoch()-1 WHERE id=?", (grants[0]["id"],))
            else:
                db.execute("UPDATE members SET session=NULL WHERE trip=? AND id='sam'", (trip,))
        entry, = (await browser.get("/api/credentials")).raise_for_status().json()["credentials"]
        assert entry["status"] == ("expired" if scenario == "caducidad" else "suspended")
    # Al recuperar el acceso, el SDK debe pasar otra vez por el consentimiento.
    # Se rechaza y se verifica que no ha creado una segunda credencial.
    approve = False
    requests = []

    async def observe(response):
        if response.request.url.path == "/mcp":
            requests.append(response.status_code)

    # El SDK registra como error la denegación prevista por el ensayo.
    def unexpected(record):
        return not (record.exc_info and isinstance(record.exc_info[1], Declined))

    logger = logging.getLogger(OAuthClientProvider.__module__)
    async with httpx.AsyncClient(auth=auth, event_hooks={"response": [observe]}) as delegated:
        logger.addFilter(unexpected)
        try:
            await delegated.post(base + "/mcp", headers={"Accept": "application/json, text/event-stream"},
                                 json={"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
        except Declined:
            pass
        else:
            raise AssertionError("El cliente no pidió consentimiento después de perder el acceso")
        finally:
            logger.removeFilter(unexpected)
    assert requests and all(status == 401 for status in requests), requests
    (await browser.post(path, json={})).raise_for_status()
    assert not (await browser.get("/api/credentials")).raise_for_status().json()["credentials"]
    mode = "prerregistro" if preregistered else "registro asistido"
    print(f"OAuth MCP {version('mcp')} · {mode}, lectura, {scenario}, HTTP 401 y nueva autorización denegada.")


@asynccontextmanager
async def assistant(base, token):
    async with (
        httpx.AsyncClient(headers={"Authorization": "Bearer " + token}) as client,
        streamable_http_client(base + "/mcp", http_client=client) as streams,
        ClientSession(*streams[:2]) as session,
    ):
        await session.initialize()
        yield session


async def check_email_import(author, reviewer, alex, sam, path):
    message = EmailMessage()
    message["From"] = "billetes@example.invalid"
    message["Subject"] = "Bono de excursión personal"
    message.set_content("Presente este bono en el muelle.")
    ticket = (Path(__file__).resolve().parents[1] / "fixtures/billete-ferry.pdf").read_bytes()
    message.add_attachment(ticket, maintype="application", subtype="pdf", filename="bono-personal.pdf")
    encoded = base64.b64encode(message.as_bytes()).decode("ascii")
    args = {"requestId": "correo-del-ferry", "eml": encoded}
    assert (await call(reviewer, "import_email", args))["isError"]
    assert (await call(author, "import_email", {**args, "eml": "invalido!"}))["isError"]
    imported = (await call(author, "import_email", args))["structuredContent"]
    assert imported == {"id": imported["id"], "status": "received"}
    assert (await call(author, "import_email", args))["structuredContent"] == imported
    message["Received"] = "by reparto.example.invalid"
    redelivery = base64.b64encode(message.as_bytes()).decode("ascii")
    assert (await call(author, "import_email", {**args, "eml": redelivery}))["isError"]
    receipt = (await alex.post(path + "/mail/import", json={"file": redelivery})).raise_for_status().json()
    assert receipt["id"] == imported["id"] and not receipt["verified"]
    assert len((await alex.get(path + "/mail")).raise_for_status().json()["receipts"]) == 1
    resource = path + "/mail/" + receipt["id"] + "/files/0"
    assert (await alex.get(resource)).raise_for_status().content == ticket
    assert (await sam.get(resource)).status_code == 404

    notice = EmailMessage()
    notice["From"] = message["From"]
    notice["Subject"] = "Reprogramación confirmada"
    notice.set_content("Localizador: FICT-A7\nFecha: 2027-02-06\nVuelo anterior: TPF204\n"
                       "Salida anterior: 15:40\nNueva salida: 13:00\nNuevo vuelo: TPF202\nCierre de equipaje: 12:15")
    (await alex.post(path + "/mail-rule/flight-a", json={"sender": str(notice["From"])})).raise_for_status()
    received = (await call(author, "import_email", {
        "requestId": "correo-de-cambio", "eml": base64.b64encode(notice.as_bytes()).decode("ascii")
    }))["structuredContent"]
    pending = (await alex.get(path + "/mail/" + received["id"])).raise_for_status().json()
    assert (pending["state"], pending["verified"]) == ("proposal", 0), (pending["state"], pending["verified"])
    bookings = (await alex.get(path)).raise_for_status().json()["bookings"]
    assert next(b for b in bookings if b["id"] == "flight-a")["depart"] == "15:40"


async def check_account(base, alex, sam, trip):
    """Credencial de todos los viajes: listar, crear, editar y borrar en dos pasos."""
    scopes = ["read", "contribute", "manage", "delete"]
    token = (await alex.post("/api/credentials", json={"label": "SDK cuenta", "scopes": scopes})).raise_for_status().json()["token"]
    theirs = (await sam.post("/api/trips", json={
        "title": "Viaje de Sam", "name": "Sam", "date": "2027-03-01", "timezone": "UTC"})).raise_for_status().json()["id"]
    async with assistant(base, token) as agent:
        tools = {t.name: t.model_dump(by_alias=True) for t in (await agent.list_tools()).tools}
        assert {"list_trips", "create_trip", "update_trip", "delete_trip", "add_booking"} <= set(tools)
        assert "approve_change" not in tools
        assert tools["list_trips"]["annotations"]["readOnlyHint"] and tools["delete_trip"]["annotations"]["destructiveHint"]
        assert "trip" in tools["get_itinerary"]["inputSchema"]["required"]
        assert [t["id"] for t in (await call(agent, "list_trips", {}))["structuredContent"]["trips"]] == [trip]
        # Without a trip of its own to copy the name from, create_trip asks for it.
        trip_data = {"requestId": "sdk-viaje", "title": "Oporto", "date": "2027-07-01", "timezone": "Europe/Lisbon"}
        assert (await call(agent, "create_trip", trip_data))["isError"]
        created = (await call(agent, "create_trip", {**trip_data, "name": "Alex"}))["structuredContent"]
        assert created == (await call(agent, "create_trip", {**trip_data, "name": "Alex"}))["structuredContent"]
        edited = (await call(agent, "update_trip", {"trip": created["id"], "title": "Oporto y Braga"}))["structuredContent"]
        assert (edited["id"], edited["title"]) == (created["id"], "Oporto y Braga")
        listed = (await call(agent, "list_trips", {}))["structuredContent"]["trips"]
        assert {t["id"] for t in listed} == {trip, created["id"]}
        # Not enough permission, and a trip that is not one of yours.
        assert (await call(agent, "approve_change", {"trip": trip, "change": "x"}))["isError"]
        assert (await call(agent, "get_itinerary", {}))["isError"]
        foreign = await call(agent, "get_itinerary", {"trip": theirs})
        assert foreign["isError"] and "Viaje no disponible" in foreign["content"][0]["text"]
        summary = (await call(agent, "delete_trip", {"trip": created["id"]}))["structuredContent"]
        assert (summary["status"], summary["title"]) == ("confirmation_required", "Oporto y Braga")
        assert (await call(agent, "delete_trip", {"trip": created["id"], "confirmation": "0.x"}))["isError"]
        deleted = (await call(agent, "delete_trip", {"trip": created["id"], "confirmation": summary["confirmation"]}))
        assert deleted["structuredContent"] == {"id": created["id"], "status": "deleted"}
        assert [t["id"] for t in (await call(agent, "list_trips", {}))["structuredContent"]["trips"]] == [trip]
    assert (await sam.get("/api/trips/" + theirs)).status_code == 200


async def check(base, db_path):
    async with (
        httpx.AsyncClient(base_url=base) as alex,
        httpx.AsyncClient(base_url=base) as sam,
    ):
        for person in (alex, sam):
            (await person.post("/api/session", json={})).raise_for_status()
        trip = (await alex.post("/api/demo", json={})).raise_for_status().json()["id"]
        path = "/api/trips/" + trip
        invitation = (
            (await alex.post(path + "/invite", json={"member": "sam"}))
            .raise_for_status()
            .json()
        )
        (await sam.post("/api/join", json=invitation)).raise_for_status()

        async def key_for(client, scopes):
            return (
                (
                    await client.post(
                        path + "/credentials",
                        json={"label": "SDK smoke", "scopes": scopes},
                    )
                )
                .raise_for_status()
                .json()["token"]
            )

        await delegated_read(base, alex, trip, preregistered=True, db_path=db_path, scenario="revocación")
        await delegated_read(base, alex, trip, preregistered=False, db_path=db_path, scenario="caducidad")
        await delegated_read(base, alex, trip, preregistered=False, db_path=db_path, scenario="revocación")
        one = await key_for(alex, ["read", "contribute"])
        two = await key_for(sam, ["read", "review"])
        async with assistant(base, one) as author, assistant(base, two) as reviewer:
            tools = await author.list_tools()
            assert {"add_booking", "import_email"} <= {t.name for t in tools.tools}
            data = {
                "requestId": "smoke-flight",
                "kind": "flight",
                "date": "2027-02-06",
                "from": "Manila",
                "to": "Coron",
                "depart": "12:00",
                "flightNumber": "SIM301",
                "departureTerminal": "Norte", "arrivalTerminal": "Sur", "baggageAllowance": "BULTO-PRIVADO",
                "travelers": ["alex", "sam"],
            }
            booking = (await call(author, "add_booking", data))["structuredContent"][
                "id"
            ]
            change = (
                await call(author,
                    "propose_time",
                    {
                        "requestId": "smoke-new-time",
                        "booking": booking,
                        "time": "13:00",
                        "reason": "Horario revisado",
                    },
                )
            )["structuredContent"]["id"]
            found = (await call(reviewer, "get_changes", {}))["structuredContent"][
                "changes"
            ]
            assert [item["id"] for item in found] == [change]
            assert not (
                await call(reviewer, "approve_change", {"change": change})
            )["isError"]
            view = (await call(author, "get_itinerary", {}))["structuredContent"]
            flight = next(b for b in view["bookings"] if b["id"] == booking)
            assert flight["depart"] == "13:00" and flight["revision"] == 1
            assert "private" not in flight
            assert (flight["departureTerminal"], flight["arrivalTerminal"]) == ("Norte", "Sur")
            assert "BULTO-PRIVADO" not in str(view)
            rail = {"requestId": "smoke-rail", "kind": "train", "date": "2027-02-08", "from": "Norte",
                    "to": "Puerto", "depart": "16:15", "trainNumber": "R82", "platform": "3",
                    "seat": "COCHE-PRIVADO", "travelers": ["alex"]}
            added = (await call(author, "add_booking", rail))["structuredContent"]
            assert (await call(author, "add_booking", rail))["structuredContent"] == added
            bookings = (await call(reviewer, "get_itinerary", {}))["structuredContent"]["bookings"]
            train = next(b for b in bookings if b["id"] == added["id"])
            assert (train["kind"], train["trainNumber"], train["platform"]) == ("train", "R82", "3")
            assert "private" not in train and "COCHE-PRIVADO" not in str(train)
            dinner = {"requestId": "smoke-table", "kind": "restaurant", "date": "2027-02-08", "location": "Casa Lila",
                      "depart": "19:30", "arrive": "21:00", "partySize": 4, "address": "PUERTA-PRIVADA", "travelers": ["alex", "sam"]}
            table = (await call(author, "add_booking", dinner))["structuredContent"]["id"]
            change = (await call(author, "propose_time", {"requestId": "smoke-table-end", "booking": table,
                      "time": "19:30", "arrive": "21:30", "reason": "Nueva hora de cierre"}))["structuredContent"]["id"]
            assert not (await call(reviewer, "approve_change", {"change": change}))["isError"]
            meetings = (await call(reviewer, "get_itinerary", {}))["structuredContent"]["bookings"]
            visit = next(b for b in meetings if b["id"] == table)
            assert (visit["kind"], visit["location"], visit["arrive"]) == ("restaurant", "Casa Lila", "21:30")
            assert "private" not in visit and "PUERTA-PRIVADA" not in str(visit)
            rental = {"requestId": "smoke-car", "kind": "car", "date": "2027-02-08", "depart": "09:30",
                      "arrive": "16:30", "arriveDate": "2027-02-10", "from": "Centro", "to": "Puerto",
                      "returnInstructions": "CAJA-PRIVADA", "travelers": ["alex", "sam"]}
            car = (await call(author, "add_booking", rental))["structuredContent"]["id"]
            change = (await call(author, "propose_time", {"requestId": "smoke-car-return", "booking": car, "time": "09:30",
                      "arrive": "17:00", "reason": "Ampliación aprobada por el proveedor"}))["structuredContent"]["id"]
            assert not (await call(reviewer, "approve_change", {"change": change}))["isError"]
            view = (await call(reviewer, "get_itinerary", {}))["structuredContent"]["bookings"]
            returned = next(b for b in view if b["id"] == car)
            assert (returned["kind"], returned["to"], returned["arrive"]) == ("car", "Puerto", "17:00")
            assert "CAJA-PRIVADA" not in str(returned)
            cruise = {"kind": "cruise", "date": "2027-02-08", "from": "Cebú", "to": "Coron", "depart": "17:30",
                      "arrive": "08:00", "arriveDate": "2027-02-09", "ship": "Aurora", "travelers": ["sam"]}
            request = {**cruise, "requestId": "smoke-cruise", "cabin": "CAM-PRIV-83", "additionalLegs": [
                {**cruise, "date": "2027-02-09", "arriveDate": "2027-02-10", "from": "Coron", "to": "Manila"}]}
            saved = (await call(author, "add_booking", request))["structuredContent"]
            assert saved == (await call(author, "add_booking", request))["structuredContent"]
            ports = (await call(reviewer, "get_itinerary", {}))["structuredContent"]["bookings"]
            assert len(ports) == len(view) + 2
            first = next(b for b in ports if b["id"] == saved["id"])
            assert first["ship"] == "Aurora" and first["portCall"]["next"] == saved["legIds"][1]
            assert "CAM-PRIV-83" not in str(ports)
            connecting = {**data, "requestId": "smoke-legs", "additionalLegs": [
                {"kind": "train", "date": "2027-02-07", "depart": "09:30", "from": "Norte", "to": "Sur",
                 "travelers": ["sam"], "seat": "PRIVADO-230"}]}
            invalid = {**connecting, "additionalLegs": [*connecting["additionalLegs"], {**rail, "date": "incorrecta"}]}
            invalid["additionalLegs"][-1].pop("requestId")
            assert (await call(author, "add_booking", invalid))["isError"]
            result = (await call(author, "add_booking", connecting))["structuredContent"]
            assert (await call(author, "add_booking", connecting))["structuredContent"] == result
            legs = (await call(reviewer, "get_itinerary", {}))["structuredContent"]["bookings"]
            assert len(legs) == len(ports) + 2
            group = [b for b in legs if b.get("multiLeg", {}).get("id") == result["id"]]
            assert [b["id"] for b in group] == result["legIds"] and len(group) == 2
            assert [b["travelers"] for b in group] == [["alex", "sam"], ["sam"]]
            assert "PRIVADO-230" not in str(group)
            await check_email_import(author, reviewer, alex, sam, path)
        await check_account(base, alex, sam, trip)
        async with httpx.AsyncClient(base_url=base) as viewer:
            (await viewer.post("/api/session", json={})).raise_for_status()
            sample = (await alex.post("/api/demo", json={})).raise_for_status().json()["id"]
            invitation = (await alex.post(f"/api/trips/{sample}/invite", json={"member": "sam"})).raise_for_status().json()
            (await viewer.post("/api/join", json=invitation)).raise_for_status()
            await delegated_read(base, viewer, sample, preregistered=False, db_path=db_path, scenario="pérdida de viaje")
    print(
        "MCP OK: dos sesiones del SDK oficial, aportación, propuesta, aprobación y lectura; "
        "una credencial de todos los viajes lista, crea, edita y borra en dos pasos."
    )


def main():
    with tempfile.TemporaryDirectory() as tmp:
        app = subprocess.Popen(
            [
                sys.executable,
                "-u",
                "server.py",
                "--port",
                "0",
                "--db",
                os.path.join(tmp, "trip.db"),
            ],
            cwd=Path(__file__).resolve().parents[1],
            env={**os.environ, "TRIPPANEL_MCP_CLIENTS": '{"test-sdk":"https://client.example/return"}'},
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            line = app.stdout.readline()
            if not line.startswith("TripPanel en "):
                raise RuntimeError("No arrancó el servidor de prueba.")
            asyncio.run(check(line.split()[-1], Path(tmp) / "trip.db"))
        finally:
            app.terminate()
            app.wait(timeout=5)


if __name__ == "__main__":
    main()
