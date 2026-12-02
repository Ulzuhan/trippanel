"""Pases del operador que cada viajero guarda para una reserva."""

import base64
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

from capture import MAX_FILE
import store

GOOGLE = re.compile(r"https://pay\.google\.com/gp/v/save/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
MAX_METADATA = 256 * 1024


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
    if member["id"] not in json.loads(store.booking_row(db, trip, booking)["data"]).get("travelers", []):
        raise store.Problem(404, "Cartera no disponible.")


def current(db, key):
    return db.execute("SELECT version,apple,google FROM booking_wallets WHERE trip=? AND booking=? AND principal=?",
                      key).fetchone() or {"version": 0, "apple": None, "google": None}


def status(row):
    return {"version": row["version"], "apple": bool(row["apple"]), "google": bool(row["google"])}


def read(db, trip, member, booking, item):
    assigned(db, trip, member, booking)
    row = current(db, (trip, booking, member["session"]))
    if not item:
        return status(row)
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
