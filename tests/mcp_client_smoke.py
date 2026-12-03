"""Recorrido de dos cuentas con el cliente oficial. Se ejecuta aparte de unittest."""

import asyncio
import os
import subprocess
import sys
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


@asynccontextmanager
async def assistant(base, token):
    async with (
        httpx.AsyncClient(headers={"Authorization": "Bearer " + token}) as client,
        streamable_http_client(base + "/mcp", http_client=client) as (
            receive,
            send,
            _,
        ),
        ClientSession(receive, send) as session,
    ):
        await session.initialize()
        yield session


async def check(base):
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

        one = await key_for(alex, ["read", "contribute"])
        two = await key_for(sam, ["read", "review"])
        async with assistant(base, one) as author, assistant(base, two) as reviewer:
            tools = await author.list_tools()
            assert "add_booking" in {t.name for t in tools.tools}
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
            booking = (await author.call_tool("add_booking", data)).structuredContent[
                "id"
            ]
            change = (
                await author.call_tool(
                    "propose_time",
                    {
                        "requestId": "smoke-new-time",
                        "booking": booking,
                        "time": "13:00",
                        "reason": "Horario revisado",
                    },
                )
            ).structuredContent["id"]
            found = (await reviewer.call_tool("get_changes", {})).structuredContent[
                "changes"
            ]
            assert [item["id"] for item in found] == [change]
            assert not (
                await reviewer.call_tool("approve_change", {"change": change})
            ).isError
            view = (await author.call_tool("get_itinerary", {})).structuredContent
            flight = next(b for b in view["bookings"] if b["id"] == booking)
            assert flight["depart"] == "13:00" and flight["revision"] == 1
            assert "private" not in flight
            assert (flight["departureTerminal"], flight["arrivalTerminal"]) == ("Norte", "Sur")
            assert "BULTO-PRIVADO" not in str(view)
            rail = {"requestId": "smoke-rail", "kind": "train", "date": "2027-02-08", "from": "Norte",
                    "to": "Puerto", "depart": "16:15", "trainNumber": "R82", "platform": "3",
                    "seat": "COCHE-PRIVADO", "travelers": ["alex"]}
            added = (await author.call_tool("add_booking", rail)).structuredContent
            assert (await author.call_tool("add_booking", rail)).structuredContent == added
            bookings = (await reviewer.call_tool("get_itinerary", {})).structuredContent["bookings"]
            train = next(b for b in bookings if b["id"] == added["id"])
            assert (train["kind"], train["trainNumber"], train["platform"]) == ("train", "R82", "3")
            assert "private" not in train and "COCHE-PRIVADO" not in str(train)
            dinner = {"requestId": "smoke-table", "kind": "restaurant", "date": "2027-02-08", "location": "Casa Lila",
                      "depart": "19:30", "arrive": "21:00", "partySize": 4, "address": "PUERTA-PRIVADA", "travelers": ["alex", "sam"]}
            table = (await author.call_tool("add_booking", dinner)).structuredContent["id"]
            change = (await author.call_tool("propose_time", {"requestId": "smoke-table-end", "booking": table,
                      "time": "19:30", "arrive": "21:30", "reason": "Nueva hora de cierre"})).structuredContent["id"]
            assert not (await reviewer.call_tool("approve_change", {"change": change})).isError
            meetings = (await reviewer.call_tool("get_itinerary", {})).structuredContent["bookings"]
            visit = next(b for b in meetings if b["id"] == table)
            assert (visit["kind"], visit["location"], visit["arrive"]) == ("restaurant", "Casa Lila", "21:30")
            assert "private" not in visit and "PUERTA-PRIVADA" not in str(visit)
            rental = {"requestId": "smoke-car", "kind": "car", "date": "2027-02-08", "depart": "09:30",
                      "arrive": "16:30", "arriveDate": "2027-02-10", "from": "Centro", "to": "Puerto",
                      "returnInstructions": "CAJA-PRIVADA", "travelers": ["alex", "sam"]}
            car = (await author.call_tool("add_booking", rental)).structuredContent["id"]
            change = (await author.call_tool("propose_time", {"requestId": "smoke-car-return", "booking": car, "time": "09:30",
                      "arrive": "17:00", "reason": "Ampliación aprobada por el proveedor"})).structuredContent["id"]
            assert not (await reviewer.call_tool("approve_change", {"change": change})).isError
            view = (await reviewer.call_tool("get_itinerary", {})).structuredContent["bookings"]
            returned = next(b for b in view if b["id"] == car)
            assert (returned["kind"], returned["to"], returned["arrive"]) == ("car", "Puerto", "17:00")
            assert "CAJA-PRIVADA" not in str(returned)
            cruise = {"kind": "cruise", "date": "2027-02-08", "from": "Cebú", "to": "Coron", "depart": "17:30",
                      "arrive": "08:00", "arriveDate": "2027-02-09", "ship": "Aurora", "travelers": ["sam"]}
            request = {**cruise, "requestId": "smoke-cruise", "cabin": "CAM-PRIV-83", "additionalLegs": [
                {**cruise, "date": "2027-02-09", "arriveDate": "2027-02-10", "from": "Coron", "to": "Manila"}]}
            saved = (await author.call_tool("add_booking", request)).structuredContent
            assert saved == (await author.call_tool("add_booking", request)).structuredContent
            ports = (await reviewer.call_tool("get_itinerary", {})).structuredContent["bookings"]
            assert len(ports) == len(view) + 2
            first = next(b for b in ports if b["id"] == saved["id"])
            assert first["ship"] == "Aurora" and first["portCall"]["next"] == saved["legIds"][1]
            assert "CAM-PRIV-83" not in str(ports)
            connecting = {**data, "requestId": "smoke-legs", "additionalLegs": [
                {"kind": "train", "date": "2027-02-07", "depart": "09:30", "from": "Norte", "to": "Sur",
                 "travelers": ["sam"], "seat": "PRIVADO-230"}]}
            invalid = {**connecting, "additionalLegs": [*connecting["additionalLegs"], {**rail, "date": "incorrecta"}]}
            invalid["additionalLegs"][-1].pop("requestId")
            assert (await author.call_tool("add_booking", invalid)).isError
            result = (await author.call_tool("add_booking", connecting)).structuredContent
            assert (await author.call_tool("add_booking", connecting)).structuredContent == result
            legs = (await reviewer.call_tool("get_itinerary", {})).structuredContent["bookings"]
            assert len(legs) == len(ports) + 2
            group = [b for b in legs if b.get("multiLeg", {}).get("id") == result["id"]]
            assert [b["id"] for b in group] == result["legIds"] and len(group) == 2
            assert [b["travelers"] for b in group] == [["alex", "sam"], ["sam"]]
            assert "PRIVADO-230" not in str(group)
    print(
        "MCP OK: dos sesiones del SDK oficial, aportación, propuesta, aprobación y lectura."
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
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            line = app.stdout.readline()
            if not line.startswith("TripPanel en "):
                raise RuntimeError("No arrancó el servidor de prueba.")
            asyncio.run(check(line.split()[-1]))
        finally:
            app.terminate()
            app.wait(timeout=5)


if __name__ == "__main__":
    main()
