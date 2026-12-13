"""Correcciones y cancelaciones locales. Las fuentes y los permisos originales se conservan."""

from collections import defaultdict
import json

import store


class DuplicateBooking(store.Problem):
    def __init__(self, review):
        super().__init__(409, "Ya hay una reserva con el mismo localizador, fecha, trayecto y viajeros.")
        self.review = review


def check_existing(db, trip, member, bookings, confirmation):
    """Check every submitted leg before inserting any of them. Never merge on a guess."""
    def key(item):
        return (item["kind"], item["date"], tuple(sorted(item["travelers"])),
                *(" ".join(item.get(k, "").casefold().split()) for k in ("from", "to", "location")))

    def service(item):
        if item["kind"] == "flight":
            # The tracking provider only accepts two-letter airlines. Other explicit
            # service numbers still distinguish flights on the same route.
            private = item.get("private", {})
            code = store.itinerary_flight_number(item.get("flightNumber"), private.get("locator"), private.get("groupLocator"))
            return "".join(code.upper().split()).replace("-", "")
        if item["kind"] == "train":
            return "".join((item.get("trainNumber") or "").upper().split())
        if item["kind"] == "cruise":
            return " ".join((item.get("ship") or "").casefold().split())

    incoming = defaultdict(list)
    identities = []
    for position, booking in enumerate(bookings, 1):
        locator = booking["private"]["locator"].casefold()
        identity, number = key(booking), service(booking)
        identities.append((identity, number, locator, booking.get("depart"), booking.get("checkIn")))
        if locator:
            incoming[identity].append((position, number, locator))
    days = sorted({identity[1] for identity in incoming})
    if not days:
        return
    assistant = bookings[0]["source"] == "assistant"
    matches = []
    positions = set()
    for row in db.execute("""SELECT id,data,revision FROM bookings
                             WHERE trip=? AND json_extract(data,'$.date') IN (SELECT value FROM json_each(?))
                             ORDER BY id""", (trip, json.dumps(days))):
        other = store.read_booking(row["data"])
        if not store.can_read(other, member["id"]):
            continue
        existing_number = service(other)
        # The result for MCP must be independent of the stored private references.
        # A group reference alone cannot distinguish two different tickets for one service.
        found = [pos for pos, number, locator in incoming.get(key(other), ())
                 if (not number or not existing_number or existing_number == number)
                 and (assistant or (other.get("private", {}).get("locator") or "").casefold() == locator)]
        if found:
            matches.append((row["id"], row["revision"]))
            positions.update(found)
    if not matches:
        return
    signature = store.digest(json.dumps([trip, member["id"], identities, matches]))
    if confirmation != signature:
        review = {"bookings": [bid for bid, _ in matches], "confirmDistinct": signature}
        if len(bookings) > 1:
            review["legPositions"] = sorted(positions)
        raise DuplicateBooking(review)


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
    row = db.execute("""SELECT b.data, b.cancelled, b.revision, c.kind, c.status, c.base, c.actor
                        FROM changes c JOIN booking_records b ON c.trip=b.trip AND c.booking=b.id
                        WHERE c.trip=? AND c.id=? AND c.kind IN ('revision','conflict','proposal')""",
                     (trip, change_id)).fetchone()
    if not row or not store.can_read(json.loads(row["data"]), member["id"]):
        raise store.Problem(404, "Propuesta no disponible.")
    if member["role"] != "reviewer":
        raise store.Problem(403, "Necesitas permiso de revisión sobre esta reserva.")
    expected = "recorded" if row["kind"] == "conflict" else "pending"
    target = "declined" if row["kind"] == "revision" else "closed"
    # An automatic closure after a competing approval has no reviewer and is not a retry.
    if row["status"] == target and row["actor"] is not None:
        return {"id": change_id, "status": target}
    if row["status"] != expected or row["cancelled"] or row["revision"] != row["base"]:
        raise store.Problem(409, "La reserva ha cambiado. Revisa los datos actuales antes de continuar.")
    db.execute("UPDATE changes SET status=?,actor=? WHERE trip=? AND id=? AND status=?",
               (target, member["id"], trip, change_id, expected))
    if target == "closed":
        db.execute("UPDATE mail_receipts SET state='closed' WHERE trip=? AND change_id=? AND state=?",
                   (trip, change_id, row["kind"]))
    return {"id": change_id, "status": target}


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
