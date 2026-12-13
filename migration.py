"""Importación inicial de reservas desde calendarios y tablas de viajeros."""

import csv
import hashlib
import io
import json
import re
import unicodedata
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import capture
import i18n
import store

MAX_BYTES = 512 * 1024
MAX_ENTRIES = 200
BAG_DROP_LABEL = i18n.mark("Fin de facturación: ")
# El calendario de TripPanel sale en el idioma de quien lo pide: al importarlo se
# reconocen sus líneas en cualquiera de los idiomas.
CHECKOUT_LINE = i18n.mark("Salida del alojamiento el {date}")
BAG_DROP_REVIEW = i18n.mark("Comprueba la zona y la fecha del cierre de equipaje en la fuente antes de introducirlo.")
COLUMNS = {
    "id": ("uid", "id"),
    "kind": ("tipo", "kind", "type"), "date": ("fecha", "date", "fecha de recogida", "pickup date"),
    "from": ("origen", "from", "oficina de recogida", "pickup location", "puerto de salida", "departure port"),
    "to": ("destino", "to", "oficina de devolucion", "return location", "puerto de llegada", "arrival port"),
    "depart": ("salida", "depart", "departure", "inicio", "start", "hora de recogida", "pickup time"),
    "arrive": ("llegada", "arrive", "arrival", "fin", "end", "hora de devolucion", "return time"),
    "arriveDate": ("fecha de llegada", "arrivedate", "fecha de fin", "end date", "fecha de devolucion", "return date"),
    "flightNumber": ("numero de vuelo", "flightnumber"),
    "departureTimezone": ("zona horaria del aeropuerto de salida", "departuretimezone"),
    "pickupInstructions": ("instrucciones de recogida", "pickup instructions", "pickupinstructions"),
    "returnInstructions": ("instrucciones de devolucion", "return instructions", "returninstructions"),
    "trainNumber": ("numero de tren", "trainnumber"), "platform": ("anden", "platform"),
    **{name: (label.lower(), english.lower(), name.lower())
       for points in store.BOARDING_POINTS.values() for name, label, english in points},
    "baggageAllowance": ("equipaje incluido", "franquicia de equipaje", "baggage allowance", "baggageallowance"),
    "seat": ("asiento", "seat"),
    "ship": ("barco", "ship"), "cabin": ("camarote", "cabin"),
    "address": ("direccion", "address", "punto de encuentro", "meeting point"),
    "partySize": ("plazas", "comensales", "party size", "partysize"),
    "bagDropCloses": ("cierre de equipaje", "bagdropcloses"), "bagDropDate": ("fecha de cierre de equipaje", "bagdropdate"),
    "location": ("lugar", "location"),
    "checkIn": ("entrada", "checkin"), "checkOutDate": ("fecha de salida del alojamiento", "checkoutdate"),
    "provider": ("proveedor", "provider"), "url": ("enlace", "url"), "locator": ("localizador", "locator"),
    "note": ("nota", "note"), "summary": ("resumen", "summary", "titulo"),
}
ALIASES = {alias: key for key, aliases in COLUMNS.items() for alias in aliases}
KINDS = {"vuelo": "flight", "ferry": "ferry", "crucero": "cruise", "estancia": "stay", "hotel": "stay", "traslado": "transfer", "tren": "train",
         "restaurante": "restaurant", "actividad": "activity", "coche": "car", "coche de alquiler": "car", "car rental": "car"}

TRIPWAFFLE_HEADERS = {"tripit_trip_id", "trip_name", "type", "title", "start", "end", "start_tz", "end_tz",
                      "location_start", "location_end", "confirmation", "export_note"}
TRIPWAFFLE_KINDS = {"air": "flight", "lodging": "stay", "rail": "train", "car": "car", "ferry": "ferry",
                    "cruise": "cruise", "transport": "transfer", "driving": "transfer", "restaurant": "restaurant",
                    "event": "activity", "parking": "activity", "port_of_call": "activity"}
TRIPSY_HEADERS = {"starts", "ends", "timezone", "activitytype", "activity"}
TRIPSY_EXPENSE_HEADERS = {"activitytype", "activity", "date", "currency", "price", "conversion", "convertedprice"}
TRIPSY_KINDS = {**{kind: kind for kind in store.KINDS}, **KINDS, "lodging": "stay", "subway": "train",
                "rental car": "car", "bus": "transfer", "taxi": "transfer", "dining": "restaurant"}


