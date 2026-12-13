"""Extracción local de billetes y revisión previa a la creación de una reserva."""

import base64
import binascii
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

import reconciliation
import store
from document_work import document_slot

MAX_FILE = 4 * 1024 * 1024
MAX_TEXT = 24000
MAX_PAGES = 4
MAX_IMAGE_PIXELS = 24_000_000
OCR_PIXELS = 6_000_000
FORMATS = {"pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg"}


def decode(value):
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 4 * ((MAX_FILE + 2) // 3)
    ):
        raise store.Problem(400, "Selecciona un PDF, PNG o JPEG de hasta 4 MiB.")
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise store.Problem(400, "No se pudo leer el archivo.")
    return document_format(raw), raw


def document_format(raw):
    if len(raw) > MAX_FILE:
        raise store.Problem(413, "El documento supera los 4 MiB.")
    if raw.startswith(b"%PDF-"):
        return "pdf"
    if raw.startswith(b"\x89PNG\r\n\x1a\n") and raw[12:16] == b"IHDR":
        ext = "png"
    elif raw.startswith(b"\xff\xd8\xff"):
        ext = "jpg"
    else:
        raise store.Problem(415, "Selecciona un PDF, PNG o JPEG.")
    width, height = image_size(ext, raw)
    if not (width and height and width * height <= MAX_IMAGE_PIXELS):
        raise store.Problem(400, "La captura debe tener como máximo 24 megapíxeles.")
    return ext


def image_size(ext, raw):
    if ext == "png":
        return int.from_bytes(raw[16:20], "big"), int.from_bytes(raw[20:24], "big")
    return jpeg_size(raw)


def jpeg_size(raw):
    pos = 2
    while pos + 4 < len(raw) and raw[pos] == 0xFF:
        pos += 1
        if raw[pos] == 0xFF:
            continue
        marker = raw[pos]
        pos += 1
        size = int.from_bytes(raw[pos : pos + 2], "big")
        if size < 2 or pos + size > len(raw):
            break
        if marker in (0xC0, 0xC1, 0xC2) and size >= 8:
            return int.from_bytes(raw[pos + 5 : pos + 7], "big"), int.from_bytes(
                raw[pos + 3 : pos + 5], "big"
            )
        pos += size
    raise store.Problem(400, "No se pudo leer el tamaño del JPEG.")


def run(args, folder):
    try:
        subprocess.run(
            args,
            cwd=folder,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=20,
            check=True,
            env={**os.environ, "OMP_THREAD_LIMIT": "1"},
        )
    except FileNotFoundError:
        raise store.Problem(
            503, "La extracción necesita Poppler y Tesseract instalados en el servidor."
        )
    except subprocess.TimeoutExpired:
        raise store.Problem(
            422, "La lectura ha tardado demasiado. Prueba con una sola página."
        )
    except subprocess.CalledProcessError:
        raise store.Problem(
            422,
            "No se pudo leer el documento. Comprueba que se abre y que no está protegido con contraseña.",
        )


def read_text(path):
    with path.open("rb") as stream:
        return stream.read(MAX_TEXT * 4).decode("utf-8", errors="replace")[:MAX_TEXT]


def ocr(image, folder):
    run(
        [
            "tesseract",
            str(image),
            "ocr",
            "-l",
            os.getenv("TRIPPANEL_OCR_LANG", "eng"),
            "--psm",
            "6",
        ],
        folder,
    )
    return read_text(folder / "ocr.txt")


def image_for_ocr(ext, content, source):
    width, height = image_size(ext, content)
    if width * height <= OCR_PIXELS:
        return source
    try:
        from PIL import Image
    except ImportError as exc:
        raise store.Problem(503, "Instala Pillow en el servidor para leer capturas grandes.") from exc
    target = source.with_name("lectura.png")
    scale = (OCR_PIXELS / (width * height)) ** 0.5
    size = max(1, int(width * scale)), max(1, int(height * scale))
    try:
        with Image.open(source) as img:
            if img.size != (width, height):
                raise store.Problem(422, "No se pudo comprobar el tamaño de la captura.")
            if ext == "jpg":
                # Let the JPEG decoder discard unused resolution before allocating pixels.
                img.draft(img.mode, size)
            img.thumbnail(size, Image.Resampling.LANCZOS)
            if img.mode == "CMYK":
                img = img.convert("RGB")
            img.save(target, format="PNG", compress_level=1)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise store.Problem(422, "No se pudo leer la captura.") from exc
    return target


