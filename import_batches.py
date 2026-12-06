"""Recibos privados para preparar varios archivos de un viaje, uno por petición."""

import base64
import binascii
import hashlib
import json
import re
from threading import BoundedSemaphore

import capture
import i18n
import inbound
import migration
import store

LIMIT = 50
# Reserve capacity before the HTTP handler buffers a base64 request.
UPLOAD_SLOTS = BoundedSemaphore(2)
EXTENSIONS = {"csv", "ics", "eml", "pdf", "png", "jpg", "jpeg"}
FILE_COLUMNS = """slot,name,size,sha,entries,issues,error,retryable,
    CASE WHEN receipt IS NOT NULL THEN 'ready' WHEN error<>'' THEN 'error' ELSE 'waiting' END AS state"""


def page_number(query):
    if not query:
        return 1
    match = re.fullmatch(r"page=([1-9][0-9]{0,7})", query)
    if not match:
        raise store.Problem(400, "Página no válida.")
    return int(match[1])


def owned(db, trip, member, batch):
    row = db.execute("""SELECT id,created FROM import_batches WHERE trip=? AND member=?
                        AND id=? AND created>=unixepoch()-86400""", (trip, member["id"], batch)).fetchone()
    if not row:
        raise store.Problem(404, "Lote no disponible.")
    return row


def manifest(db, batch):
    files = db.execute(f"SELECT {FILE_COLUMNS} FROM import_batch_files WHERE batch=? ORDER BY slot", (batch["id"],))
    return {**dict(batch), "files": list(map(dict, files))}


def create(db, trip, member, files):
    if not isinstance(files, list) or not 1 <= len(files) <= LIMIT:
        raise store.Problem(400, "Selecciona entre uno y 50 archivos.")
    descriptions = []
    for f in files:
        if not isinstance(f, dict):
            raise store.Problem(400, "Archivo de lote no válido.")
        name, size, sha = f.get("name"), f.get("size"), f.get("sha")
        if (not isinstance(name, str) or not 1 <= len(name) <= 255 or re.search(r"[\\/\x00-\x1f\x7f\ud800-\udfff]", name)
                or "." not in name or name.rsplit(".", 1)[1].lower() not in EXTENSIONS
                or not isinstance(sha, str) or not re.fullmatch(r"[a-f0-9]{64}", sha)):
            raise store.Problem(400, "Comprueba el nombre, el formato y la huella del archivo.")
        maximum = migration.MAX_BYTES if name.lower().endswith((".ics", ".csv")) else capture.MAX_FILE
        if type(size) is not int or not 0 < size <= maximum:
            raise store.Problem(400, "Comprueba el tamaño de los archivos del lote.")
        descriptions.append((name, size, sha))
    digest = hashlib.sha256(json.dumps(sorted(descriptions)).encode()).hexdigest()
    db.execute("DELETE FROM import_batches WHERE created<unixepoch()-86400")
    existing = db.execute("SELECT id,created FROM import_batches WHERE trip=? AND member=? AND digest=?",
                          (trip, member["id"], digest)).fetchone()
    if existing:
        return manifest(db, existing)
    batch = store.key()
    db.execute("INSERT INTO import_batches(id,trip,member,digest) VALUES(?,?,?,?)", (batch, trip, member["id"], digest))
    db.executemany("INSERT INTO import_batch_files(batch,slot,name,size,sha) VALUES(?,?,?,?,?)",
                   ((batch, i, *desc) for i, desc in enumerate(descriptions)))
    return manifest(db, owned(db, trip, member, batch))


def recent(db, trip, member, page):
    rows = db.execute("""SELECT b.id,b.created,count(*) AS files,count(f.receipt) AS ready,
        min(CASE WHEN f.slot=0 THEN f.name END) AS firstName FROM import_batches b
        JOIN import_batch_files f ON f.batch=b.id WHERE b.trip=? AND b.member=? AND b.created>=unixepoch()-86400
        GROUP BY b.id ORDER BY b.created DESC,b.rowid DESC LIMIT 26 OFFSET ?""", (trip, member["id"], (page - 1) * 25))
    entries = list(map(dict, rows))
    return {"batches": entries[:25], "more": len(entries) > 25}