def folded(value):
    return "".join(c for c in unicodedata.normalize("NFKD", value.strip().lower()) if not unicodedata.combining(c))


def export_time(value, source_zone, trip_zone):
    # A date without a clock stays a calendar date, including for an all-day booking.
    if not value:
        return "", ""
    try:
        if len(value) == 10:
            return date.fromisoformat(value).isoformat(), ""
        stamp = datetime.fromisoformat(value)
        if stamp.tzinfo is None:
            if not source_zone:
                return "", ""
            stamp = store.local_instant(stamp.date().isoformat(), stamp.time().isoformat(), source_zone)
            if stamp is None:
                return "", ""
        local = stamp.astimezone(trip_zone)
        return local.date().isoformat(), local.strftime("%H:%M")
    except (ValueError, KeyError, OverflowError):
        return "", ""


def tripwaffle_fields(row, zone):
    kind = TRIPWAFFLE_KINDS.get(row.get("type"))
    title = row.get("title", "")
    start_day, start_time = export_time(row.get("start"), row.get("start_tz"), zone)
    end_day, end_time = export_time(row.get("end"), row.get("end_tz"), zone)
    fields = {"kind": kind, "summary": title, "locator": row.get("confirmation"), "note": row.get("notes"),
              "date": start_day}
    if kind == "stay":
        fields.update(location=title, checkIn=start_time, checkOutDate=end_day)
    else:
        fields.update(depart=start_time, arrive=end_time)
        if end_time and start_day != end_day:
            fields["arriveDate"] = end_day
        if kind in store.VISITS:
            fields.update(location=title, address=row.get("location_start"))
        elif kind:
            fields.update({"from": row.get("location_start"), "to": row.get("location_end")})
    if kind == "flight" and not row.get("export_note"):
        if row.get("start_tz"):
            try:
                fields["departureTimezone"] = ZoneInfo(row["start_tz"]).key
            except (ValueError, KeyError):
                pass  # El valor original sigue disponible en el recibo.
        number = re.fullmatch(r"([A-Z0-9]{2,3}) ?[0-9]{1,4}[A-Z]?", title, re.I)
        if number and not number[1].isdigit():
            fields["flightNumber"] = title
    elif kind == "train":
        fields.update(trainNumber=row.get("vehicle_number"), seat=row.get("seat"))
    elif kind == "cruise":
        fields["cabin"] = row.get("seat")
    return {key: value for key, value in fields.items() if value}


def tripsy_time(value, source_zone, zone):
    if not value:
        return "", ""
    # Numeric dates with a trailing year may use either day/month or month/day.
    numeric = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})(?:,?\s+(.+))?", value)
    if numeric:
        first, second, year = map(int, numeric.groups()[:3])
        days = set()
        for month, day in ((first, second), (second, first)):
            try:
                days.add(date(year, month, day))
            except ValueError:
                continue
        if len(days) != 1:
            return "", ""
        value = days.pop().isoformat()
        if clock := numeric[4]:
            clock = " ".join(clock.split()).upper()
            if clock.endswith(("AM", "PM")):
                try:
                    clock = datetime.strptime(clock, "%I:%M %p").strftime("%H:%M")
                except ValueError:
                    return "", ""
            value += "T" + clock
    return export_time(value, source_zone, zone)


def tripsy_fields(row, zone):
    kind = TRIPSY_KINDS.get(folded(row.get("activitytype", "")))
    day, start = tripsy_time(row.get("starts"), row.get("timezone"), zone)
    end_day, end = tripsy_time(row.get("ends"), row.get("timezone"), zone)
    title = row.get("activity")
    fields = {"kind": kind, "summary": title, "date": day, "locator": row.get("reservation"), "note": row.get("notes")}
    if kind == "stay":
        fields.update(location=title, checkIn=start, checkOutDate=end_day)
    else:
        fields.update(depart=start, arrive=end)
        if end and end_day != day:
            fields["arriveDate"] = end_day
        if kind in store.VISITS or not kind:
            fields.update(location=title, address=row.get("address"))
        if kind not in store.VISITS:
            fields.update({"from": row.get("departure"), "to": row.get("arrival")})
        if kind == "flight":
            fields["flightNumber"] = row.get("transport number")
        elif kind == "train":
            fields["trainNumber"] = row.get("transport number")
        elif kind == "car":
            fields["returnInstructions"] = row.get("address")
    return {key: value for key, value in fields.items() if value}


