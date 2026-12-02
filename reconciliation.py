"""Identificación y propuestas conservadoras para evidencias de cambios de horario."""

import json
import re

TIME = r"((?:[01]\d|2[0-3]):[0-5]\d)"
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
        locator = json.loads(row["data"]).get("private", {}).get("locator")
        if locator and re.search(
            r"(?<![\w-])" + re.escape(locator) + r"(?![\w-])", text, re.IGNORECASE
        ):
            result.append(row)
    return result


def values(pattern, text):
    return set(re.findall(pattern, text, re.IGNORECASE))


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
            if supplied and {v.strip().casefold() for v in supplied} != {
                str(booking.get(name, "")).casefold()
            }:
                return "conflict", {}
        departures = values(
            r"(?:nueva salida|new departure|salida es a las|now departs at)\s*:?\s*"
            + TIME,
            evidence,
        )
        closings = values(
            r"(?:cierre de equipaje|bag drop closes|equipaje cierra a las)\s*:?\s*"
            + TIME,
            evidence,
        )
        numbers = values(
            r"(?:nuevo vuelo:|new flight:|\bal)\s*([a-z]{2,3}\d{1,4}[a-z]?)\b", evidence
        )
        if len(departures) != 1 or len(closings) > 1 or len(numbers) > 1:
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
        stated_times = set(re.findall(TIME, evidence))
        active_times = {
            booking.get(k) for k in ("depart", "arrive", "checkIn", "bagDropCloses")
        }
        if stated_times <= active_times:
            return "duplicate", {}
    return "conflict", {}