def extract(ext, content):
    with document_slot(429):
        with tempfile.TemporaryDirectory(prefix="trippanel-") as tmp:
            folder = Path(tmp)
            source = folder / ("original." + ext)
            source.write_bytes(content)
            if ext != "pdf":
                return ocr(image_for_ocr(ext, content, source), folder)
            run(
                [
                    "pdftotext",
                    "-layout",
                    "-enc",
                    "UTF-8",
                    "-f",
                    "1",
                    "-l",
                    str(MAX_PAGES),
                    str(source),
                    "text.txt",
                ],
                folder,
            )
            pages = read_text(folder / "text.txt").split("\f")
            if pages and not pages[-1].strip():
                pages.pop()
            if not pages:
                pages = [""]
            result = []
            for number, page in enumerate(pages[:MAX_PAGES], 1):
                if not page.strip():
                    run(
                        [
                            "pdftoppm",
                            "-f",
                            str(number),
                            "-l",
                            str(number),
                            "-singlefile",
                            "-scale-to",
                            "1800",
                            "-png",
                            str(source),
                            "page",
                        ],
                        folder,
                    )
                    page = ocr(folder / "page.png", folder)
                result.append(page)
            return "\n\n".join(result)[:MAX_TEXT]


TIME_LABELS = {
    "bagDropCloses": r"cierre de equipaje|bag(?:gage)? drop closes",
    "checkIn": r"check[ -]?in|hora de entrada",
    "depart": r"\bsalida\b|\bdeparture\b",
    "arrive": r"\bllegada\b|\barrival\b",
}
BOARDING_LABELS = {
    label.casefold(): key for points in store.BOARDING_POINTS.values()
    for key, spanish, english in points for label in (spanish, english)
}
BOARDING_LABELS.update(dict.fromkeys(("equipaje incluido", "franquicia de equipaje", "baggage allowance"), "baggageAllowance"))


def suggest(text, *, kind_hint=None):
    markers = list(re.finditer(r"^[ \t]*(?:tramo|leg|segmento?|etapa|stage)[ \t]+([0-9]{1,3})(?:[ \t]+(?:de|of)[ \t]+([0-9]{1,3}))?"
                               r"(?:[ \t]*[:–-][ \t]*|[ \t]*(?=\r?$))", text, re.I | re.M))
    if len(markers) == 1 and (int(markers[0][1]) != 1 or (markers[0][2] and int(markers[0][2]) > 1)):
        return {}
    if len(markers) < 2:
        return suggest_leg(text, kind_hint=kind_hint)
    if len(markers) > 200 or any(int(m[1]) != index or (m[2] and int(m[2]) != len(markers))
                                 for index, m in enumerate(markers, 1)):
        return {}  # Leave inconsistent numbering to the traveller reviewing the original.
    common = suggest_leg(text[:markers[0].start()])
    legs = []
    for marker, end in zip(markers, [m.start() for m in markers[1:]] + [len(text)]):
        stage = text[marker.end():end]
        leg = suggest_leg(stage, kind_hint=kind_hint)
        if common.get("kind") == "cruise" and not leg.get("kind"):
            leg = suggest_leg(stage, kind_hint="cruise")
        if leg.get("kind") == "cruise" and common.get("ship"):
            leg.setdefault("ship", common["ship"])
        legs.append(leg)
    first, *others = legs
    if common.get("locator") and first.get("locator") and common["locator"] != first["locator"]:
        first["commonLocator"] = common["locator"]
    for key in ("provider", "locator"):
        if common.get(key):
            first.setdefault(key, common[key])
    return {**first, "additionalLegs": others}