def generic_csv_fields(row):
    summary = row.pop("summary", "")
    fields = capture.suggest(summary) if summary else {}
    fields.update(row)
    if summary:
        fields["summary"] = summary
    if "kind" in fields:
        kind = fields.pop("kind").lower()
        if kind in store.KINDS or kind in KINDS:
            fields["kind"] = KINDS.get(kind, kind)
    if fields.get("kind") in store.VISITS:
        if summary and not fields.get("location"):
            fields["location"] = summary
        size = fields.get("partySize")
        if isinstance(size, str) and re.fullmatch(r"[0-9]{1,16}", size):
            fields["partySize"] = int(size)
    return fields


def csv_entries(text, zone):
    header = text.partition("\n")[0]
    if len(header) > 4096:
        raise store.Problem(400, "La cabecera CSV supera los 4.096 caracteres.")
    try:
        delimiter = csv.Sniffer().sniff(header, delimiters=",;\t").delimiter
    except csv.Error:
        delimiter = ","
    stream = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    try:
        headers = next(stream, [])
        tripwaffle = TRIPWAFFLE_HEADERS.issubset(headers)
        normalized = [folded(h) for h in headers]
        tripsy = TRIPSY_HEADERS.issubset(normalized)
        if tripsy:
            keys = normalized
        elif tripwaffle:
            keys = headers
        else:
            if TRIPSY_EXPENSE_HEADERS.issubset(normalized):
                raise store.Problem(400, "Has seleccionado gastos de Tripsy. Exporta el CSV desde el itinerario del viaje.")
            keys = [ALIASES.get(h) for h in normalized]
        known = [k for k in keys if k]
        if not known or set(known) <= {"id"} or len(known) != len(set(known)):
            raise store.Problem(400, "Comprueba las cabeceras del CSV. Debe haber columnas de reserva sin repetir.")
        for values in stream:
            if not any(v.strip() for v in values):
                continue
            label = i18n.mark("Fila {n}").format(n=stream.line_num)
            if len(values) != len(headers):
                yield label, None, i18n.mark("La fila tiene un número distinto de columnas.")
                continue
            row = {k: v.strip() for k, v in zip(keys, values) if k and v.strip()}
            original = "\n".join(f"{h}: {v}" for h, v in zip(headers, values) if v)
            if len(original) > capture.MAX_TEXT or not (row.keys() - {"id"}):
                yield label, None, i18n.mark("Comprueba las columnas de reserva y el máximo de 24.000 caracteres por fila.")
                continue
            if tripwaffle:
                if row.get("trip_name"):
                    label += " · " + row["trip_name"][:80]
                if not row.get("type"):
                    yield label, None, i18n.mark("El exportador indica que este viaje no tiene reservas.")
                    continue
                fields = tripwaffle_fields(row, zone)
                # Extra columns are chosen for the whole export. Adding another kind of
                # booking can introduce blank columns in a previously imported row.
                fingerprint = hashlib.sha256(json.dumps(sorted(row.items())).encode()).hexdigest()
                key = "tripwaffle:" + fingerprint
            else:
                uid = row.pop("id", "")
                fields = tripsy_fields(row, zone) if tripsy else generic_csv_fields(row)
                fingerprint = hashlib.sha256(json.dumps(sorted(zip(headers, values))).encode()).hexdigest()
                key = "id:" + uid if uid else "row:" + fingerprint
            yield label, (key, original, fields, fingerprint), None
    except csv.Error:
        raise store.Problem(400, "No se pudo leer el CSV. Revisa las comillas y el separador.")


