"""Paradas de las reservas e ideas que todavía no pertenecen al itinerario confirmado."""

import json
import math
import re
from collections import Counter
from datetime import date
from itertools import pairwise

import i18n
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


def member_places(db, trip, member, booking_ids=None):
    if booking_ids is not None and not booking_ids:
        return {}
    params = (trip, *(booking_ids or ()))
    bookings = "SELECT data FROM bookings WHERE trip=?"
    points = "SELECT * FROM booking_places WHERE trip=?"
    if booking_ids is not None:
        selected = "(" + ",".join("?" for _ in booking_ids) + ")"
        bookings += " AND id IN " + selected
        points += " AND booking IN " + selected
    demo = db.execute("SELECT demo FROM trips WHERE id=?", (trip,)).fetchone()[0]
    places = {}
    for row in db.execute(bookings, params):
        booking = json.loads(row["data"])
        if visible_place(booking, member):
            defaults = store.REPLAY["places"].get(booking["id"], {}) if demo else {}
            places[booking["id"]] = {
                slot: {"lat": lat, "lon": lon, "version": 0}
                for slot, (lat, lon) in defaults.items()
            }
    for row in db.execute(points, params):
        if row["booking"] in places:
            places[row["booking"]][row["slot"]] = {
                k: row[k] for k in ("lat", "lon", "version")
            }
    return places


def route_points(db, trip, member, data):
    """Resolve just the selected stops, using the same visibility as the member's map."""
    check_writer(member)
    day = idea_day(data)
    stops = data.get("stops")
    if not isinstance(stops, list) or not 2 <= len(stops) <= 10:
        raise store.Problem(400, "Elige el inicio, el destino y hasta ocho visitas intermedias.")
    keys = []
    for stop in stops:
        key = stop.get("key") if isinstance(stop, dict) else None
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{1,64}", key):
            raise store.Problem(400, "Selecciona una parada del viaje.")
        keys.append(tuple(key.split("/")))
    unique = keys[:-1] if keys[-1] == keys[0] else keys
    if len(set(unique)) != len(unique) or len(set(keys)) < 2 or any(k[0] != "idea" for k in keys[1:-1]):
        raise store.Problem(400, "Las visitas intermedias deben ser ideas distintas del inicio y del destino.")
    places = member_places(db, trip, member, {key for key, _ in keys if key != "idea"})
    points = []
    for (key, slot), stop in zip(keys, stops):
        if key == "idea":
            row = db.execute("""SELECT day,lat,lon FROM ideas WHERE trip=? AND id=? AND deleted=0
                                AND (shared=1 OR owner=?)""", (trip, slot, member["id"])).fetchone()
            if row is None:
                raise store.Problem(404, "Parada no disponible.")
            point, current_day = row, row["day"]
        else:
            if key not in places:
                raise store.Problem(404, "Parada no disponible.")
            row = store.booking_row(db, trip, key)
            if type(stop.get("revision")) is not int or row["revision"] != stop["revision"]:
                raise store.Problem(409, "El horario de una reserva ha cambiado. Vuelve a abrir el viaje.")
            booking = store.read_booking(row["data"])
            coordinate_slot = "location" if slot in ("checkout", "end") else slot
            if slot == "bagDrop":
                coordinate_slot = "from"
            point = places[key].get(coordinate_slot)
            current_day = booking["date"]
            if slot == "to":
                current_day = booking.get("arriveDate") or current_day
            elif slot == "bagDrop":
                current_day = booking.get("bagDropDate")
            elif slot == "checkout":
                current_day = booking.get("checkOutDate")
            elif slot == "end":
                current_day = booking.get("arriveDate") if booking["kind"] in store.VISITS else None
        lat, lon = coordinates(stop)
        if current_day != day or point is None or lat is None or (lat, lon) != (point["lat"], point["lon"]):
            raise store.Problem(409, "Una parada ha cambiado. Actualiza el viaje antes de calcular la ruta.")
        points.append({"lat": lat, "lon": lon})
    return points


