"""Identificación y propuestas conservadoras para evidencias de cambios de horario."""

import json
import re

CLOCK = re.compile(
    r"(?<!\w)(?P<hour>[0-9]{1,2}):(?P<minute>[0-9]{2})(?::(?P<second>[0-9]{2}))?"
    r"(?:[ \t\u00a0]*(?P<period>[ap])\.?[ \t\u00a0]*m\.?)?(?![\w:])",
    re.IGNORECASE,
)
OPTIONAL = re.compile(
    r"\b(?:oferta|opcional|ofrecemos|os interesa|si aceptas|si quieres|podéis cambiar|optional|offer|would you like|if you accept)\b",
    re.IGNORECASE,
)
UNCERTAIN = re.compile(
    r"\b(?:pendiente|esperando|por confirmar|sin confirmar|no confirmad[oa]|cancelad[oa]|pending|awaiting|unconfirmed|not confirmed|cancelled)\b",
    re.IGNORECASE,
)
CONFIRMED = re.compile(
    r"\b(?:reprogramaci[oó]n confirmada|hemos trasladado|ha sido reprogramad[oa]|confirmed reschedule|has been rescheduled)\b",
    re.IGNORECASE,
)


def matches(rows, text):
    result = []
    for row in rows:
        private = json.loads(row["data"]).get("private", {})
        locators = (private.get("locator"), private.get("groupLocator"))
        if any(value and re.search(r"(?<![\w-])" + re.escape(value) + r"(?![\w-])", text, re.I) for value in locators):
            result.append(row)
    return result


def values(pattern, text):
    return set(re.findall(pattern, text, re.IGNORECASE))


def identify_leg(rows, candidates, body):
    """Use explicit original leg details only within a single multi-leg reservation."""
    if len(candidates) < 2:
        return candidates
    records = [json.loads(r["data"]) for r in rows if r["id"] in candidates]
    groups = {b.get("multiLeg", {}).get("id") for b in records}
    if None in groups or len(groups) != 1:
        return candidates
    matches = records
    for key, label in (("date", "fecha|date"), ("flightNumber", "vuelo anterior|previous flight"),
                       ("trainNumber", "número de tren|train number"), ("from", "origen|from"), ("to", "destino|to"),
                       ("depart", "salida anterior|previous departure")):
        supplied = {v.strip().casefold() for v in re.findall(r"^(?:" + label + r"):[ \t]*([^\r\n]+)",
                                                              body, re.I | re.M)}
        if supplied:
            if key == "depart":
                supplied = {clock_value(CLOCK.fullmatch(v)) for v in supplied}
            matches = [b for b in matches if supplied == {str(b.get(key, "")).casefold()}]
    return {matches[0]["id"]} if len(matches) == 1 else candidates


def clock_value(match):
    if not match:
        return None
    hour, minute = int(match["hour"]), int(match["minute"])
    if minute >= 60 or hour >= 24 or match["second"] not in (None, "00"):
        return None
    period = match["period"]
    if period:
        if not 1 <= hour <= 12:
            return None
        hour = hour % 12 + (12 if period.lower() == "p" else 0)
    return f"{hour:02d}:{minute:02d}"


def times_in(text):
    return [clock_value(match) for match in CLOCK.finditer(text)]


def labeled_times(labels, text):
    # Every occurrence must supply a readable time before proposing a change.
    return {clock_value(CLOCK.match(text, label.end()))
            for label in re.finditer(r"\b(?:" + labels + r")\b\s*:?\s*", text, re.IGNORECASE)}


def classify(booking, subject, body, same_document=False):
    evidence = subject + "\n" + body
    if OPTIONAL.search(evidence):
        return "offer", {}
    if UNCERTAIN.search(evidence):
        return "conflict", {}
    if CONFIRMED.search(evidence):
        if booking["kind"] != "flight":
            return "conflict", {}
        for name, label in (
            ("date", "fecha|date"),
            ("depart", "salida anterior|previous departure"),
            ("flightNumber", "vuelo anterior|previous flight"),
        ):
            supplied = set(
                re.findall(
                    r"^(?:" + label + r"):[ \t]*([^\n]+)$",
                    body,
                    re.MULTILINE | re.IGNORECASE,
                )
            )
            supplied = {v.strip().casefold() for v in supplied}
            if name == "depart":
                supplied = {clock_value(CLOCK.fullmatch(v)) for v in supplied}
            if supplied and supplied != {
                str(booking.get(name, "")).casefold()
            }:
                return "conflict", {}
        departures = labeled_times("nueva salida|new departure|salida es a las|now departs at", evidence)
        closings = labeled_times("cierre de equipaje|bag drop closes|equipaje cierra a las", evidence)
        numbers = values(
            r"(?:nuevo vuelo:|new flight:|\bal)\s*([a-z]{2,3}\d{1,4}[a-z]?)\b", evidence
        )
        if None in departures or None in closings or len(departures) != 1 or len(closings) > 1 or len(numbers) > 1:
            return "conflict", {}
        depart = departures.pop()
        closes = next(iter(closings), None)
        number = next(iter(numbers), None)
        if (closes or booking.get("bagDropCloses") or "") > depart:
            return "conflict", {}
        if (
            booking.get("arrive")
            and (booking.get("arriveDate") or booking["date"]) == booking["date"]
            and depart > booking["arrive"]
        ):
            return "conflict", {}
        patch = {"depart": depart}
        if closes:
            patch["bagDropCloses"] = closes
        if number:
            patch["flightNumber"] = number.upper()
        if all(booking.get(k) == v for k, v in patch.items()):
            return "duplicate", {}
        return "proposal", patch
    if same_document:
        stated_times = set(times_in(evidence))
        active_times = {
            booking.get(k) for k in ("depart", "arrive", "checkIn", "bagDropCloses")
        }
        if None not in stated_times and stated_times <= active_times:
            return "duplicate", {}
    return "conflict", {}
