"""Duplicación del plan de viaje y plantillas personales de tareas y equipaje."""

from datetime import date, timedelta
import json

import checklist
import notes
import planning
import store


SCHEDULE = ("kind", "from", "to", "location", "date", "depart", "arrive", "arriveDate",
            "checkIn", "checkOutDate", "flightNumber", "departureTimezone", "trainNumber", "ship")
SECTIONS = ("itinerary", "ideas", "checklist", "notes")


def shifted(day, days):
    try:
        return (date.fromisoformat(day) + timedelta(days=days)).isoformat() if day else ""
    except (ValueError, OverflowError):
        raise store.Problem(400, "Las fechas del plan quedan fuera del calendario.")


def planned(db, trip):
    result = [dict(store.read_booking(row["fields"]), id=row["id"]) for row in db.execute(
        "SELECT id,fields FROM planned_bookings WHERE trip=? AND booking IS NULL AND discarded=0 ORDER BY rowid", (trip,))]
    store.add_port_calls(result)
    return result


def copy_schedules(db, source, destination, days):
    # Only copy the fields needed to plan the leg. Documents stay in the source database rows.
    rows = db.execute("""SELECT data FROM bookings WHERE trip=?
                         UNION ALL SELECT fields FROM planned_bookings
                         WHERE trip=? AND booking IS NULL AND discarded=0""", (source, source))
    groups = {}
    for row in rows:
        booking = store.read_booking(row["data"])
        fields = {k: booking[k] for k in SCHEDULE if booking.get(k)}
        if group := booking.get("multiLeg"):
            if group["id"] not in groups:
                groups[group["id"]] = store.key()
            fields["multiLeg"] = {**group, "id": groups[group["id"]]}
        for key in ("date", "arriveDate", "checkOutDate"):
            if key in fields:
                fields[key] = shifted(fields[key], days)
        db.execute("INSERT INTO planned_bookings(trip,id,fields) VALUES(?,?,?)",
                   (destination, store.key(), json.dumps(store.stored_booking(fields))))


def checklist_item(item, start):
    offset = (date.fromisoformat(item["day"]) - start).days if item["day"] else None
    return {"name": item["name"], "kind": item["kind"], "shared": bool(item["shared"]), "offset": offset}


def add_checklist_items(db, trip, member, start, items):
    for item in items:
        day = shifted(start, item["offset"]) if item["offset"] is not None else ""
        checklist.save(db, trip, member, store.key(), {**item, "version": 0, "day": day})


def duplicate(db, source, member, request, data):
    if not checklist.valid_id(request):
        raise store.Problem(400, "Identificador de copia no válido.")
    title = store.field(data, "title", required=True)
    try:
        day = date.fromisoformat(store.field(data, "date", required=True))
    except ValueError:
        raise store.Problem(400, "Indica la fecha de inicio del nuevo viaje.")
    sections = data.get("sections")
    if not isinstance(sections, list) or not sections or any(s not in SECTIONS for s in sections):
        raise store.Problem(400, "Selecciona qué partes del viaje quieres copiar.")
    intent = json.dumps([title, day.isoformat(), sorted(set(sections))])
    key = (source, member["id"], request)
    row = db.execute("SELECT intent,destination FROM trip_duplicates WHERE source=? AND member=? AND request=?", key).fetchone()
    if row:
        if row["intent"] != intent:
            raise store.Problem(409, "Esta solicitud ya creó otro viaje.")
        return {"id": row["destination"]}
    original = db.execute("SELECT day,zone FROM trips WHERE id=?", (source,)).fetchone()
    start = date.fromisoformat(original["day"])
    days = (day - start).days
    trip = store.create_trip(db, member["session"], {"title": title, "date": day.isoformat(),
                             "timezone": original["zone"], "name": member["name"]})
    owner = store.get_member(db, trip, member["session"])
    if "itinerary" in sections:
        copy_schedules(db, source, trip, days)
    if "ideas" in sections:
        for idea in db.execute("""SELECT name,day,note,lat,lon,shared FROM ideas
                                WHERE trip=? AND deleted=0 AND (shared=1 OR owner=?) ORDER BY rowid""",
                               (source, member["id"])):
            planning.save_idea(db, trip, owner, store.key(), {**idea, "version": 0,
                               "day": shifted(idea["day"], days), "shared": bool(idea["shared"])})
    if "checklist" in sections:
        items = (checklist_item(i, start) for i in checklist.visible_rows(db, source, member))
        add_checklist_items(db, trip, owner, day.isoformat(), items)
    if "notes" in sections:
        for item in notes.visible(db, source, member, oldest_first=True):
            notes.save(db, trip, owner, store.key(), {**item, "version": 0, "day": shifted(item["day"], days)})
    db.execute("INSERT INTO trip_duplicates VALUES(?,?,?,?,?)", (*key, intent, trip))
    return {"id": trip}


