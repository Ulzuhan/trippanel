"""Pases del operador que cada viajero guarda para una reserva."""

import base64
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
from tempfile import TemporaryDirectory
import zipfile
import zlib
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from capture import MAX_FILE
import store

GOOGLE = re.compile(r"https://pay\.google\.com/gp/v/save/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
MAX_METADATA = 256 * 1024
PASS_TIMES = ("originalDepartureDate", "currentDepartureDate", "originalArrivalDate", "currentArrivalDate",
              "originalBoardingDate", "currentBoardingDate")
PASS_TEXT = {"flightCode", "airlineCode", "departureAirportCode", "destinationAirportCode", "departureGate",
             "destinationGate", "departureTerminal", "destinationTerminal", "transitStatus", "transitStatusReason"}


def check_manifest_signature(signature, manifest):
    # Verify the detached signature over the original bytes. Apple Wallet checks
    # the signer's chain and pass entitlement when the traveller opens the pass.
    with TemporaryDirectory() as directory:
        path = Path(directory) / "manifest"
        path.write_bytes(manifest)
        try:
            result = subprocess.run(
                ["openssl", "smime", "-verify", "-binary", "-inform", "DER", "-noverify",
                 "-content", str(path), "-out", os.devnull], input=signature,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5,
            )
        except (FileNotFoundError, subprocess.TimeoutExpired):
            raise store.Problem(503, "No se ha podido comprobar la firma. Inténtalo más tarde.")
        if result.returncode:
            raise ValueError("signature")


def object_pairs(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate key")
    return obj


def check_archive(raw):
    # Bound the central directory before ZipFile allocates member objects.
    end = raw.rfind(b"PK\x05\x06", max(0, len(raw) - 65557))
    if end < 0 or end + 22 > len(raw):
        raise ValueError("directory")
    disk, first, count, total, size, offset, comment = struct.unpack_from("<4H2IH", raw, end + 4)
    if (disk or first or count != total or not 3 <= total <= 256 or size > MAX_METADATA
            or offset + size != end or end + 22 + comment != len(raw)):
        raise ValueError("directory")

    with zipfile.ZipFile(io.BytesIO(raw)) as package:
        files = {entry.filename: entry for entry in package.infolist() if not entry.is_dir()}
        names = package.namelist()
        if (len(names) != total or len(set(names)) != total
                or not {"pass.json", "manifest.json", "signature"} <= files.keys()
                or sum(entry.file_size for entry in files.values()) > 16 * 1024 * 1024
                or any(files[name].file_size > MAX_METADATA for name in ("pass.json", "manifest.json", "signature"))):
            raise ValueError("entries")
        for entry in package.infolist():
            if (entry.flag_bits & 1 or entry.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
                    or "\\" in entry.orig_filename or "\x00" in entry.orig_filename
                    or any(part in ("", ".", "..") for part in entry.filename.rstrip("/").split("/"))):
                raise ValueError("member")
        manifest = package.read("manifest.json")
        hashes = json.loads(manifest, object_pairs_hook=object_pairs)
        if not isinstance(hashes, dict) or hashes.keys() != files.keys() - {"manifest.json", "signature"}:
            raise ValueError("manifest")
        for name, expected in hashes.items():
            # The Apple Wallet manifest format specifies SHA-1 for each member.
            digest = hashlib.sha1(usedforsecurity=False)
            with package.open(name) as member:
                for block in iter(lambda: member.read(64 * 1024), b""):
                    digest.update(block)
            if digest.hexdigest() != expected:
                raise ValueError("hash")
        info = json.loads(package.read("pass.json"), object_pairs_hook=object_pairs)
        if (not isinstance(info, dict) or type(info.get("formatVersion")) != int or info["formatVersion"] != 1
                or not all(isinstance(info.get(k), str) and info[k] for k in
                           ("passTypeIdentifier", "serialNumber", "teamIdentifier", "organizationName", "description"))):
            raise ValueError("pass")
        check_manifest_signature(package.read("signature"), manifest)


def apple_bytes(encoded):
    if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_FILE + 2) // 3):
        raise store.Problem(400, "Selecciona un pase .pkpass de hasta 4 MiB.")
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > MAX_FILE:
            raise ValueError("size")
        check_archive(raw)
    except (ValueError, RecursionError, EOFError, zipfile.BadZipFile, zlib.error, NotImplementedError):
        raise store.Problem(400, "Comprueba que el archivo sea el pase .pkpass original y esté íntegro.")
    return raw


def assigned(db, trip, member, booking):
    data = json.loads(store.booking_row(db, trip, booking)["data"])
    if member["id"] not in data.get("travelers", []):
        raise store.Problem(404, "Cartera no disponible.")
    return data


class PassStream:
    """Expone el BLOB SQLite a ZipFile sin cargar todos los archivos del pase."""

    def __init__(self, blob):
        self.read = blob.read
        self.seek = blob.seek
        self.tell = blob.tell

    def seekable(self):
        return True


def boarding_tags(info, boarding):
    groups = [info.get("semantics")]
    for name in ("headerFields", "primaryFields", "secondaryFields", "auxiliaryFields", "backFields"):
        fields = boarding.get(name)
        if isinstance(fields, list):
            groups.extend(field.get("semantics") for field in fields if isinstance(field, dict))
    tags, conflicts, references = {}, set(), set()
    for group in groups:
        if not isinstance(group, dict):
            continue
        for key, value in group.items():
            if key == "confirmationNumber" and isinstance(value, str) and 0 < len(value) <= 160:
                if value.strip():
                    references.add(value.strip().upper())
                continue
            if key == "flightNumber" and type(value) is int and 0 < value <= 9999:
                value = str(value)
            elif key not in PASS_TEXT and key not in PASS_TIMES:
                continue
            if not isinstance(value, str) or not 0 < len(value) <= 160 or not value.isprintable():
                continue
            value = value.strip()
            if value:
                if key in tags and value != tags[key]:
                    conflicts.add(key)
                tags[key] = value
    if conflicts & {"flightCode", "airlineCode", "flightNumber"}:
        conflicts.update(("flightCode", "airlineCode", "flightNumber"))
    return {key: value for key, value in tags.items() if key not in conflicts}, references


def airport_code(place):
    place = place.strip().upper()
    if re.fullmatch("[A-Z]{3}", place):
        return place
    match = re.search(r"\(([A-Z]{3})\)$|\[([A-Z]{3})\]$", place)
    return (match[1] or match[2]) if match else None


def flight_identity(code):
    return code[:2], int(code[2:])


def boarding_match(booking, fields, original, zone, pass_refs, booking_refs):
    code = fields.get("flightCode")
    number = store.public_flight_number(booking)
    airports = [(airport_code(booking.get(place, "")), fields.get(tag)) for place, tag in
                (("from", "departureAirportCode"), ("to", "destinationAirportCode"))]
    if any(expected and actual and expected != actual for expected, actual in airports):
        return "different"
    if original and fields["originalDepartureDate"][:10] != booking["date"]:
        return "different"
    if number and code and flight_identity(number) != flight_identity(code):
        return "different"
    if not code or not original:
        return "unknown"
    if number:
        return "numberAndDate"
    private = booking.get("private", {})
    supplied_number = store.itinerary_flight_number(booking.get("flightNumber"), private.get("locator"), private.get("groupLocator"))
    if supplied_number or not booking.get("depart"):
        return "unknown"
    if original.replace(second=0, microsecond=0) != store.local_instant(booking["date"], booking["depart"], zone.key):
        return "unknown"
    if pass_refs and booking_refs:
        return "reservationAndDeparture" if pass_refs <= booking_refs else "unknown"
    if all(expected and expected == actual for expected, actual in airports):
        return "routeAndDeparture"
    return "unknown"


def boarding_details(info, booking, zone):
    if info.get("voided") is True:
        return {"state": "voided"}
    boarding = info.get("boardingPass")
    if not isinstance(boarding, dict) or boarding.get("transitType") != "PKTransitTypeAir":
        return {"state": "unavailable"}
    values, pass_refs = boarding_tags(info, boarding)
    code = store.public_flight_number({"flightNumber": values.pop("flightCode", "")})
    airline = values.pop("airlineCode", "")
    number = values.pop("flightNumber", "")
    split_code = store.public_flight_number({"flightNumber": airline + number}) if airline and number else None
    if code and split_code and flight_identity(code) != flight_identity(split_code):
        code = None
    else:
        code = code or split_code
    private = booking.get("private", {})
    booking_refs = {s.strip().upper() for s in (private.get("locator"), private.get("groupLocator")) if s and s.strip()}
    if code:
        for ref in pass_refs | booking_refs:
            compact = re.sub(r"[\s-]", "", ref)
            private_number = store.public_flight_number({"flightNumber": compact})
            if private_number and flight_identity(private_number) == flight_identity(code):
                code = None
                break
    if code:
        values["flightCode"] = code
    for key in ("departureAirportCode", "destinationAirportCode"):
        if key in values:
            airport = values.pop(key).upper()
            if re.fullmatch("[A-Z]{3}", airport):
                values[key] = airport
    instants = {}
    for key in PASS_TIMES:
        stamp = values.pop(key, None)
        if stamp:
            try:
                moment = datetime.fromisoformat(stamp)
                if moment.tzinfo is not None:
                    values[key] = moment.astimezone(zone).isoformat(timespec="minutes")
                    instants[key] = moment.astimezone(timezone.utc)
            except (ValueError, OverflowError):
                continue
    if not values:
        return {"state": "unavailable"}
    match = boarding_match(booking, values, instants.get("originalDepartureDate"), zone, pass_refs, booking_refs)
    result = {"state": "available", "match": match, "timezone": zone.key, "fields": values}
    if match in ("numberAndDate", "reservationAndDeparture", "routeAndDeparture") and booking.get("departureTimezone"):
        try:
            origin = ZoneInfo(booking["departureTimezone"])
            result["originDay"] = instants["originalDepartureDate"].astimezone(origin).date().isoformat()
        except (ValueError, OverflowError, ZoneInfoNotFoundError):
            pass
    if "currentDepartureDate" in instants and "originalDepartureDate" in instants:
        diff = instants["currentDepartureDate"] - instants["originalDepartureDate"]
        result["departureChangeMinutes"] = int(diff.total_seconds() / 60)
    return result


def read_boarding(db, trip, digest, booking):
    file = db.execute("SELECT rowid FROM wallet_files WHERE sha=?", (digest,)).fetchone()
    if file is None:
        raise store.Problem(404, "Pase no disponible.")
    zone = ZoneInfo(db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0])
    try:
        with db.blobopen("wallet_files", "content", file[0], readonly=True) as blob, zipfile.ZipFile(PassStream(blob)) as package:
            descriptor = package.getinfo("pass.json")
            if descriptor.file_size > MAX_METADATA:
                raise ValueError("size")
            info = json.loads(package.read(descriptor), object_pairs_hook=object_pairs)
            if not isinstance(info, dict):
                raise ValueError("pass")
    except (KeyError, ValueError, RecursionError, EOFError, zipfile.BadZipFile, zlib.error):
        raise store.Problem(422, "No se han podido leer los datos del pase guardado.")
    return boarding_details(info, booking, zone)