def member_view(db, trip, member):
    ideas = [
        dict(r)
        for r in db.execute(
            """SELECT i.id,i.owner,i.name,i.day,i.note,i.lat,i.lon,i.shared,i.version,
                      COUNT(CASE WHEN v.choice='yes' THEN 1 END) AS votesYes,
                      COUNT(CASE WHEN v.choice='no' THEN 1 END) AS votesNo,
                      MAX(CASE WHEN v.member=? THEN v.choice END) AS myVote
               FROM ideas i LEFT JOIN idea_votes v ON v.trip=i.trip AND v.idea=i.id
               WHERE i.trip=? AND i.deleted=0 AND (i.shared=1 OR i.owner=?)
               GROUP BY i.trip,i.id ORDER BY i.day,i.rowid""",
            (member["id"], trip, member["id"]),
        )
    ]
    return {"places": member_places(db, trip, member), "ideas": ideas}


def save_place(db, trip, member, booking_id, data):
    check_writer(member)
    booking = store.read_booking(store.booking_row(db, trip, booking_id)["data"])
    if not visible_place(booking, member):
        raise store.Problem(404, "Parada no disponible.")
    slot = store.field(data, "slot", required=True)
    if slot not in (("location",) if "location" in booking else ("from", "to")):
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


def idea_day(data):
    try:
        return date.fromisoformat(store.field(data, "day", required=True)).isoformat()
    except ValueError:
        raise store.Problem(400, "Comprueba el día de la idea.")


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
        day = idea_day(data)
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


def vote(db, trip, member, idea, data):
    check_writer(member)
    row = db.execute("""SELECT version FROM ideas WHERE trip=? AND id=? AND shared=1 AND deleted=0""",
                     (trip, idea)).fetchone()
    if not row:
        raise store.Problem(404, "Idea compartida no disponible.")
    if version(data) != row["version"]:
        raise store.Problem(409, "La idea ha cambiado. Lee el plan antes de volver a votar.")
    if not {"choice", "previous"} <= data.keys() or any(data[k] not in (None, "yes", "no") for k in ("choice", "previous")):
        raise store.Problem(400, "Selecciona Me apunto, Paso o Sin votar.")
    key = (trip, idea, member["id"])
    current = db.execute("SELECT choice FROM idea_votes WHERE trip=? AND idea=? AND member=?", key).fetchone()
    current = current["choice"] if current else None
    choice = data["choice"]
    if choice != current:
        if data["previous"] != current:
            raise store.Problem(409, "Tu voto ha cambiado en otra sesión. Revisa la selección actual.")
        if choice is None:
            db.execute("DELETE FROM idea_votes WHERE trip=? AND idea=? AND member=?", key)
        else:
            db.execute("""INSERT INTO idea_votes(trip,idea,member,choice) VALUES(?,?,?,?)
                          ON CONFLICT(trip,idea,member) DO UPDATE SET choice=excluded.choice""", (*key, choice))
    return {"choice": choice}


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


def connection_impact(gross, low, high, bag_drop):
    """Separate an actual overlap from a risk based on the transfer estimate."""
    if gross < 0:
        if bag_drop:
            return i18n.mark("Llegas {minutes} min después del cierre de equipaje. Revisa tus alternativas.").format(minutes=-gross)
        return i18n.mark("Llegas {minutes} min después de la salida. Revisa tus alternativas.").format(minutes=-gross)
    if gross == 0:
        return i18n.mark("Sin margen para el traslado. Revisa tus alternativas.")
    if low is not None and gross < low:
        return i18n.mark("Ni el traslado más rápido de la estimación llega a tiempo. Revisa tus alternativas.")
    if high is not None and gross <= high:
        return i18n.mark("El traslado podría dejarte sin margen. Comprueba la ruta.")
    return ""


