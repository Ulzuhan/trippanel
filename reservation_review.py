"""Correcciones y cancelaciones locales. Las fuentes y los permisos originales se conservan."""

import json

import store


class DuplicateBooking(store.Problem):
    def __init__(self, review):
        super().__init__(409, "Ya hay una reserva con el mismo localizador, fecha, trayecto y viajeros.")
        self.review = review


def check_existing(db, trip, member, booking, confirmation):
    """Suggest a match without guessing whether a second ticket is intentional."""
    locator = booking["private"].get("locator", "").casefold()
    if not locator:
        return

    def key(item):
        return [item["kind"], item["date"], sorted(item["travelers"]),
                *(item.get(k, "").casefold() for k in ("from", "to", "location"))]

    def service(item):
        if item["kind"] == "flight":
            return store.public_flight_number(item)
        if item["kind"] == "train":
            return "".join((item.get("trainNumber") or "").upper().split())

    identity = key(booking)
    number = service(booking)
    matches = []
    for row in db.execute("""SELECT id,data,revision FROM bookings
                             WHERE trip=? AND json_extract(data,'$.date')=? ORDER BY id""", (trip, booking["date"])):
        other = store.read_booking(row["data"])
        # An assistant cannot read private references. Even an incorrect guess must
        # produce exactly the same answer for the same public itinerary.
        if (store.can_read(other, member["id"]) and key(other) == identity
                and (not number or not service(other) or service(other) == number)
                and (booking["source"] == "assistant"
                     or (other.get("private", {}).get("locator") or "").casefold() == locator)):
            matches.append((row["id"], row["revision"]))
    if not matches:
        return
    signature = store.digest(json.dumps([trip, member["id"], locator, identity, number, matches]))
    if confirmation != signature:
        raise DuplicateBooking({"bookings": [bid for bid, _ in matches], "confirmDistinct": signature})


def correction(db, trip, booking, edits):
    kind = booking["kind"]
    place = {"location"} if "location" in booking else {"from", "to"}
    shared = {name for name, _, _ in store.BOARDING_POINTS.get(kind, ())}
    shared.update({"train": {"trainNumber", "platform"}, "cruise": {"ship"}}.get(kind, ()))
    schedule = {"date", "time"}
    if kind == "stay":
        schedule.add("checkOutDate")
    else:
        schedule.update(("arrive", "arriveDate"))
    if kind == "flight":
        shared.add("departureTimezone")
        schedule.update(("flightNumber", "bagDropCloses", "bagDropDate"))
        if "flightNumber" in edits:
            store.field(edits, "flightNumber", required=True)
    if edits.keys() - place - shared - schedule:
        raise store.Problem(400, "Esta reserva no admite esos cambios.")
    patch = {}
    if edits.keys() & schedule:
        clock = booking.get("checkIn") or booking.get("depart") or ""
        patch = store.schedule_patch(db, trip, booking, {"time": clock, **edits})
        if "flightNumber" in patch and not store.public_flight_number({**booking, **patch}):
            raise store.Problem(400, "Indica el código de la aerolínea y el número de vuelo, por ejemplo PR2680.")
    for field in edits.keys() - schedule:
        value = store.departure_zone(edits) if field == "departureTimezone" else store.field(edits, field, required=field in place)
        if value != (booking.get(field) or ""):
            patch[field] = value
    if not patch:
        raise store.Problem(400, "Modifica al menos un dato de la reserva.")
    return patch


def propose(db, trip, member, data):
    bid = store.field(data, "booking", required=True)
    row = db.execute("SELECT * FROM booking_records WHERE trip=? AND id=?", (trip, bid)).fetchone()
    if not row or not store.can_read(json.loads(row["data"]), member["id"]):
        raise store.Problem(404, "Reserva no disponible para este perfil.")
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    booking = store.read_booking(row["data"])
    reason = store.field(data, "reason", required=True)
    operation = data.get("operation")
    revision = data.get("revision")
    if type(revision) is not int or revision < 0:
        raise store.Problem(400, "Falta la versión que estás editando.")
    edits = {k: v for k, v in data.items() if k not in ("booking", "reason", "revision", "operation", "requestId")}
    # Identical retries, even after the approval response was lost, refer to the same proposal.
    identity = [trip, member["id"], bid, revision, operation, edits, reason]
    cid = "review-" + store.digest(json.dumps(identity, sort_keys=True, separators=(",", ":")))
    prior = db.execute("SELECT status FROM changes WHERE trip=? AND id=?", (trip, cid)).fetchone()
    if prior:
        return {"id": cid, "status": prior["status"]}
    if revision != row["revision"] or row["cancelled"]:
        raise store.Problem(409, "La reserva ha cambiado. Revisa los datos actuales antes de continuar.")
    if operation == "cancel" and not edits:
        subject = "Cancelación en TripPanel"
        patch = {"cancelled": True}
    elif operation == "correct":
        subject = "Corrección de reserva"
        patch = correction(db, trip, booking, edits)
    else:
        raise store.Problem(400, "Esta reserva no admite esos cambios.")
    # A legacy server may display this record but must never approve an unfamiliar operation.
    store.save_change(db, trip, cid, row, "revision", subject, reason, member["name"], store.now(), patch)
    return {"id": cid, "status": "pending"}


def decline(db, trip, member, change_id):
    row = db.execute("""SELECT b.data, c.status FROM changes c JOIN booking_records b
                        ON c.trip=b.trip AND c.booking=b.id WHERE c.trip=? AND c.id=? AND c.kind='revision'""",
                     (trip, change_id)).fetchone()
    if not row or not store.can_read(json.loads(row["data"]), member["id"]):
        raise store.Problem(404, "Propuesta no disponible.")
    if member["role"] != "reviewer":
        raise store.Problem(403, "Necesitas permiso de revisión sobre esta reserva.")
    if row["status"] not in ("pending", "declined"):
        raise store.Problem(409, "La reserva ha cambiado. Revisa los datos actuales antes de continuar.")
    db.execute("UPDATE changes SET status='declined',actor=? WHERE trip=? AND id=? AND status='pending'",
               (member["id"], trip, change_id))
    return {"id": change_id, "status": "declined"}


def reconcile(db, trip, bid, patch):
    """Invalidate only the derived data affected by a confirmed correction."""
    for slot in ("from", "to", "location"):
        if slot in patch:
            db.execute("""INSERT INTO booking_places VALUES(?,?,?,NULL,NULL,1)
                          ON CONFLICT(trip,booking,slot) DO UPDATE SET lat=NULL,lon=NULL,version=version+1""",
                       (trip, bid, slot))
    if {"from", "to", "departureTerminal", "arrivalTerminal", "departurePier", "arrivalPier"} & patch.keys():
        db.execute("""UPDATE connection_estimates SET minimum=NULL,maximum=NULL,source=NULL,version=version+1
                      WHERE trip=? AND (arriving=? OR departing=?)""", (trip, bid, bid))
    if not patch.get("cancelled"):
        return
    db.execute("DELETE FROM mail_rules WHERE trip=? AND booking=?", (trip, bid))
    for channel in ("email", "push"):
        db.execute(f"""DELETE FROM {channel}_outbox WHERE booking=? AND state='queued'
                       AND subscription IN (SELECT id FROM {channel}_subscriptions WHERE trip=?)""", (bid, trip))
