"""Paradas de las reservas e ideas que todavía no pertenecen al itinerario confirmado."""

import json
import math
import re
from datetime import date
from itertools import pairwise

import store


def check_writer(member):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")


def coordinates(data):
    if "lat" not in data or "lon" not in data:
        raise store.Problem(400, "Indica latitud y longitud.")
    lat, lon = data["lat"], data["lon"]
    if lat is None and lon is None:
        return None, None
    for value, bound in ((lat, 90), (lon, 180)):
        if (
            type(value) not in (float, int)
            or not -bound <= value <= bound
            or not math.isfinite(value)
        ):
            raise store.Problem(400, "Comprueba la latitud y la longitud.")
    return round(lat, 6), round(lon, 6)


def version(data):
    value = data.get("version")
    if type(value) is not int or value < 0:
        raise store.Problem(400, "Falta la versión que estás editando.")
    return value


def visible_place(booking, member):
    if "private" in booking:
        return store.can_read(booking, member["id"])
    return member["id"] in booking.get("travelers", []) or member["id"] == booking.get(
        "contributor"
    )


def member_view(db, trip, member):
    demo = db.execute("SELECT demo FROM trips WHERE id=?", (trip,)).fetchone()[0]
    places = {}
    for row in db.execute("SELECT data FROM bookings WHERE trip=?", (trip,)):
        booking = json.loads(row["data"])
        if visible_place(booking, member):
            defaults = store.REPLAY["places"].get(booking["id"], {}) if demo else {}
            places[booking["id"]] = {
                slot: {"lat": lat, "lon": lon, "version": 0}
                for slot, (lat, lon) in defaults.items()
            }
    for row in db.execute("SELECT * FROM booking_places WHERE trip=?", (trip,)):
        if row["booking"] in places:
            places[row["booking"]][row["slot"]] = {
                k: row[k] for k in ("lat", "lon", "version")
            }
    ideas = [
        dict(r)
        for r in db.execute(
            """SELECT id,owner,name,day,note,lat,lon,shared,version FROM ideas
           WHERE trip=? AND deleted=0 AND (shared=1 OR owner=?) ORDER BY day,rowid""",
            (trip, member["id"]),
        )
    ]
    return {"places": places, "ideas": ideas}


def save_place(db, trip, member, booking_id, data):
    check_writer(member)
    booking = json.loads(store.booking_row(db, trip, booking_id)["data"])
    if not visible_place(booking, member):
        raise store.Problem(404, "Parada no disponible.")
    slot = store.field(data, "slot", required=True)
    if slot not in (("location",) if booking["kind"] == "stay" else ("from", "to")):
        raise store.Problem(400, "Parada no válida para esta reserva.")
    key = (trip, booking_id, slot)
    expected = version(data)
    lat, lon = coordinates(data)
    current = db.execute(
        "SELECT lat,lon,version FROM booking_places WHERE trip=? AND booking=? AND slot=?",
        key,
    ).fetchone()
    if current and (lat, lon) == (current["lat"], current["lon"]):
        return {"version": current["version"]}
    if expected != (current["version"] if current else 0):
        raise store.Problem(
            409, "Otra persona ha editado la parada. Vuelve a abrir el mapa."
        )
    db.execute(
        """INSERT INTO booking_places VALUES(?,?,?,?,?,?) ON CONFLICT(trip,booking,slot)
                  DO UPDATE SET lat=excluded.lat,lon=excluded.lon,version=excluded.version""",
        (*key, lat, lon, expected + 1),
    )
    return {"version": expected + 1}


def save_idea(db, trip, member, id, data, *, remove=False):
    check_writer(member)
    if not re.fullmatch(r"[a-zA-Z0-9_-]{16,64}", id):
        raise store.Problem(400, "Identificador de idea no válido.")
    expected = version(data)
    row = db.execute("SELECT * FROM ideas WHERE trip=? AND id=?", (trip, id)).fetchone()
    if (row and row["owner"] != member["id"]) or (remove and not row):
        raise store.Problem(404, "Idea no disponible.")
    if row and row["deleted"]:
        if remove:
            return {}
        raise store.Problem(409, "La idea ya se ha eliminado.")
    if not remove:
        name = store.field(data, "name", required=True)
        note = store.field(data, "note", limit=1000)
        try:
            day = date.fromisoformat(
                store.field(data, "day", required=True)
            ).isoformat()
        except ValueError:
            raise store.Problem(400, "Comprueba el día de la idea.")
        lat, lon = coordinates(data)
        if not isinstance(data.get("shared"), bool):
            raise store.Problem(400, "Indica con quién se comparte la idea.")
        values = (name, day, note, lat, lon, int(data["shared"]))
        if row and values == tuple(
            row[k] for k in ("name", "day", "note", "lat", "lon", "shared")
        ):
            return {"id": id, "version": row["version"]}
    if expected != (row["version"] if row else 0):
        raise store.Problem(409, "La idea ha cambiado. Vuelve a abrirla.")
    if remove:
        db.execute(
            "UPDATE ideas SET deleted=1,name='',note='',lat=NULL,lon=NULL,version=version+1 WHERE trip=? AND id=?",
            (trip, id),
        )
        return {}
    db.execute(
        """INSERT INTO ideas(trip,id,owner,name,day,note,lat,lon,shared,version) VALUES(?,?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(trip,id) DO UPDATE SET name=excluded.name,day=excluded.day,note=excluded.note,
                  lat=excluded.lat,lon=excluded.lon,shared=excluded.shared,version=excluded.version""",
        (trip, id, member["id"], *values, expected + 1),
    )
    return {"id": id, "version": expected + 1}


