"""Identificación y propuestas conservadoras para evidencias de cambios de horario."""

from datetime import date
import json
import re

CLOCK = re.compile(
    r"(?<!\w)(?P<hour>[0-9]{1,2}):(?P<minute>[0-9]{2})(?::(?P<second>[0-9]{2}))?"
    r"(?:[ \t\u00a0]*(?P<period>[ap])\.?[ \t\u00a0]*m\.?)?(?![\w:])",
    re.IGNORECASE,
)
OPTIONAL = re.compile(
    r"\b(?:oferta|opcional|ofrecemos|os interesa|si aceptas|si quieres|podéis cambiar|optional|offer|would you like|if you accept|subject to your approval|si lo aceptas)\b",
    re.IGNORECASE,
)
UNCERTAIN = re.compile(
    r"\b(?:pendiente|esperando|por confirmar|sin confirmar|no confirmad[oa]|no (?:se ha|ha sido) (?:re)?confirmad[oa]|no (?:se ha reprogramado|ha sido reprogramad[oa])|cancelad[oa]|cancelaci[oó]n|pending|awaiting|unconfirmed|not (?:yet |been |yet been )?(?:confirmed|rescheduled)|(?:hasn['’]t|isn['’]t) (?:been )?(?:confirmed|rescheduled)|cancel(?:l?ed|lation)|tentative|subject to confirmation)\b",
    re.IGNORECASE,
)
FLIGHT_CODE = re.compile(r"(?:[A-Z]{2,3}|[0-9][A-Z]|[A-Z][0-9])[ \t]*[0-9]{1,4}[A-Z]?", re.I)
CONFIRMED = re.compile(
    r"\b(?:reprogramaci[oó]n confirmada|cambio de horario confirmado|hemos trasladado|ha sido reprogramad[oa]|confirmed reschedule|confirmed schedule change|has been rescheduled)\b",
    re.IGNORECASE,
)


MONTHS = {
    name: number
    for names in ("enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre",
                  "january february march april may june july august september october november december")
    for number, name in enumerate(names.split(), 1)
}
MONTH = "(?:" + "|".join(MONTHS) + ")"
ISO_DAY = re.compile(r"\b(20[0-9]{2}-[0-9]{2}-[0-9]{2})\b")
DAY_FIRST = re.compile(r"\b([0-9]{1,2})\s+(?:de\s+)?(" + MONTH + r")\s+(?:de\s+)?(20[0-9]{2})\b", re.I)
MONTH_FIRST = re.compile(r"\b(" + MONTH + r")\s+([0-9]{1,2}),?\s+(20[0-9]{2})\b", re.I)


def travel_date(text, *, exact=False):
    for pattern in (ISO_DAY, DAY_FIRST, MONTH_FIRST):
        match = pattern.fullmatch(text) if exact else pattern.search(text)
        if match:
            try:
                if pattern is ISO_DAY:
                    return date.fromisoformat(match[1]).isoformat()
                day, month = (match[1], match[2]) if pattern is DAY_FIRST else (match[2], match[1])
                return date(int(match[3]), MONTHS[month.lower()], int(day)).isoformat()
            except ValueError:
                return None
    return None


def matches(rows, text):
    result = []
    for row in rows:
        private = json.loads(row["data"]).get("private", {})
        locators = (private.get("locator"), private.get("groupLocator"))
        if any(value and re.search(r"(?<![\w-])" + re.escape(value) + r"(?![\w-])", text, re.I) for value in locators):
            result.append(row)
    return result


ORIGINAL_LABELS = {
    "date": "fecha|date|fecha de salida anterior|previous departure date",
    "arriveDate": "fecha de llegada anterior|previous arrival date", "arrive": "llegada anterior|previous arrival",
    "flightNumber": "vuelo anterior|previous flight", "trainNumber": "número de tren|train number",
    "from": "origen|from", "to": "destino|to", "depart": "salida anterior|previous departure",
}


def original_value(key, value):
    value = value.strip().casefold()
    if key == "flightNumber":
        # Do not collapse arbitrary words or numbers when identifying an original flight.
        if FLIGHT_CODE.fullmatch(value):
            return "".join(value.split())
    return value