def event_blocks(text):
    stack, lines, events = [], [], []
    method = ""
    complete = False
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if not line:
            continue
        upper = line.upper()
        if upper.startswith("BEGIN:"):
            component = upper[6:]
            if not stack and (component != "VCALENDAR" or complete):
                raise store.Problem(400, "Selecciona un archivo con un calendario VCALENDAR.")
            stack.append(component)
            if len(stack) > 16:
                raise store.Problem(400, "El calendario contiene demasiados componentes anidados.")
            if stack == ["VCALENDAR", "VEVENT"]:
                lines = []
        if stack[:2] == ["VCALENDAR", "VEVENT"]:
            lines.append(line)
        if upper.startswith("END:"):
            if not stack or stack[-1] != upper[4:]:
                raise store.Problem(400, "El calendario contiene un componente incompleto.")
            if stack == ["VCALENDAR", "VEVENT"]:
                if len(events) >= MAX_ENTRIES:
                    raise store.Problem(400, "Importa hasta 200 entradas por archivo.")
                events.append("\r\n".join(lines))
            stack.pop()
            complete = not stack
        elif stack == ["VCALENDAR"] and upper.startswith("METHOD:"):
            method = upper[7:].strip()
        elif not stack:
            raise store.Problem(400, "Hay contenido fuera del calendario.")
    if stack or not complete:
        raise store.Problem(400, "Falta el final del calendario.")
    if method not in ("", "PUBLISH", "REQUEST"):
        raise store.Problem(400, "Solo se pueden revisar eventos publicados o invitaciones.")
    return events


def calendar_checkout(description):
    """Fecha de la línea de salida de un alojamiento en un calendario de TripPanel."""
    for template in i18n.variants(CHECKOUT_LINE):
        line = re.escape(template).replace(re.escape("{date}"), r"(\d{4}-\d{2}-\d{2})")
        found = re.fullmatch(line, description)
        if found:
            return found[1]
    return None


def calendar_bag_drop(fields, description, start, zone):
    # Older TripPanel feeds use UTC for DTSTART but a bare trip-local clock in DESCRIPTION.
    legacy = fields.pop("bagDropCloses", None)
    fields.pop("bagDropDate", None)
    values = [line.removeprefix(label) for line in description.splitlines()
              for label in i18n.variants(BAG_DROP_LABEL) if line.startswith(label)]
    if not values and not legacy:
        return
    warning = BAG_DROP_REVIEW
    if len(values) == 1 and isinstance(start, datetime):
        try:
            cutoff = datetime.fromisoformat(values[0])
            if cutoff.tzinfo and cutoff <= start.astimezone(timezone.utc):
                local = cutoff.astimezone(zone)
                day, clock = local.date().isoformat(), local.strftime("%H:%M")
                if (start.date() - local.date()).days in (0, 1) and store.local_instant(day, clock, zone.key) == cutoff:
                    fields["bagDropCloses"] = clock
                    if local.date() != start.date():
                        fields["bagDropDate"] = day
                    return
                note = f"Cierre de equipaje el {local.isoformat(sep=' ', timespec='minutes')} ({zone.key})."
                fields["note"] = "\n".join(filter(None, (fields.get("note"), note)))
                warning = note + " La hora completa queda en la nota privada para evitar asignarle otro día o instante."
        except (ValueError, OverflowError):
            pass
    fields["bagDropReview"] = warning


def review_draft(db, trip, row):
    draft = capture.pasted_view(row)
    fields = draft["fields"]
    if draft["booking"] or draft["format"] != "ics" or fields.get("kind") != "flight" or "bagDropReview" in fields:
        return draft
    original = re.sub(r"\r\n[ \t]", "", draft["text"])
    if not re.search(r"^UID:[^\r\n]+@trippanel\r?$", original, re.M):
        return draft
    if not any(label in original for label in i18n.variants(BAG_DROP_LABEL)):
        if fields.pop("bagDropCloses", None):
            fields["bagDropReview"] = BAG_DROP_REVIEW
        return draft
    if fields.get("bagDropCloses"):
        return draft
    # A draft received during rollback can contain a dated cutoff the old parser skipped.
    zone = ZoneInfo(db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0])
    calendar = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + draft["text"] + "\r\nEND:VCALENDAR"
    _, entry, _ = next(ics_entries(calendar, zone))
    if entry:
        for key in ("bagDropCloses", "bagDropDate", "bagDropReview", "note"):
            if key in entry[2]:
                fields[key] = entry[2][key]
    return draft