def current(db, key):
    return db.execute("SELECT version,apple,google FROM booking_wallets WHERE trip=? AND booking=? AND principal=?",
                      key).fetchone() or {"version": 0, "apple": None, "google": None}


def status(row):
    return {"version": row["version"], "apple": bool(row["apple"]), "google": bool(row["google"])}


def read(db, trip, member, booking, item):
    data = assigned(db, trip, member, booking)
    row = current(db, (trip, booking, member["session"]))
    if not item:
        return status(row)
    if item == ["boarding"] and row["apple"] and data["kind"] == "flight":
        return read_boarding(db, trip, row["apple"], data)
    if item == ["apple.pkpass"] and row["apple"]:
        content = db.execute("SELECT content FROM wallet_files WHERE sha=?", (row["apple"],)).fetchone()[0]
        return content, "application/vnd.apple.pkpass", "pase.pkpass"
    if item == ["google"] and row["google"]:
        return {"url": row["google"]}
    raise store.Problem(404, "Pase no disponible.")


def save(db, trip, member, booking, data, session):
    assigned(db, trip, member, booking)
    version = data.get("version")
    kind = data.get("kind")
    if type(version) != int or version < 0 or kind not in ("apple", "google") or set(data) != {"version", "kind", "value"}:
        raise store.Problem(400, "Comprueba el tipo y la versión de la cartera.")
    value = data["value"]  # null removes only this format.
    raw = None
    if value is not None and kind == "apple":
        db.commit()
        raw = apple_bytes(value)
        value = hashlib.sha256(raw).hexdigest()
        db.execute("BEGIN IMMEDIATE")
        member = store.get_member(db, trip, session(db))
        assigned(db, trip, member, booking)
    elif value is not None and (not isinstance(value, str) or len(value) > 32768 or not GOOGLE.fullmatch(value)):
        raise store.Problem(400, "Pega el enlace original de Google Wallet de pay.google.com.")
    key = (trip, booking, member["session"])
    row = current(db, key)
    if row[kind] == value:
        return status(row)
    if version != row["version"]:
        raise store.Problem(409, "Tu cartera ha cambiado. Vuelve a abrirla antes de guardar.")
    if raw is not None:
        db.execute("INSERT OR IGNORE INTO wallet_files(sha,content) VALUES(?,?)", (value, raw))
    apple = value if kind == "apple" else row["apple"]
    google = value if kind == "google" else row["google"]
    db.execute("""INSERT INTO booking_wallets(trip,booking,principal,version,apple,google) VALUES(?,?,?,?,?,?)
                  ON CONFLICT(trip,booking,principal) DO UPDATE SET version=excluded.version,
                  apple=excluded.apple,google=excluded.google""", (*key, version + 1, apple, google))
    if kind == "apple" and row["apple"]:
        db.execute("DELETE FROM wallet_files WHERE sha=? AND NOT EXISTS (SELECT 1 FROM booking_wallets WHERE apple=?)",
                   (row["apple"], row["apple"]))
    return {"version": version + 1, "apple": bool(apple), "google": bool(google)}