def original_fields(body):
    supplied = {}
    for key, label in ORIGINAL_LABELS.items():
        for value in re.findall(r"^[ \t]*(?:" + label + r")[ \t]*:[ \t]*([^\r\n]*)", body, re.I | re.M):
            value = original_value(key, value)
            if key in ("from", "to") and "@" in value:
                continue  # A forwarded email header identifies a mailbox, not an airport.
            if key in ("date", "arriveDate"):
                value = travel_date(value, exact=True)
            elif key in ("depart", "arrive"):
                value = clock_value(CLOCK.fullmatch(value))
            supplied.setdefault(key, set()).add(value)
    # A numbered leg is useful only within one reservation. Contradictory references
    # (including an incorrect total) must prevent a proposal, even for a unique locator.
    for value in re.findall(r"^[ \t]*(?:tramo|leg)[ \t]*:[ \t]*([^\r\n]*)", body, re.I | re.M):
        leg = re.fullmatch(r"([1-9][0-9]{0,2})(?:(?:\s+(?:de|of)\s+|\s*/\s*)([1-9][0-9]{0,2}))?", value.strip(), re.I)
        supplied.setdefault("position", set()).add(leg[1] if leg else None)
        if leg and leg[2]:
            supplied.setdefault("count", set()).add(leg[2])
    return supplied


def matches_original(booking, fields):
    actual = {**booking, **booking.get("multiLeg", {}),
              "arriveDate": booking.get("arriveDate") or (booking["date"] if booking.get("arrive") else "")}
    return all(values == {original_value(key, str(actual.get(key, "")))} for key, values in fields.items())


def identify_leg(rows, candidates, body):
    """Use explicit original leg details only within a single multi-leg reservation."""
    if len(candidates) < 2:
        return candidates
    records = [json.loads(r["data"]) for r in rows if r["id"] in candidates]
    groups = {b.get("multiLeg", {}).get("id") for b in records}
    if None in groups or len(groups) != 1:
        return candidates
    fields = original_fields(body)
    matches = [b for b in records if matches_original(b, fields)]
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


# Longer date labels are consumed before the clock labels that prefix them.
NEW_FIELDS = re.compile(
    r"\b(?:(?P<arriveDate>nueva fecha de llegada|fecha de la nueva llegada|new arrival date)"
    r"|(?P<date>nueva fecha de salida|fecha de la nueva salida|nueva fecha|new departure date|new date)"
    r"|(?P<depart>nueva (?:hora de )?salida|new departure(?: time)?|salida es a las|now departs at)"
    r"|(?P<arrive>nueva (?:hora de )?llegada|new arrival(?: time)?|llegada es a las|now arrives at)"
    r"|(?P<bagDropCloses>cierre de equipaje(?: a las)?|bag(?:gage)? drop closes(?: at)?|equipaje cierra a las))\b[ \t]*:?[ \t]*",
    re.I,
)
RELATIVE_OR_ZONE = re.compile(
    r"\b(?:tomorrow|next day|following day|ma[ñn]ana|d[ií]a siguiente|UTC|GMT|PHT|CET|CEST|JST|(?-i:[A-Z]{1,4}[SD]T))\b"
    r"|(?<![0-9])[+-][0-9]{2}:?[0-9]{2}\b", re.I,
)


def scheduled_field(key, value):
    if key in ("date", "arriveDate"):
        return {key: travel_date(value.rstrip(" .;"), exact=True)}
    times = list(CLOCK.finditer(value))
    if len(times) != 1:
        return {}
    clock = times[0]
    result = {key: clock_value(clock)}
    before = value[:clock.start()].strip(" ,;")
    after = value[clock.end():].strip(" .,;")
    if before:
        day = travel_date(re.sub(r"(?:,? (?:at|a las))$", "", before, flags=re.I), exact=True)
        if not day or after:
            return {}
    else:
        day = travel_date(re.sub(r"^(?:on|el|del) ", "", after, flags=re.I), exact=True)
        if not day and (re.search(r"\d[-/]\d", after) or travel_date(after)):
            return {}
    if day:
        result[{"depart": "date", "arrive": "arriveDate", "bagDropCloses": "bagDropDate"}[key]] = day
    return result