def suggest_leg(text, *, kind_hint=None):
    """Extrae únicamente sugerencias de los campos visibles. La persona confirma los viajeros."""
    fields = {}
    other_lines = []
    boarding = {}
    for raw in text.splitlines():
        line = raw.strip()
        heading, sep, value = line.partition(":")
        key = BOARDING_LABELS.get(heading.strip().casefold())
        if sep and key:
            boarding.setdefault(key, set()).add(value.strip())
        else:
            other_lines.append(raw)
    # Keep terminal and allowance text out of guesses about the service, provider or timetable.
    if boarding:
        text = "\n".join(other_lines)
    lines = [line.strip() for line in other_lines if line.strip()]
    label = re.match(r"^(?:reserva de |reserva en |confirmed )?(restaurant(?:e)?|table reservation|actividad|activity|guided tour)\b",
                     lines[0] if lines else "", re.IGNORECASE)
    rental = r"\b(coche de alquiler|alquiler de (?:coche|veh[ií]culo)|car rental|rental car|car hire)\b"
    if kind_hint:
        fields["kind"] = kind_hint
    elif label:
        fields["kind"] = "restaurant" if label[1].lower().startswith(("restaurant", "table")) else "activity"
    elif lines and re.search(rental, lines[0], re.I):
        fields["kind"] = "car"
    for kind, pattern in (
        ("flight", r"\b(vuelo|flight|boarding pass)\b"),
        ("cruise", r"\b(crucero|cruise)\b"),
        ("ferry", r"\b(ferry|ferri)\b"),
        ("train", r"\b(tren|train|rail ticket)\b"),
        ("stay", r"\b(hotel|alojamiento|estancia)\b"),
        ("transfer", r"\b(traslado|transfer)\b"),
        ("restaurant", r"\b(restaurant reservation|table reservation|reserva de restaurante)\b"),
        ("activity", r"\b(activity booking|guided tour|reserva de actividad)\b"),
        ("car", rental),
    ):
        if re.search(pattern, text, re.IGNORECASE):
            fields.setdefault("kind", kind)
            break
    if fields.get("kind") in store.BOARDING_POINTS:
        allowed = {"baggageAllowance", *(key for key, _, _ in store.BOARDING_POINTS[fields["kind"]])}
        for key in allowed & boarding.keys():
            if len(boarding[key]) == 1:
                value, = boarding[key]
                if 0 < len(value) <= 160:
                    fields[key] = value
    for name, pattern in (
        (
            "flightNumber",
            r"\b(?:vuelo|flight)(?:\s*(?:number|n[º°]))?\s*[:#]?\s*([A-Z0-9]{2,3}\s?\d{1,4}[A-Z]?)\b",
        ),
        (
            "locator",
            r"\b(?:localizador|PNR|booking (?:ref(?:erence)?|code)|confirmation code)\s*[:#]?\s*([\w-]{3,24})\b",
        ),
        ("provider", r"^(?:proveedor|provider|operador|carrier)\s*:\s*([^\n]+)"),
        ("location", r"^(?:hotel|alojamiento|property|location)\s*:\s*([^\n]+)"),
        ("from", r"^(?:origen|from)\s*:\s*([^\n]+)"),
        ("to", r"^(?:destino|to)\s*:\s*([^\n]+)"),
    ):
        match = re.search(pattern, text, re.IGNORECASE | re.MULTILINE)
        if match:
            fields[name] = match[1].strip()[:160]
    time_labels = TIME_LABELS
    if fields.get("kind") == "flight":
        # A dated bag-drop line can precede the departure on a ticket.
        # Do not use it as the flight date or silently discard its day.
        rest, deadlines = [], []
        for line in lines:
            label = re.match(r"(?:" + TIME_LABELS["bagDropCloses"] + r")\s*:\s*", line, re.I)
            if label and reconciliation.travel_date(line):
                value = line[label.end():]
                deadlines.append({} if reconciliation.RELATIVE_OR_ZONE.search(value)
                                 else reconciliation.scheduled_field("bagDropCloses", value))
            else:
                rest.append(line)
        if deadlines:
            if len(deadlines) == 1 and deadlines[0].get("bagDropDate") and deadlines[0].get("bagDropCloses"):
                fields.update(deadlines[0])
            lines = rest
            text = "\n".join(rest)
    if fields.get("kind") == "cruise":
        labels = {"barco": "ship", "ship": "ship", "camarote": "cabin", "cabin": "cabin",
                  "puerto de salida": "from", "departure port": "from", "puerto de llegada": "to", "arrival port": "to"}
        schedule_lines = []
        for line in lines:
            heading, sep, value = line.partition(":")
            key = labels.get(heading.strip().casefold())
            if sep and key:
                fields[key] = value.strip()[:160]
            elif sep and heading.strip().casefold() in ("fecha de llegada", "arrival date"):
                if re.fullmatch(r"20\d{2}-\d{2}-\d{2}", value.strip()):
                    fields["arriveDate"] = value.strip()
            else:
                schedule_lines.append(line)
        lines = schedule_lines
        text = "\n".join(lines)
    if fields.get("kind") == "car":
        labels = {
            "from": r"oficina de recogida|pickup location|pick-up location",
            "to": r"oficina de devoluci[oó]n|return location|drop[- ]?off location",
            "pickupInstructions": r"instrucciones de recogida|pick[- ]?up instructions",
            "returnInstructions": r"instrucciones de devoluci[oó]n|return instructions|drop[- ]?off instructions",
        }
        schedule_lines = []
        for line in lines:
            heading, sep, value = line.partition(":")
            key = next((key for key, pattern in labels.items() if re.fullmatch(pattern, heading.strip(), re.I)), None)
            if sep and key:
                fields[key] = value.strip()[:500 if key.endswith("Instructions") else 160]
            else:
                schedule_lines.append(line)
        lines = schedule_lines
        time_labels = {"depart": r"^(?:hora de recogida|recogida|pick[- ]?up(?: time)?)\s*:",
                       "arrive": r"^(?:hora de devoluci[oó]n|devoluci[oó]n|return(?: time)?|drop[- ]?off(?: time)?)\s*:"}
        end_line = r"^(?:fecha de devoluci[oó]n|devoluci[oó]n|return(?: date)?|drop[- ]?off(?: date)?)\s*:"
        for line in lines:
            if re.match(end_line, line, re.I):
                end_date = re.search(r"\b(20\d\d-\d\d-\d\d)\b", line)
                if end_date:
                    fields["arriveDate"] = end_date[1]
        text = "\n".join(line for line in lines if not re.match(end_line, line, re.I))
    if fields.get("kind") in store.VISITS:
        fields.pop("location", None)
        for key, labels in (("location", "restaurant(?:e)?|actividad|activity|guided tour|nombre|name"),
                            ("address", "dirección|direccion|address|meeting point|punto de encuentro|location"),
                            ("partySize", "comensales|plazas|party size|guests|participants"),
                            ("arriveDate", "fecha de fin|end date")):
            match = re.search(r"^(?:" + labels + r")[ \t]*:[ \t]*([^\r\n]+)", text, re.I | re.M)
            if match:
                value = match[1].strip()[:160]
                if key == "partySize":
                    if re.fullmatch(r"[1-9][0-9]{0,8}", value):
                        fields[key] = int(value)
                else:
                    fields[key] = value
        time_labels = {"depart": r"\b(?:inicio|start(?: time)?|hora de (?:inicio|la reserva)|reservation time)\b",
                       "arrive": r"\b(?:fin|end(?: time)?)\b"}
        # A dated end or a private address alone cannot establish the start date.
        lines = [line for line in lines if not re.match(
            r"^(?:fecha de fin|end date|direcci[oó]n|address|meeting point|punto de encuentro|location)[ \t]*:", line, re.I)]
        text = "\n".join(lines)
    if fields.get("kind") == "train":
        for name, label in (("trainNumber", r"n[uú]mero de tren|train number|tren|train"),
                            ("platform", r"and[eé]n(?: de salida)?|(?:departure )?platform"),
                            ("seat", r"asiento|coche y asiento|seat|coach and seat")):
            match = re.search(r"^(?:" + label + r")[ \t]*:[ \t]*([^\r\n]+)", text, re.IGNORECASE | re.MULTILINE)
            if match:
                fields[name] = match[1].strip()[:160]
        if "trainNumber" not in fields:
            service = re.search(r"\b(?i:tren|train)[ \t]+((?:[A-Z]{1,5}[- ]?)?\d{1,6}[A-Z]?)\b", text)
            if service:
                fields["trainNumber"] = service[1]
    for i, line in enumerate(lines):
        if re.fullmatch(
            r"(?:billete de (?:vuelo|ferry|tren)|(?:flight|ferry|train|rail) ticket)",
            line,
            re.IGNORECASE,
        ) and i + 1 < len(lines) and ":" not in lines[i + 1]:
            fields.setdefault("provider", lines[i + 1][:160])
        if i and not any(char.isdigit() for char in line) and len(line) < 130:
            pair = re.fullmatch(
                r"([\w .’'()-]+?)\s+(?:→|/|->|–)\s+([\w .’'()-]+)", line
            )
            if pair:
                fields.setdefault("from", pair[1].strip())
                fields.setdefault("to", pair[2].strip())
        positions = sorted(
            (m.start(), name)
            for name, p in time_labels.items()
            if (m := re.search(p, line, re.IGNORECASE))
        )
        if positions:
            times = reconciliation.times_in(line)
            if not times and i + 1 < len(lines):
                next_line = lines[i + 1]
                if not any(re.search(label, next_line, re.IGNORECASE) for label in time_labels.values()):
                    times = reconciliation.times_in(next_line)
            if len(times) == len(positions):
                for (_, name), hour in zip(positions, times):
                    if hour is not None:
                        fields.setdefault(name, hour)
    day = reconciliation.travel_date(text)
    if day:
        fields["date"] = day
    return fields


