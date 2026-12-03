"""Historial privado de los vuelos asignados al viajero en sus viajes reales."""

from datetime import datetime, timezone
from functools import lru_cache
import math
import re
import unicodedata
from zoneinfo import ZoneInfo

import store

PAGE_SIZE = 25
STATES = ("pending", "flown", "missed")


def departure_check(now):
    @lru_cache(maxsize=128)
    def local_day(zone):
        return now.astimezone(ZoneInfo(zone)).date().isoformat()

    def departed(day, clock, zone):
        today = local_day(zone)
        if day != today:
            return day < today
        instant = store.local_instant(day, clock, zone) if clock else None
        return instant is not None and instant <= now

    return departed


def metres(lat1, lon1, lat2, lon2):
    if None in (lat1, lon1, lat2, lon2):
        return None
    lat1, lon1, lat2, lon2 = map(math.radians, (lat1, lon1, lat2, lon2))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 12_742_000 * math.asin(math.sqrt(min(1, max(0, h))))


def destination_key(label):
    return unicodedata.normalize("NFC", " ".join(label.casefold().split()))


# Only project fields that may appear in the traveller's log. Documents, receipt
# bodies, private booking fields and other passengers stay out of the result set.
PERSONAL = """
    SELECT t.id AS trip, t.title, b.id AS booking, b.revision, t.zone,
           json_extract(b.data,'$.date') AS day, json_extract(b.data,'$.depart') AS departure,
           json_extract(b.data,'$.from') AS origin, json_extract(b.data,'$.to') AS destination,
           itinerary_flight_number(json_extract(b.data,'$.flightNumber'),
               json_extract(b.data,'$.private.locator'),json_extract(b.data,'$.private.groupLocator')) AS number,
           coalesce(f.version,0) AS version,
           CASE WHEN f.state IN ('missed','flown') AND f.revision!=b.revision THEN 1 ELSE 0 END AS review,
           CASE WHEN f.revision=b.revision THEN f.state ELSE 'pending' END AS state
    FROM members m JOIN trips t ON t.id=m.trip JOIN bookings b ON b.trip=m.trip
    LEFT JOIN flight_outcomes f ON f.trip=b.trip AND f.booking=b.id AND f.principal=m.session
    WHERE m.session=:principal AND t.demo=0 AND json_extract(b.data,'$.kind')='flight'
      AND EXISTS (SELECT 1 FROM json_each(b.data,'$.travelers') WHERE value=m.id)
      AND departed(json_extract(b.data,'$.date'),json_extract(b.data,'$.depart'),t.zone)
      AND (:year='' OR json_extract(b.data,'$.date') BETWEEN :year||'-01-01' AND :year||'-12-31')
"""


def history(db, principal, query, *, now=None):
    if set(query) - {"year", "state", "page"} or any(len(v) != 1 for v in query.values()):
        raise store.Problem(400, "Filtro del historial no válido.")
    year, state, page = (query.get(k, [v])[0] for k, v in (("year", ""), ("state", ""), ("page", "1")))
    if (year and (not re.fullmatch(r"[0-9]{4}", year) or year == "0000")
            or state not in ("", *STATES) or not re.fullmatch(r"[1-9][0-9]{0,8}", page)):
        raise store.Problem(400, "Comprueba el año, el estado y la página del historial.")

    db.create_function("departed", 3, departure_check(now or datetime.now(timezone.utc)))
    db.create_function("itinerary_flight_number", 3, store.itinerary_flight_number, deterministic=True)
    db.create_function("destination_key", 1, destination_key)
    db.create_function("flight_metres", 4, metres)
    args = {"principal": principal, "year": year, "state": state}
    summary = dict(db.execute("WITH flights AS (" + PERSONAL + """)
        SELECT count(*) AS total, count(*) FILTER (WHERE state='flown') AS flown,
               count(*) FILTER (WHERE state='missed') AS missed,
               count(DISTINCT p.trip) FILTER (WHERE state='flown') AS trips,
               count(DISTINCT destination_key(destination)) FILTER (WHERE state='flown') AS destinations,
               count(*) FILTER (WHERE state='flown' AND a.lat IS NOT NULL AND z.lat IS NOT NULL) AS mapped,
               round(sum(flight_metres(a.lat,a.lon,z.lat,z.lon)) FILTER (WHERE state='flown') / 1000) AS km
        FROM flights p
        LEFT JOIN booking_places a ON p.state='flown' AND a.trip=p.trip AND a.booking=p.booking AND a.slot='from'
        LEFT JOIN booking_places z ON p.state='flown' AND z.trip=p.trip AND z.booking=p.booking AND z.slot='to'
        """, args).fetchone())
    summary["pending"] = summary["total"] - summary["flown"] - summary["missed"]
    matched = summary[state or "total"]
    pages = max(1, (matched + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(int(page), pages)
    args.update(limit=PAGE_SIZE, offset=(page - 1) * PAGE_SIZE)
    rows = db.execute("WITH flights AS (" + PERSONAL + """)
        SELECT * FROM flights WHERE :state='' OR state=:state
        ORDER BY day DESC, departure DESC, trip, booking LIMIT :limit OFFSET :offset""", args)
    return {"stats": summary, "rows": list(map(dict, rows)), "page": page, "pages": pages, "matched": matched}


def record(db, trip, member, booking_id, data, *, now=None):
    row = db.execute("""SELECT b.data,b.revision,t.zone FROM bookings b JOIN trips t ON t.id=b.trip
                        WHERE b.trip=? AND b.id=? AND t.demo=0""", (trip, booking_id)).fetchone()
    booking = store.read_booking(row["data"]) if row else None
    if not booking or booking["kind"] != "flight" or member["id"] not in booking["travelers"]:
        raise store.Problem(404, "Vuelo no disponible en tu historial.")
    state = data.get("state")
    if state not in STATES or any(type(data.get(k)) is not int or data[k] < 0 for k in ("revision", "version")):
        raise store.Problem(400, "Comprueba el estado de este vuelo.")
    if not departure_check(now or datetime.now(timezone.utc))(booking["date"], booking.get("depart"), row["zone"]):
        raise store.Problem(409, "Este vuelo aún no ha salido según su horario.")
    if data["revision"] != row["revision"]:
        raise store.Problem(409, "La reserva ha cambiado. Revisa el horario vigente.")
    key = (trip, booking_id, member["session"])
    mark = db.execute("SELECT * FROM flight_outcomes WHERE trip=? AND booking=? AND principal=?", key).fetchone()
    version = mark["version"] if mark else 0
    if (mark and mark["revision"] == row["revision"] and mark["state"] == state) or (not mark and state == "pending"):
        return {"state": state, "version": version}
    if data["version"] != version:
        raise store.Problem(409, "El estado personal ha cambiado en otro dispositivo.")
    db.execute("""INSERT INTO flight_outcomes(trip,booking,principal,state,revision,version) VALUES(?,?,?,?,?,?)
               ON CONFLICT(trip,booking,principal) DO UPDATE SET state=excluded.state,
               revision=excluded.revision,version=excluded.version""", (*key, state, row["revision"], version + 1))
    return {"state": state, "version": version + 1}