def resolve_planned(db, trip, member, item, data, *, discard=False):
    planning.check_writer(member)
    row = db.execute("SELECT booking,confirmed_by,confirmation_sha,discarded,fields FROM planned_bookings WHERE trip=? AND id=?",
                     (trip, item)).fetchone()
    if not row:
        raise store.Problem(404, "Tramo previsto no disponible.")
    if discard:
        if member["role"] != "reviewer":
            raise store.Problem(403, "Necesitas permiso de revisión para quitar el tramo.")
        if row["booking"]:
            raise store.Problem(409, "Otra persona ya ha confirmado esta reserva.")
        db.execute("UPDATE planned_bookings SET discarded=1 WHERE trip=? AND id=?", (trip, item))
        return {}
    if row["discarded"]:
        raise store.Problem(409, "El tramo ya se ha quitado del plan.")
    fingerprint = store.digest(json.dumps(data, sort_keys=True))
    if row["booking"]:
        if (row["confirmed_by"], row["confirmation_sha"]) != (member["id"], fingerprint):
            raise store.Problem(409, "Este tramo ya se confirmó. Revisa la reserva guardada.")
        return {"id": row["booking"]}
    booking = store.new_booking(db, trip, member, data, source="copy", planned_group=json.loads(row["fields"]).get("multiLeg"))
    db.execute("UPDATE planned_bookings SET booking=?,confirmed_by=?,confirmation_sha=? WHERE trip=? AND id=?",
               (booking, member["id"], fingerprint, trip, item))
    return {"id": booking}


def templates(db, trip, member):
    return {"templates": [dict(row) for row in db.execute(
        """SELECT t.id,t.name,json_array_length(t.items) AS count,u.trip IS NOT NULL AS applied
           FROM checklist_templates t LEFT JOIN checklist_template_uses u
           ON u.trip=? AND u.principal=t.principal AND u.template=t.id
           WHERE t.principal=? AND t.deleted=0 ORDER BY t.name,t.rowid""", (trip, member["session"]))]}


def save_template(db, trip, member, key, data):
    name = store.field(data, "name", required=True)
    ids = data.get("items")
    if not checklist.valid_id(key) or not isinstance(ids, list) or not 1 <= len(ids) <= 200 or not all(checklist.valid_id(i) for i in ids):
        raise store.Problem(400, "Selecciona de 1 a 200 preparativos para la plantilla.")
    if len(set(ids)) != len(ids):
        raise store.Problem(400, "Hay preparativos repetidos.")
    principal = member["session"]
    intent = store.digest(json.dumps([trip, name, ids]))
    old = db.execute("SELECT intent,deleted FROM checklist_templates WHERE principal=? AND id=?", (principal, key)).fetchone()
    if old:
        if old["deleted"] or old["intent"] != intent:
            raise store.Problem(409, "La solicitud ya corresponde a otra plantilla.")
        return {"id": key}
    start = date.fromisoformat(db.execute("SELECT day FROM trips WHERE id=?", (trip,)).fetchone()[0])
    visible = {i["id"]: i for i in checklist.visible_rows(db, trip, member, ids)}
    if any(i not in visible for i in ids):
        raise store.Problem(404, "Algún preparativo ya no está disponible.")
    items = [checklist_item(visible[i], start) for i in ids]
    db.execute("INSERT INTO checklist_templates(principal,id,name,intent,items) VALUES(?,?,?,?,?)",
               (principal, key, name, intent, json.dumps(items)))
    # The selected tasks already exist in the trip where the template was captured.
    db.execute("INSERT INTO checklist_template_uses VALUES(?,?,?)", (trip, principal, key))
    return {"id": key}


def use_template(db, trip, member, key, action):
    principal = member["session"]
    row = db.execute("SELECT name,items,deleted FROM checklist_templates WHERE principal=? AND id=?", (principal, key)).fetchone()
    if not row or (row["deleted"] and action != "remove"):
        raise store.Problem(404, "Plantilla no disponible.")
    if action == "remove":
        db.execute("UPDATE checklist_templates SET name='',items='[]',deleted=1 WHERE principal=? AND id=?", (principal, key))
        return {}
    start = db.execute("SELECT day FROM trips WHERE id=?", (trip,)).fetchone()[0]
    items = json.loads(row["items"])
    usage = (trip, principal, key)
    applied = db.execute("SELECT 1 FROM checklist_template_uses WHERE trip=? AND principal=? AND template=?", usage).fetchone()
    if action == "preview":
        return {"name": row["name"], "applied": bool(applied), "items": [
            {**i, "day": shifted(start, i["offset"]) if i["offset"] is not None else ""} for i in items]}
    planning.check_writer(member)
    if not applied:
        add_checklist_items(db, trip, member, start, items)
        db.execute("INSERT INTO checklist_template_uses VALUES(?,?,?)", usage)
    return {"count": len(items), "applied": True}