def calendar_time(prop, zone):
    value = prop.dt
    if isinstance(value, datetime):
        tzid = prop.params.get("TZID")
        if tzid:
            source_zone = ZoneInfo(str(tzid))
            value = value.replace(tzinfo=source_zone)
        return value.replace(tzinfo=value.tzinfo or zone)
    if isinstance(value, date):
        return value
    raise ValueError


def duration_end(start, duration, original):
    # A calendar day can be 23 or 25 hours. Preserve the units from the VEVENT
    # because icalendar exposes P1D and PT24H as the same timedelta.
    depth = 0
    for line in re.sub(r"\r\n[ \t]", "", original).split("\r\n"):
        name, _, value = line.partition(":")
        prop = name.partition(";")[0].upper()
        if prop == "BEGIN":
            depth += 1
        elif prop == "END":
            depth -= 1
        elif depth == 1 and prop == "DURATION":
            match = re.fullmatch(r"\+?P(?:(\d+)W|(\d+)D)?(?:T[0-9HMS]+)?", value.upper())
            if not match or duration <= timedelta(0):
                raise ValueError
            days = 7 * int(match[1] or 0) + int(match[2] or 0)
            end = start + timedelta(days=days)
            elapsed = duration - timedelta(days=days)
            if isinstance(start, datetime):
                return end.astimezone(timezone.utc) + elapsed
            if elapsed:
                raise ValueError
            return end
    raise ValueError


def tripit_lodging(fields, summary, description, location):
    stay = re.fullmatch(r"Check-(in|out):\s*(\S.*)", summary.strip(), re.I)
    if not stay or not re.search(r"^[ \t]*\[Lodging\]", description, re.I | re.M):
        return
    hotel = stay[2].strip()
    trip_ids = set(re.findall(r"https?://www\.tripit\.com/trip/show(?:/id/|\?id=)([0-9]+)\b", description))
    codes = re.findall(r"\bconf\s*#\s*([A-Z0-9-]{3,24})\b", description, re.I)
    if fields.get("locator"):
        codes.append(fields["locator"])
    references = {code.casefold() for code in codes}
    if len(references) == 1:
        fields.setdefault("locator", codes[0])
    place = location.strip().casefold()
    reference = fields.get("locator", "").casefold()
    if reference in {"tbc", "tbd", "none", "pending", "unknown"}:
        reference = ""
    anchor = ("location", place) if place else ("locator", reference)
    group = None
    if len(trip_ids) == 1 and anchor[1] and len(references) <= 1:
        group = (trip_ids.pop(), hotel.casefold(), anchor)
    fields.update(kind="stay", location=hotel, _tripit_stay=(stay[1].lower(), group))
    # DTEND marks the end of a single appointment, including when it crosses midnight.
    for key in ("depart", "arrive", "arriveDate", "checkOutDate"):
        fields.pop(key, None)


