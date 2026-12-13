"""Adjuntos de cada tramo, con destinatarios independientes de los datos del horario."""

import json
import re
import unicodedata

import capture
import store


def accessible_booking(db, trip, member, booking):
    row = store.booking_row(db, trip, booking)
    record = store.read_booking(row["data"])
    if not store.can_read(record, member["id"]):
        raise store.Problem(404, "Reserva no disponible.")
    return record, row["revision"]


def add_visible(db, trip, member, bookings):
    """Una consulta sin cargar los ficheros. El llamante ya ha filtrado por acceso y vigencia."""
    person = member["id"]
    for row in db.execute(
        """SELECT booking,id,owner,name,readers,version,revision,length(content) AS bytes
           FROM booking_documents WHERE trip=? ORDER BY rowid""", (trip,)
    ):
        booking = bookings.get(row["booking"])
        if not booking:
            continue
        readers = json.loads(row["readers"])
        if person != row["owner"] and person not in readers:
            continue
        info = {key: row[key] for key in ("id", "name", "bytes", "version")}
        info.update(mediaType=capture.FORMATS[row["name"].rsplit(".", 1)[-1]],
                    previous=booking["revision"] != row["revision"],
                    canReplace=person == row["owner"] and member["role"] != "viewer")
        if info["canReplace"]:
            info["travelers"] = [p for p in readers if p in booking["travelers"]]
        booking.setdefault("private", {}).setdefault("documents", []).append(info)


def own(db, trip, member, booking):
    """El asistente puede sustituir sus aportaciones sin recibir contenido ni nombres privados."""
    booking = store.field({"booking": booking}, "booking", required=True)
    record, _ = accessible_booking(db, trip, member, booking)
    documents = []
    if (record.get("contributor") == member["id"] and not record.get("multiLeg")
            and record.get("private", {}).get("attachment")):
        documents.append({"id": booking, "version": 1})
    documents.extend(dict(r) for r in db.execute(
        """SELECT id,version FROM booking_documents WHERE trip=? AND booking=? AND owner=? ORDER BY rowid""",
        (trip, booking, member["id"])))
    return {"documents": documents}


def read(db, trip, member, document):
    # Comprobar también la reserva en cada descarga. Un enlace copiado no concede acceso.
    row = db.execute(
        "SELECT booking,owner,readers FROM booking_documents WHERE trip=? AND id=?", (trip, document)
    ).fetchone()
    if not row or (member["id"] != row["owner"] and member["id"] not in json.loads(row["readers"])):
        raise store.Problem(404, "Billete no disponible.")
    accessible_booking(db, trip, member, row["booking"])
    return db.execute(
        "SELECT name,content FROM booking_documents WHERE trip=? AND id=?", (trip, document)
    ).fetchone()


def put(db, trip, member, data):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")
    person = member["id"]
    booking = store.field(data, "booking", required=True)
    record, revision = accessible_booking(db, trip, member, booking)
    request = store.field(data, "requestId", required=True)
    if not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,120}", request):
        raise store.Problem(400, "Identificador de solicitud no válido.")
    # Mismo recibo en web y MCP incluso si se pierde la respuesta tras una sustitución.
    sha = store.digest(json.dumps(data, sort_keys=True, separators=(",", ":")))
    saved = db.execute(
        "SELECT sha,document,version FROM booking_document_requests WHERE trip=? AND member=? AND request=?",
        (trip, person, request),
    ).fetchone()
    if saved:
        if saved["sha"] != sha:
            raise store.Problem(409, "El requestId ya corresponde a otros datos.")
        return {"id": saved["document"], "version": saved["version"]}

    travelers = data.get("travelers")
    if not isinstance(travelers, list) or not all(isinstance(p, str) and p in record["travelers"] for p in travelers):
        raise store.Problem(400, "Solo puedes compartir el documento con viajeros de esta reserva.")
    readers = json.dumps(list(dict.fromkeys(p for p in travelers if p != person)))
    replace = store.field(data, "replace")
    version = data.get("version", 0)
    if type(version) is not int or not 0 <= version < 2**53 or bool(replace) != bool(version):
        raise store.Problem(400, "Indica la versión del documento que quieres sustituir.")
    legacy = replace == booking
    if legacy:
        # No desvincular nunca un original común a otros tramos.
        if record.get("multiLeg") or record.get("contributor") != person:
            raise store.Problem(404, "Billete no disponible.")
        if version != 1 or not record.get("private", {}).get("attachment"):
            raise store.Problem(409, "El documento ha cambiado. Abre la reserva de nuevo.")
    elif replace:
        current = db.execute(
            "SELECT version FROM booking_documents WHERE trip=? AND booking=? AND owner=? AND id=?",
            (trip, booking, person, replace),
        ).fetchone()
        if not current:
            raise store.Problem(404, "Billete no disponible.")
        if current["version"] != version:
            raise store.Problem(409, "El documento ha cambiado. Abre la reserva de nuevo.")
    if not replace or legacy:
        count = db.execute(
            "SELECT count(*) FROM booking_documents WHERE trip=? AND booking=? AND owner=?", (trip, booking, person)
        ).fetchone()[0]
        if count >= 10:
            raise store.Problem(409, "Ya has añadido 10 documentos a este tramo. Sustituye uno para continuar.")

    ext, raw = capture.decode(data.get("file"))
    name = store.field(data, "name", limit=120, required=True)
    stem, _, suffix = name.rpartition(".")
    if (not stem.strip(" .") or any(ch in "/\\" or unicodedata.category(ch).startswith("C") for ch in name)
            or suffix.lower() not in ({"jpg", "jpeg"} if ext == "jpg" else {ext})):
        raise store.Problem(400, "Comprueba el nombre y la extensión del archivo PDF, PNG o JPEG.")
    name = stem + "." + ext
    if legacy:
        db.execute("DELETE FROM documents WHERE trip=? AND booking=?", (trip, booking))
        db.execute("UPDATE booking_records SET data=json_remove(data,'$.private.attachment') WHERE trip=? AND id=?",
                   (trip, booking))
    if not replace or legacy:
        document = "doc." + store.key()
        db.execute("INSERT INTO booking_documents VALUES(?,?,?,?,?,?,?,?,?)",
                   (trip, booking, document, person, name, raw, readers, 1, revision))
        version = 1
    else:
        document = replace
        db.execute("""UPDATE booking_documents SET content=?,name=?,readers=?,revision=?,version=version+1
                      WHERE trip=? AND id=?""", (raw, name, readers, revision, trip, document))
        version += 1
    db.execute("INSERT INTO booking_document_requests VALUES(?,?,?,?,?,?)",
               (trip, person, request, sha, document, version))
    return {"id": document, "version": version}