def draft_view(row):
    return {
        "id": row["id"],
        "booking": row["booking"],
        "format": row["ext"],
        "fields": json.loads(row["fields"]),
        "text": row["evidence"],
    }


def preview(db, trip, member, value):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    return preview_bytes(db, trip, member, *decode(value))


def preview_bytes(db, trip, member, ext, raw):
    sha = hashlib.sha256(raw).hexdigest()
    identity = (trip, member["id"], sha)
    query = """SELECT id,booking,ext,fields,evidence FROM imports WHERE trip=? AND member=? AND sha=?
               AND (booking IS NOT NULL OR created >= unixepoch()-86400)"""
    row = db.execute(query, identity).fetchone()
    if row:
        return draft_view(row)
    # OCR can be slow. Release the transaction before starting external tools.
    db.commit()
    text = extract(ext, raw)
    fields = suggest(text)
    db.execute("BEGIN IMMEDIATE")
    member = store.get_member(db, trip, member["session"])
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    db.execute(
        "DELETE FROM imports WHERE booking IS NULL AND created < unixepoch()-86400"
    )
    db.execute(
        """INSERT INTO imports(id,trip,member,sha,ext,content,evidence,fields)
                  VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(trip,member,sha) DO NOTHING""",
        (store.key(), *identity, ext, raw, text, json.dumps(fields)),
    )
    return draft_view(db.execute(query, identity).fetchone())