def ics_entries(text, zone):
    try:
        from icalendar import Event
    except ImportError:
        raise store.Problem(503, "Instala icalendar en el servidor para importar calendarios.")
    for number, original in enumerate(event_blocks(text), 1):
        label = i18n.mark("Evento {n}").format(n=number)
        if len(original) > capture.MAX_TEXT:
            yield label, None, i18n.mark("El evento supera los 24.000 caracteres.")
            continue
        try:
            event = Event.from_ical(original)
            uid = str(event.get("UID", "")).strip()
            if event.errors or not uid or isinstance(event.get("UID"), list):
                raise ValueError
            if str(event.get("STATUS", "")).upper() == "CANCELLED":
                yield label, None, i18n.mark("Evento cancelado.")
                continue
            if any(k in event for k in ("RRULE", "RDATE", "EXDATE", "RECURRENCE-ID", "EXRULE")):
                yield label, None, i18n.mark("Serie recurrente. Exporta la cita individual.")
                continue
            start = calendar_time(event["DTSTART"], zone)
            end = calendar_time(event["DTEND"], zone) if "DTEND" in event else None
            if "DURATION" in event:
                if end is not None:
                    raise ValueError
                end = duration_end(start, event["DURATION"].dt, original)
            if end is not None and type(end) is not type(start):
                raise ValueError
            if isinstance(start, datetime):
                if end is not None and end.astimezone(timezone.utc) <= start.astimezone(timezone.utc):
                    raise ValueError
                start = start.astimezone(zone)
                end = end.astimezone(zone) if end is not None else None
            elif end is not None and end <= start:
                raise ValueError
            summary = str(event.get("SUMMARY", ""))
            description = str(event.get("DESCRIPTION", ""))
            category = event.get("CATEGORIES", [])
            groups = category if isinstance(category, list) else [category]
            tags = {str(tag).strip().lower() for group in groups for tag in getattr(group, "cats", [])}
            kinds = {KINDS.get(tag, tag) for tag in tags} & store.KINDS
            fields = capture.suggest(summary + "\n" + description, kind_hint=kinds.pop() if len(kinds) == 1 else None)
            # TripIt labels the event in DESCRIPTION and puts the flight number and IATA route in SUMMARY.
            if (uid.lower().endswith("@tripit.com") and fields.get("kind") == "flight"
                    and re.search(r"^[ \t]*\[Flight\]", description, re.I | re.M)):
                route = re.fullmatch(r"([A-Z0-9]{2,3} ?[0-9]{1,4}[A-Z]?) ([A-Z]{3}) to ([A-Z]{3})", summary.strip())
                if route:
                    number, origin, destination = route.groups()
                    fields["flightNumber"] = number
                    described_routes = re.findall(r"^[ \t]*\[(?i:Flight)\][ \t]+([A-Z]{3}) to ([A-Z]{3})[ \t\r]*$",
                                                  description, re.M)
                    if all(pair == (origin, destination) for pair in described_routes):
                        fields["from"], fields["to"] = origin, destination
            fields["summary"] = summary
            fields["date"] = start.strftime("%Y-%m-%d")
            if fields.get("kind") == "flight" and uid.endswith("@trippanel"):
                calendar_bag_drop(fields, description, start, zone)
            if isinstance(start, datetime):
                fields["depart"] = fields["checkIn"] = start.strftime("%H:%M")
            else:
                for key in ("depart", "checkIn", "arrive", "bagDropCloses"):
                    fields.pop(key, None)
            if end is not None:
                if isinstance(end, datetime):
                    fields["arrive"] = end.strftime("%H:%M")
                if end.strftime("%Y-%m-%d") != fields["date"]:
                    fields["checkOutDate"] = end.strftime("%Y-%m-%d")
                    if isinstance(end, datetime):
                        fields["arriveDate"] = fields["checkOutDate"]
            if fields.get("kind") in store.VISITS:
                # Use the event title for the shared name. LOCATION may identify a private pickup.
                if summary:
                    fields["location"] = re.sub(r"^(?:restaurante?|actividad|activity)\s*:\s*", "", summary, flags=re.I)
                place = str(event.get("LOCATION", ""))
                if place and place != fields.get("location"):
                    fields.setdefault("address", place)
                fields.pop("checkOutDate", None)
                fields.pop("checkIn", None)
            elif fields.get("kind") == "cruise":
                if event.get("LOCATION"):
                    fields.setdefault("from", str(event["LOCATION"]))
                fields.pop("checkIn", None)
                fields.pop("checkOutDate", None)
            elif fields.get("kind") == "car":
                place = str(event.get("LOCATION", ""))
                if place and place != fields.get("from"):
                    fields.setdefault("pickupInstructions", place)
                fields.pop("checkIn", None)
                fields.pop("checkOutDate", None)
            elif fields.get("kind") == "stay":
                if event.get("LOCATION"):
                    fields["location"] = str(event["LOCATION"])
                else:
                    fields.setdefault("location", summary)
                # Older TripPanel feeds also carry a checkout date without a checkout time.
                checkout = calendar_checkout(description)
                if end is None and checkout:
                    try:
                        fields["checkOutDate"] = store.checkout_date({"checkOutDate": checkout}, fields["date"])
                    except store.Problem:
                        pass  # Keep the original text for review if its optional date is invalid.
            elif event.get("LOCATION"):
                fields.setdefault("location", str(event["LOCATION"]))
            if event.get("URL"):
                fields["url"] = str(event["URL"])
            if uid.lower().endswith("@tripit.com"):
                tripit_lodging(fields, summary, description, str(event.get("LOCATION", "")))
            yield label, (uid, original, fields, hashlib.sha256(original.encode()).hexdigest()), None
        except (AttributeError, KeyError, TypeError, ValueError, OverflowError):
            yield label, None, i18n.mark("Comprueba el UID, las fechas y la zona horaria IANA del evento.")