def itinerary_gaps(bookings):
    """Cada persona tiene su propio intervalo de viaje y sus propias conexiones."""
    by_traveler = {}
    for booking in bookings:
        for person in booking["travelers"]:
            by_traveler.setdefault(person, []).append(booking)
    groups = {}
    for person, assigned in by_traveler.items():
        for gap in (*lodging_gaps(assigned), *transfer_gaps(assigned)):
            key = tuple(gap.items())
            groups.setdefault(key, {**gap, "travelers": []})["travelers"].append(person)
    return sorted(groups.values(), key=lambda g: (g["start"], g["kind"], g["end"]))


def lodging_gaps(bookings):
    first = min(b["date"] for b in bookings)
    last = max(
        b.get("checkOutDate") or b.get("arriveDate") or b["date"] for b in bookings
    )
    covered = []
    for b in bookings:
        end = b.get("checkOutDate") if b["kind"] == "stay" else b.get("arriveDate")
        if b["kind"] == "stay" and not end and b["date"] < last:
            # A legacy check-in establishes the first night only.
            end = date.fromordinal(
                date.fromisoformat(b["date"]).toordinal() + 1
            ).isoformat()
        if end and end > b["date"]:
            covered.append((b["date"], end))
    cursor = first
    for start, end in sorted(covered):
        if start > cursor:
            yield {"kind": "lodging", "start": cursor, "end": start}
        cursor = max(cursor, end)
    if cursor < last:
        yield {"kind": "lodging", "start": cursor, "end": last}


def transfer_gaps(bookings):
    # Compare confirmed stops using shared place names. Coordinates may be private.
    anchors = sorted(
        (b for b in bookings if b["kind"] != "transfer"),
        key=lambda b: (b["date"], b.get("depart") or b.get("checkIn") or "", b["id"]),
    )
    transfers = [b for b in bookings if b["kind"] == "transfer"]
    for a, b in pairwise(anchors):
        end = b["date"]
        start = a.get("arriveDate") or a["date"]
        if a["kind"] == "stay" and a.get("checkOutDate"):
            start = min(a["checkOutDate"], end)
        origin = a.get("to") or a.get("location")
        dest = b.get("from") or b.get("location")
        if (
            not origin
            or not dest
            or start > end
            or origin.casefold() == dest.casefold()
        ):
            continue
        # A stay can be a base for excursions; its check-out need not precede them.
        earliest = (
            start,
            a.get("arrive") or (a.get("depart") if a["kind"] != "stay" else "") or "",
        )
        latest = (
            end,
            b.get("bagDropCloses") or b.get("depart") or b.get("checkIn") or "23:59",
        )
        if earliest > latest or transfer_connects(
            transfers, origin, dest, earliest, latest
        ):
            continue
        yield {
            "kind": "transfer",
            "start": start,
            "end": end,
            "from": origin,
            "to": dest,
            "previous": a["id"],
            "next": b["id"],
        }


def transfer_connects(transfers, origin, destination, earliest, latest):
    # A dated transfer without times can cover a route, but cannot prove its duration.
    legs = [t for t in transfers if earliest[0] <= t["date"] <= latest[0]]
    reached = {origin.casefold(): earliest}
    for _ in legs:
        changed = False
        for leg in legs:
            start = reached.get(leg["from"].casefold())
            if start is None:
                continue
            if (
                leg.get("arrive")
                and (leg.get("arriveDate") or leg["date"], leg["arrive"]) < start
            ):
                continue
            departure = (leg["date"], leg.get("depart") or "23:59")
            if departure < start:
                continue
            arrival = max(
                start,
                (leg["date"], leg.get("depart") or ""),
                (leg.get("arriveDate") or leg["date"], leg.get("arrive") or ""),
            )
            place = leg["to"].casefold()
            if arrival <= latest and (place not in reached or arrival < reached[place]):
                reached[place] = arrival
                changed = True
        if destination.casefold() in reached:
            return True
        if not changed:
            break
    return False