def new_schedule(evidence):
    patch = {}
    if RELATIVE_OR_ZONE.search(evidence):
        return None
    for line in evidence.splitlines():
        labels = list(NEW_FIELDS.finditer(line))
        for i, label in enumerate(labels):
            end = labels[i + 1].start() if i + 1 < len(labels) else len(line)
            fields = scheduled_field(label.lastgroup, line[label.end():end].strip())
            if not fields or any(value is None or patch.get(k, value) != value for k, value in fields.items()):
                return None
            patch.update(fields)
    return patch


def classify(booking, subject, body, same_document=False):
    evidence = subject + "\n" + body
    if OPTIONAL.search(evidence):
        return "offer", {}
    if UNCERTAIN.search(evidence):
        return "conflict", {}
    if CONFIRMED.search(evidence):
        if booking["kind"] != "flight":
            return "conflict", {}
        if not matches_original(booking, original_fields(evidence)):
            return "conflict", {}
        patch = new_schedule(evidence)
        if not patch or not ("depart" in patch or "arrive" in patch):
            return "conflict", {}
        if ("date" in patch and "depart" not in patch) or ("arriveDate" in patch and "arrive" not in patch):
            return "conflict", {}
        moved = patch.get("date", booking["date"]) != booking["date"]
        if moved and ((booking.get("arrive") and not {"arrive", "arriveDate"} <= patch.keys())
                      or (booking.get("bagDropCloses") and "bagDropCloses" not in patch)):
            return "conflict", {}
        if booking.get("bagDropDate") and "bagDropCloses" in patch and not patch.get("bagDropDate"):
            return "conflict", {}  # A bare clock is ambiguous after a prior-day deadline.
        known_days = {booking["date"], booking.get("arriveDate"), booking.get("bagDropDate"), patch.get("date"),
                      patch.get("arriveDate"), patch.get("bagDropDate")} - {None}
        for pattern in (ISO_DAY, DAY_FIRST, MONTH_FIRST):
            if any(travel_date(m[0], exact=True) not in known_days for m in pattern.finditer(evidence)):
                return "conflict", {}
        if re.search(r"(?<!\d)\d{1,2}/\d{1,2}/\d{2,4}\b", evidence):
            return "conflict", {}
        explicit = re.findall(r"\b(?:nuevo vuelo|new flight)[ \t]*:[ \t]*([^\r\n]*)", evidence, re.I)
        numbers = set()
        for value in explicit:
            number = FLIGHT_CODE.fullmatch(value.strip())
            if not number:
                return "conflict", {}
            numbers.add("".join(number[0].upper().split()))
        for number in re.finditer(r"\bal[ \t]+(" + FLIGHT_CODE.pattern + r")\b", evidence, re.I):
            numbers.add("".join(number[1].upper().split()))
        if len(numbers) > 1:
            return "conflict", {}
        if numbers:
            patch["flightNumber"] = numbers.pop()
        updated = {**booking, **patch}
        cutoff_day = updated.get("bagDropDate") or updated["date"]
        if (cutoff_day, updated.get("bagDropCloses") or "") > (updated["date"], updated["depart"]):
            return "conflict", {}
        if patch.get("bagDropDate") == updated["date"]:
            if booking.get("bagDropDate"):
                patch["bagDropDate"] = ""
            else:
                del patch["bagDropDate"]
        if updated.get("arrive") and (updated.get("arriveDate") or updated["date"], updated["arrive"]) < (
                updated["date"], updated["depart"]):
            return "conflict", {}
        if all(booking.get(k) == v for k, v in patch.items()):
            return "duplicate", {}
        return "proposal", patch
    if same_document:
        if not matches_original(booking, original_fields(evidence)):
            return "conflict", {}
        reported = new_schedule(evidence)
        if reported is None or any(booking.get(k) != v for k, v in reported.items()):
            return "conflict", {}
        stated_times = set(times_in(evidence))
        active_times = {
            booking.get(k) for k in ("depart", "arrive", "checkIn", "bagDropCloses")
        }
        if None not in stated_times and stated_times <= active_times:
            return "duplicate", {}
    return "conflict", {}