def tripit_stays(entries):
    groups = {}
    departures = set()
    uid_count = Counter(entry[0] for _, entry, _ in entries if entry)
    for index, (_, entry, _) in enumerate(entries):
        part = entry[2].pop("_tripit_stay", None) if entry else None
        if part:
            direction, group = part
            if direction == "out":
                departures.add(index)
            if group:
                groups.setdefault(group, {"in": [], "out": []})[direction].append(index)

    paired = {}
    for group in groups.values():
        if len(group["in"]) != 1 or len(group["out"]) != 1:
            continue
        first, last = group["in"][0], group["out"][0]
        label, (uid, original, fields, fingerprint), _ = entries[first]
        _, (checkout_uid, checkout_text, checkout, checkout_hash), _ = entries[last]
        locators = {f["locator"].casefold() for f in (fields, checkout) if f.get("locator")}
        combined = original + "\r\n" + checkout_text
        if (uid_count[uid] != 1 or uid_count[checkout_uid] != 1 or checkout["date"] <= fields["date"] or len(locators) > 1
                or len(combined) > capture.MAX_TEXT):
            continue
        fields["checkOutDate"] = checkout["date"]
        if checkout.get("locator"):
            fields.setdefault("locator", checkout["locator"])
        entries[first] = label, (uid, combined, fields, hashlib.sha256(combined.encode()).hexdigest()), None
        entries[last] = None
        paired[uid] = (checkout_uid, fingerprint, checkout_hash)
    for index in departures:
        if entries[index] is not None:
            entries[index][1][2]["_tripit_checkout_only"] = True
    return [entry for entry in entries if entry is not None], paired


def migration_source(db, identity):
    return db.execute("""SELECT p.id,p.booking,m.fingerprint FROM pasted_sources p
                         JOIN migration_fields m ON m.source=p.id WHERE trip=? AND member=? AND sha=?""",
                      identity).fetchone()


def known_checkout(db, identity):
    return db.execute("""SELECT p.id,p.booking,s.checkout_hash AS fingerprint FROM tripit_stay_sources s
                         JOIN pasted_sources p ON p.id=s.source WHERE trip=? AND member=? AND checkout_sha=?""",
                      identity).fetchone()