def read_entries(db, trip, member, file, receipt):
    entries = json.loads(receipt) if receipt else []
    ext = file["name"].rsplit(".", 1)[1].lower()
    ids = [item["id"] for item in entries if item.get("id")]
    if not ids or ext == "eml":
        return entries
    source = "pasted_sources" if ext in ("ics", "csv") else "imports"
    placeholders = ",".join("?" for _ in ids)
    rows = dict(db.execute(f"""SELECT id,booking FROM {source} WHERE trip=? AND member=? AND id IN ({placeholders})
                                AND (booking IS NOT NULL OR created>=unixepoch()-86400)""", (trip, member["id"], *ids)))
    if ext == "ics" and len(rows) < len(ids):
        rows.update(db.execute(f"""SELECT a.id,p.booking FROM migration_draft_aliases a JOIN pasted_sources p ON p.id=a.source
            WHERE p.trip=? AND p.member=? AND a.id IN ({placeholders}) AND (p.booking IS NOT NULL OR p.created>=unixepoch()-86400)""",
            (trip, member["id"], *ids)))
    for item in entries:
        if item.get("id"):
            if item["id"] not in rows:
                item.update(state="unavailable", booking=None)
            else:
                item["booking"] = rows[item["id"]]
                if item["state"] != "changed":
                    item["state"] = "saved" if item["booking"] else "pending"
    return entries


def prepare(db, trip, member, ext, raw):
    if ext in ("csv", "ics"):
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise store.Problem(400, "El calendario o tabla debe estar en UTF-8.")
        return migration.review_file(db, trip, member, {"format": ext, "text": text})["entries"]
    if ext == "eml":
        r = inbound.receive(db, trip, member, raw)
        return [{"id": r["id"], "state": "mail", "label": r["subject"] or i18n.mark("Correo sin asunto")}]
    actual = capture.document_format(raw)
    if actual != ("jpg" if ext == "jpeg" else ext):
        raise store.Problem(415, "El contenido no coincide con la extensión del documento.")
    draft = capture.preview_bytes(db, trip, member, actual, raw)
    return [{"id": draft["id"], "state": "saved" if draft["booking"] else "pending", "booking": draft["booking"],
             "label": i18n.mark("Documento {format}").format(format=actual.upper())}]


def upload(db, trip, member, batch, file, data):
    key = (batch, file["slot"])
    if file["state"] == "waiting" or file["retryable"]:
        encoded = data.get("file")
        if not isinstance(encoded, str) or len(encoded) != 4 * ((file["size"] + 2) // 3):
            raise store.Problem(409, "Selecciona el mismo archivo que figura en el lote.")
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise store.Problem(400, "No se pudo leer el archivo.")
        if len(raw) != file["size"] or hashlib.sha256(raw).hexdigest() != file["sha"]:
            raise store.Problem(409, "El contenido ha cambiado. Crea un lote con el nuevo archivo.")
        try:
            entries = prepare(db, trip, member, file["name"].rsplit(".", 1)[1].lower(), raw)
        except store.Problem as exc:
            if exc.status not in (400, 413, 415, 422, 429, 503):
                raise
            # Parsers can release the transaction during OCR or calendar decoding.
            db.rollback()
            db.execute("BEGIN IMMEDIATE")
            member = store.get_member(db, trip, member["session"])
            inbound.writer(member)
            owned(db, trip, member, batch)
            db.execute("""UPDATE import_batch_files SET error=?,retryable=? WHERE batch=? AND slot=? AND receipt IS NULL""",
                       (str(exc), exc.status in (429, 503), *key))
        else:
            owned(db, trip, member, batch)
            db.execute("""UPDATE import_batch_files SET receipt=?,entries=?,issues=?,error='',retryable=0
                          WHERE batch=? AND slot=? AND receipt IS NULL""",
                       (json.dumps(entries), len(entries), sum("error" in e or e.get("state") == "changed" for e in entries), *key))
    return dict(db.execute(f"SELECT {FILE_COLUMNS} FROM import_batch_files WHERE batch=? AND slot=?", key).fetchone())


def route(db, trip, member, path, data, query):
    inbound.writer(member)
    if not path:
        return recent(db, trip, member, page_number(query)) if data is None else create(db, trip, member, data.get("files"))
    batch = owned(db, trip, member, path[0])
    if len(path) == 1 and data is None:
        return manifest(db, batch)
    if len(path) != 2 or not re.fullmatch(r"[0-9]{1,2}", path[1]):
        raise store.Problem(404, "Archivo del lote no disponible.")
    file = db.execute(f"SELECT {FILE_COLUMNS} FROM import_batch_files WHERE batch=? AND slot=?", (batch["id"], int(path[1]))).fetchone()
    if not file:
        raise store.Problem(404, "Archivo del lote no disponible.")
    if data is not None:
        return upload(db, trip, member, batch["id"], file, data)
    receipt = db.execute("SELECT receipt FROM import_batch_files WHERE batch=? AND slot=?", (batch["id"], file["slot"])).fetchone()[0]
    return {**dict(file), "items": read_entries(db, trip, member, file, receipt)}