def get_draft(db, trip, member, draft_id):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    row = db.execute(
        """SELECT * FROM imports WHERE trip=? AND member=? AND id=?
                         AND (booking IS NOT NULL OR created >= unixepoch()-86400)""",
        (trip, member["id"], draft_id),
    ).fetchone()
    if not row:
        raise store.Problem(404, "Importación no disponible.")
    return row


def confirm(db, trip, member, row, data):
    if row["booking"]:
        return row["booking"]
    ext = row["ext"]
    booking = store.new_booking(
        db,
        trip,
        member,
        data,
        source="pdf" if ext == "pdf" else "image",
        attachment=("billete." + ext, row["content"]),
    )
    db.execute(
        "UPDATE imports SET booking=?,content=NULL,evidence='',fields='{}' WHERE id=?",
        (booking, row["id"]),
    )
    return booking


def pasted_view(row):
    if row["suggestions"] is None:
        lines = [line for line in row["original"].splitlines() if not re.match(r"^https?://", line.strip(), re.I)]
        fields = suggest("\n".join(lines))
    else:
        fields = json.loads(row["suggestions"])
    if row["url"]:
        fields["url"] = row["url"]
    return {
        "id": row["id"], "channel": "paste", "format": row["format"] or "paste", "booking": row["booking"],
        "text": row["original"], "url": row["url"], "fields": fields,
    }