def review_file(db, trip, member, data):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    fmt, text = data.get("format"), data.get("text")
    if fmt not in ("csv", "ics") or not isinstance(text, str) or not text.strip():
        raise store.Problem(400, "Selecciona un archivo CSV o ICS en UTF-8.")
    if len(text) > MAX_BYTES or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]", text) or len(text.encode()) > MAX_BYTES:
        raise store.Problem(400, "El archivo debe ser texto UTF-8 de hasta 512 KiB.")
    zone = ZoneInfo(db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0])
    db.commit()
    text = text.removeprefix("\ufeff")
    parsed = []
    for entry in (csv_entries(text, zone) if fmt == "csv" else ics_entries(text, zone)):
        if len(parsed) == MAX_ENTRIES:
            raise store.Problem(400, "Importa hasta 200 entradas por archivo.")
        parsed.append(entry)
    if not parsed:
        raise store.Problem(400, "El archivo no contiene reservas.")
    pairs = {}
    if fmt == "ics":
        parsed, pairs = tripit_stays(parsed)
    db.execute("BEGIN IMMEDIATE")
    member = store.get_member(db, trip, member["session"])
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    db.execute("DELETE FROM pasted_sources WHERE booking IS NULL AND created < unixepoch()-86400")
    receipt = []
    for label, entry, error in parsed:
        item = {"label": label}
        receipt.append(item)
        if error:
            item["error"] = error
            continue
        key, original, fields, fingerprint = entry
        detail = fields.pop("summary", "") or fields.get("location") or " → ".join(filter(None, (fields.get("from"), fields.get("to"))))
        item["label"] = " · ".join(filter(None, (label, fields.get("date", "")[:10], detail[:100])))
        try:
            url = store.booking_url(fields.get("url", ""))
        except store.Problem as exc:
            item["error"] = str(exc)
            continue
        if fmt == "ics" and key.startswith(trip + ".") and key.endswith("@trippanel"):
            booking = key[len(trip) + 1:-len("@trippanel")]
            record = db.execute("SELECT data,cancelled FROM booking_records WHERE trip=? AND id=?", (trip, booking)).fetchone()
            if record:
                if not record["cancelled"]:
                    item.update(state="existing", booking=booking)
                elif store.can_read(json.loads(record["data"]), member["id"]):
                    item.update(state="cancelled", booking=booking)
                else:
                    item.update(state="existing")
                continue
        digest = hashlib.sha256((fmt + "\0" + key).encode()).hexdigest()
        identity = (trip, member["id"], digest)
        row = migration_source(db, identity)
        if fields.pop("_tripit_checkout_only", False):
            known = row if row and row["booking"] else known_checkout(db, identity)
            if known:
                state = "saved" if known["booking"] else "pending"
                item.update(id=known["id"], booking=known["booking"], state=state if known["fingerprint"] == fingerprint else "changed")
            else:
                item["error"] = i18n.mark("Es una salida de hotel. Revisa la fecha en la entrada de la estancia.")
            continue
        pair = pairs.get(key)
        previous_checkout = None
        if pair:
            checkout_uid, arrival_hash, checkout_hash = pair
            checkout_sha = hashlib.sha256(("ics\0" + checkout_uid).encode()).hexdigest()
            checkout_identity = (trip, member["id"], checkout_sha)
            linked = known_checkout(db, checkout_identity)
            if linked and (not row or linked["id"] != row["id"]):
                item.update(id=linked["id"], booking=linked["booking"], state="changed")
                continue
            previous_checkout = migration_source(db, checkout_identity)
            if previous_checkout and (previous_checkout["booking"] or previous_checkout["fingerprint"] != checkout_hash):
                item.update(id=previous_checkout["id"], booking=previous_checkout["booking"], state="changed")
                if previous_checkout["booking"]:
                    item["error"] = i18n.mark("La salida ya está guardada como reserva. Revisa sus fechas en el viaje.")
                    if row and row["booking"]:
                        receipt.append({"label": detail, "id": row["id"], "booking": row["booking"], "state": "saved"})
                continue
            if row and not row["booking"] and row["fingerprint"] == arrival_hash:
                db.execute("UPDATE pasted_sources SET original=? WHERE id=?", (original, row["id"]))
                db.execute("UPDATE migration_fields SET fingerprint=? WHERE source=?", (fingerprint, row["id"]))
                row = migration_source(db, identity)
        if row:
            item.update(id=row["id"], booking=row["booking"], state="saved" if row["booking"] else "pending")
            if row["fingerprint"] != fingerprint:
                if not db.execute("SELECT 1 FROM tripit_stay_sources WHERE source=? AND arrival_hash=?",
                                  (row["id"], fingerprint)).fetchone():
                    item["state"] = "changed"
                continue
            if not row["booking"] and (fmt == "ics" or key.startswith("row:")):
                # Refresh suggestions for identical evidence previously reviewed by an older parser.
                suggestions = json.dumps(fields)
                db.execute("UPDATE migration_fields SET fields=?,label=? WHERE source=? AND fields<>?",
                           (suggestions, item["label"], row["id"], suggestions))
        else:
            source_id = store.key()
            db.execute("INSERT INTO pasted_sources(id,trip,member,sha,original,url) VALUES(?,?,?,?,?,?)",
                       (source_id, *identity, original, url))
            db.execute("INSERT INTO migration_fields(source,format,label,fields,fingerprint) VALUES(?,?,?,?,?)",
                       (source_id, fmt, item["label"], json.dumps(fields), fingerprint))
            item.update(id=source_id, state="new")
        if pair:
            db.execute("INSERT INTO tripit_stay_sources VALUES(?,?,?,?) ON CONFLICT(source) DO NOTHING",
                       (item["id"], checkout_sha, arrival_hash, checkout_hash))
            if previous_checkout:
                old_id = previous_checkout["id"]
                db.execute("INSERT INTO migration_draft_aliases VALUES(?,?)", (old_id, item["id"]))
                db.execute("DELETE FROM pasted_sources WHERE id=? AND booking IS NULL", (old_id,))
    return {"entries": receipt}
