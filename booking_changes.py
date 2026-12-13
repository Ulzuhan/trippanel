"""Propuestas de horario preparadas en una copia del itinerario sin conexión."""

from html import escape
import json

import i18n
import planning
import store
from itinerary import title


def snapshot(booking):
    schedule = {"start": [booking["date"], booking.get("checkIn") or booking.get("depart") or ""]}
    if booking["kind"] == "stay":
        schedule["checkout"] = booking.get("checkOutDate") or ""
    else:
        schedule["end"] = [booking.get("arriveDate") or "", booking.get("arrive") or ""]
    if booking["kind"] == "flight":
        schedule["bagDrop"] = [booking.get("bagDropDate") or "", booking.get("bagDropCloses") or ""]
    return schedule


def edit_button(booking):
    fields = escape(json.dumps(snapshot(booking), separators=(",", ":")), quote=True)
    return (f'<button type="button" data-booking="{escape(booking["id"])}" data-kind="{escape(booking["kind"])}"'
            f' data-version="{booking["revision"]}" data-schedule="{fields}">'
            f'{i18n.t("Preparar cambio de horario")}</button>')


def normalized(group, value, kind):
    if group == "checkout":
        return store.schedule_day({"value": value}, "value")
    if group == "bagDrop" and isinstance(value, str):
        # Standalone copies before v0.9 only supported same-day deadlines.
        value = ["", value]
    if not isinstance(value, list) or len(value) != 2:
        raise store.Problem(400, "Indica la fecha y la hora del tramo.")
    start = group == "start"
    day = store.schedule_day({"date": value[0]}, "date", required=start)
    clock = store.time_field({"time": value[1]}, "time", required=(start and kind not in ("transfer", "stay")) or
                             (not start and (kind in ("car", "cruise") or bool(day))))
    return [day, clock]


def fingerprint_fields(schedule):
    # Keep v0.8 proposal ids when reimporting a same-day deadline.
    if "bagDrop" in schedule and not schedule["bagDrop"][0]:
        return {**schedule, "bagDrop": schedule["bagDrop"][1]}
    return schedule


def reconcile(db, trip, member, data, *, submit):
    planning.check_writer(member)
    patch = data.get("patch")
    fields = {"format", "trip", "member", "booking", "version", "base", "edits", "reason"}
    if (not isinstance(patch, dict) or patch.keys() != fields or patch["format"] != "trippanel-schedule-v1"
            or patch["trip"] != trip or patch["member"] != member["id"]):
        raise store.Problem(400, "Selecciona un horario de este viaje y perfil.")
    booking_id = store.field(patch, "booking", required=True)
    row = store.booking_row(db, trip, booking_id)
    booking = store.read_booking(row["data"])
    if not store.can_read(booking, member["id"]):
        raise store.Problem(404, "Reserva no disponible para este perfil.")
    original_version = planning.version(patch)
    revision = row["revision"]
    if original_version > revision:
        raise store.Problem(409, "El archivo corresponde a una revisión posterior de la reserva.")
    current = snapshot(booking)
    base, edits = patch["base"], patch["edits"]
    if (not isinstance(base, dict) or not isinstance(edits, dict) or not edits
            or base.keys() != edits.keys() or not edits.keys() <= current.keys()):
        raise store.Problem(400, "El archivo debe contener los horarios modificados de esta reserva.")
    reason = store.field(patch, "reason", required=True)
    base = {k: normalized(k, v, booking["kind"]) for k, v in base.items()}
    edits = {k: normalized(k, v, booking["kind"]) for k, v in edits.items()}
    if any(base[k] == edits[k] for k in edits):
        raise store.Problem(400, "El archivo incluye un horario sin modificar.")
    if original_version == revision and any(base[k] != current[k] for k in edits):
        raise store.Problem(409, "El horario de origen del archivo no coincide con esa revisión.")
    canonical = {**patch, "base": fingerprint_fields(base), "edits": fingerprint_fields(edits), "reason": reason}
    fingerprint = store.digest(json.dumps(canonical, sort_keys=True, separators=(",", ":")))
    # Only an automatic closure allows a fresh comparison on a newer revision.
    prefix = "offline-" + fingerprint + "-"
    prior = db.execute("SELECT id,status,base,actor FROM changes WHERE trip=? AND id GLOB ? ORDER BY base DESC LIMIT 1",
                       (trip, prefix + "*")).fetchone()
    if prior and (prior["status"] == "applied" or prior["base"] == revision
                  or (prior["status"] == "closed" and prior["actor"] is not None)):
        return {"proposal": prior["id"], "status": prior["status"]}

    changes = [{"field": k, "original": base[k], "current": current[k], "edited": edits[k],
                "conflict": base[k] != current[k]} for k in current if k in edits and edits[k] != current[k]]
    if not submit:
        return {"booking": booking_id, "title": title(booking), "kind": booking["kind"], "schedule": current,
                "service": booking.get("flightNumber") or booking.get("trainNumber") or "",
                "version": revision, "reason": reason, "changes": changes, "staleProposal": bool(prior)}
    reviewed = data.get("reviewVersion")
    if type(reviewed) is not int or reviewed != revision:
        raise store.Problem(409, "El horario cambió durante la revisión. Compara los valores de nuevo.")
    choices = data.get("choices", {})
    conflicts = {c["field"] for c in changes if c["conflict"]}
    if (not isinstance(choices, dict) or choices.keys() != conflicts
            or any(v not in ("trip", "file") for v in choices.values())):
        raise store.Problem(400, "Elige el horario que quieres conservar para cada conflicto.")
    selected = {c["field"]: c["edited"] for c in changes if choices.get(c["field"]) != "trip"}
    if not selected:
        return {"status": "unchanged"}
    schedule = {**current, **selected}
    day, clock = schedule["start"]
    args = {"booking": booking_id, "date": day, "time": clock, "reason": reason}
    if "end" in schedule:
        args["arriveDate"], args["arrive"] = schedule["end"]
    if "checkout" in schedule:
        args["checkOutDate"] = schedule["checkout"]
    if "bagDrop" in schedule:
        args["bagDropDate"], args["bagDropCloses"] = schedule["bagDrop"]
    change = store.propose(db, trip, member, args, proposal_id=prefix + str(revision))
    return {"proposal": change, "status": "pending"}