def pasted_draft(db, trip, member, draft_id):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    row = db.execute(
        """SELECT p.id,p.booking,coalesce(t.original,p.original) AS original,coalesce(t.url,p.url) AS url,
                  m.format,m.fields AS suggestions FROM pasted_sources p
           LEFT JOIN multileg_paste_text t ON t.source=p.id
           LEFT JOIN migration_fields m ON m.source=p.id WHERE trip=? AND member=?
           AND p.id=coalesce((SELECT source FROM migration_draft_aliases WHERE id=?),?)
           AND (booking IS NOT NULL OR created >= unixepoch()-86400)""",
        (trip, member["id"], draft_id, draft_id),
    ).fetchone()
    if not row:
        raise store.Problem(404, "Importación no disponible.")
    return row


def paste(db, trip, member, data):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    text = data.get("text", "")
    if (not isinstance(text, str) or len(text) > MAX_TEXT
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]", text)):
        raise store.Problem(400, "Introduce un texto de hasta 24.000 caracteres.")
    original = text
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    url = store.booking_url(data.get("url", ""))
    if not url:
        urls = {line.strip() for line in text.splitlines() if re.fullmatch(r"https?://\S+", line.strip(), re.I)}
        if len(urls) == 1:
            url = store.booking_url(urls.pop())
    if text == url:
        text = ""
    if not (url or text):
        raise store.Problem(400, "Pega el texto de la reserva o su enlace.")
    sha = hashlib.sha256(json.dumps([text, url]).encode()).hexdigest()
    db.execute("DELETE FROM pasted_sources WHERE booking IS NULL AND created < unixepoch()-86400")
    identity = (trip, member["id"], sha)
    db.execute(
        """INSERT INTO pasted_sources(id,trip,member,sha,original,url) VALUES(?,?,?,?,?,?)
           ON CONFLICT(trip,member,sha) DO NOTHING""", (store.key(), *identity, original if text else "", url),
    )
    row = db.execute("SELECT id FROM pasted_sources WHERE trip=? AND member=? AND sha=?", identity).fetchone()
    return pasted_view(pasted_draft(db, trip, member, row["id"]))


def confirm_paste(db, trip, member, row, data):
    if row["booking"]:
        return row["booking"]
    fields = {"url": row["url"], **data}
    booking = store.new_booking(db, trip, member, fields, source=row["format"] or "paste")
    if data.get("additionalLegs"):
        # A previous version shares pasted_sources.original with everyone on the first leg.
        db.execute("INSERT INTO multileg_paste_text VALUES(?,?,?)", (row["id"], row["original"], row["url"]))
        db.execute("UPDATE pasted_sources SET original='',url='' WHERE id=?", (row["id"],))
    db.execute("UPDATE pasted_sources SET booking=? WHERE id=?", (booking, row["id"]))
    return booking


def pasted_evidence(db, trip, member, booking):
    record = json.loads(store.booking_row(db, trip, booking)["data"])
    if record.get("multiLeg") and record.get("contributor") != member["id"]:
        raise store.Problem(404, "Fuente no disponible.")
    if store.can_read(record, member["id"]):
        row = db.execute(
            """SELECT coalesce(t.original,p.original) AS text,coalesce(t.url,p.url) AS url FROM pasted_sources p
               LEFT JOIN multileg_paste_text t ON t.source=p.id WHERE trip=? AND booking=?""", (trip, booking),
        ).fetchone()
        if row:
            return dict(row)
    raise store.Problem(404, "Fuente no disponible.")