def connections(db, view, member):
    segments = sorted(
        (b for b in view["bookings"] if b["kind"] in ("ferry", "flight", "train", "cruise")
         and member["id"] in b["travelers"] and b.get("depart")),
        key=lambda b: (b["date"], b["depart"], b["id"]),
    )
    estimates = {
        (row["arriving"], row["departing"]): dict(row) for row in db.execute(
            "SELECT arriving,departing,minimum,maximum,source,version FROM connection_estimates WHERE trip=?",
            (view["id"],),
        )
    }
    zone = view["timezone"]
    result = []
    departures = Counter((b["date"], b["depart"]) for b in segments)
    for a, b in pairwise(segments):
        if a.get("portCall", {}).get("next") == b["id"]:
            continue
        if not a.get("arrive") or any(departures[(leg["date"], leg["depart"])] > 1 for leg in (a, b)):
            continue
        day = a.get("arriveDate") or a["date"]
        if day > b["date"]:
            continue
        deadline = b.get("bagDropCloses") or b["depart"]
        cutoff_day = store.milestone_day(b, "bagDropCloses")
        start = store.local_instant(day, a["arrive"], zone)
        end = store.local_instant(cutoff_day, deadline, zone)
        if start is None or end is None:
            continue
        gross = int((end - start).total_seconds() // 60)
        if gross > 1440:
            continue
        estimate = estimates.get((a["id"], b["id"]), {})
        low, high = estimate.get("minimum"), estimate.get("maximum")
        margin = ""
        if low is not None:
            margin = (i18n.mark("Margen estimado de {low} a {high} min").format(low=gross - high, high=gross - low)
                      if high != low else i18n.mark("Margen estimado de {minutes} min").format(minutes=gross - low))
        result.append({
            "arriving": a["id"], "departing": b["id"], "day": cutoff_day,
            "gross": gross, "minimum": low, "maximum": high, "margin": margin,
            "impact": connection_impact(gross, low, high, b.get("bagDropCloses")),
            "source": estimate.get("source"), "version": estimate.get("version", 0),
        })
    return result


def save_estimate(db, trip, member, data):
    check_writer(member)
    arriving = store.field(data, "arriving", required=True)
    departing = store.field(data, "departing", required=True)
    expected = version(data)
    options = connections(db, store.trip_view(db, trip, member), member)
    current = next((c for c in options if (c["arriving"], c["departing"]) == (arriving, departing)), None)
    if current is None:
        raise store.Problem(404, "Conexión no disponible.")
    low, high, source = (data.get(k) for k in ("minimum", "maximum", "source"))
    if data.get("clear") is True:
        low, high, source = None, None, None
    elif not (type(low) is int and type(high) is int and 0 <= low <= high <= 1440
              and source in ("provider", "map", "personal", "osrm")):
        raise store.Problem(400, "Indica la fuente y un intervalo de 0 a 1440 minutos.")
    if (low, high, source) == (current["minimum"], current["maximum"], current["source"]):
        return {"version": current["version"]}
    if current["version"] != expected:
        raise store.Problem(409, "La estimación ha cambiado. Abre de nuevo el viaje.")
    db.execute(
        """INSERT INTO connection_estimates VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(trip,arriving,departing) DO UPDATE SET minimum=excluded.minimum,
           maximum=excluded.maximum,source=excluded.source,version=excluded.version""",
        (trip, arriving, departing, low, high, source, expected + 1),
    )
    return {"version": expected + 1}


def lodging_gaps(bookings):
    first = min(b["date"] for b in bookings)
    last = max(
        b.get("checkOutDate") or b.get("arriveDate") or b["date"] for b in bookings
    )
    covered = []
    assigned = {b["id"] for b in bookings if b["kind"] == "cruise"}
    for b in bookings:
        if b["kind"] in store.TIMED_INTERVALS:
            continue
        end = b.get("checkOutDate") if b["kind"] == "stay" else b.get("arriveDate")
        call = b.get("portCall")
        if call and call["next"] in assigned and not call["overlap"]:
            end = call["date"]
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
    stops = []
    rentals = []
    for b in bookings:
        if b["kind"] == "car":
            pickup = (b["date"], b["depart"])
            dropoff = (b.get("arriveDate") or b["date"], b["arrive"])
            rentals.append((pickup, dropoff))
            for (day, clock), office in ((pickup, b["from"]), (dropoff, b["to"])):
                stops.append({"kind": "car", "date": day, "depart": clock, "location": office, "id": b["id"]})
        elif b["kind"] != "transfer":
            stops.append(b)
    anchors = sorted(
        stops,
        key=lambda b: (b["date"], b.get("depart") or b.get("checkIn") or "", b["id"]),
    )
    transfers = [b for b in bookings if b["kind"] == "transfer"]
    for a, b in pairwise(anchors):
        end = store.milestone_day(b, "bagDropCloses")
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
        if earliest > latest or any(pickup <= earliest and latest <= dropoff for pickup, dropoff in rentals):
            continue
        if transfer_connects(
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
