"""Entrada de correo por archivo .eml o por entrega local del MTA."""

import argparse
import base64
import binascii
import hashlib
import json
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path

import capture
import identity
import reconciliation
import store

ADDRESS = re.compile(
    r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+"
)
ALIAS = re.compile(r"tp-[0-9a-f]{40}@[a-z0-9.-]+", re.IGNORECASE)
FORMATS = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg"}
MAX_MAIL = 4 * 1024 * 1024
ALERT_STATES = {"precio": "price-alert", "asiento": "seat-alert"}
ALERT_PREFIX = re.compile(r"^(?:(?:fw|fwd|rv|re):\s*)*\[trippanel (precio|asiento)\]", re.ASCII | re.IGNORECASE)



class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.fragments = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"head", "script", "style"}:
            self.hidden += 1
        elif tag in {"br", "div", "p", "tr", "li"} and not self.hidden:
            self.fragments.append("\n")

    def handle_endtag(self, tag):
        if tag in {"head", "script", "style"} and self.hidden:
            self.hidden -= 1
        if tag in {"td", "th"} and not self.hidden:
            self.fragments.append(" ")

    def handle_data(self, text):
        if not self.hidden:
            self.fragments.append(text)


def content_text(part):
    if part is None:
        return ""
    payload = part.get_payload(decode=True) or b""
    try:
        text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
    except LookupError:
        text = payload.decode("utf-8", errors="replace")
    if part.get_content_type() == "text/html":
        parser = VisibleText()
        parser.feed(text)
        text = "".join(parser.fragments)
    return text


def clean(text, limit):
    return ALIAS.sub("[dirección de reenvío]", text).strip()[:limit]


def parse(raw):
    try:
        if not raw or len(raw) > MAX_MAIL:
            raise store.Problem(413, "El correo debe ocupar como máximo 4 MiB.")
        msg = BytesParser(policy=policy.default).parsebytes(raw)
        if not msg.keys():
            raise store.Problem(422, "Se necesita un mensaje de correo en formato EML.")
        # A forwarded message attached as message/rfc822 has its own headers, never transport verification.
        parts = list(msg.walk())
        if len(parts) > 100:
            raise store.Problem(422, "Demasiadas partes MIME.")
        forwarded = [p for p in parts if p.get_content_type() == "message/rfc822"]
        original = msg
        if len(forwarded) == 1 and isinstance(forwarded[0].get_payload(), list):
            original = forwarded[0].get_payload()[0]
        header = original.get("From")
        addresses = getattr(header, "addresses", ())
        sender = addresses[0].addr_spec.lower() if len(addresses) == 1 else ""
        sender = (
            sender if ADDRESS.fullmatch(sender) and not ALIAS.fullmatch(sender) else ""
        )
        subject = clean(str(original.get("Subject", "")), 240)
        full_body = content_text(original.get_body(preferencelist=("plain", "html")))
        body = clean(full_body, capture.MAX_TEXT)
        complete = (
            len(full_body.strip()) <= capture.MAX_TEXT
            and len(str(original.get("Subject", ""))) <= 240
        )
        plain_only = (
            original.get_content_type() == "text/plain"
            and len(parts) == 1
            and not msg.defects
            and len(msg.get_all("From", [])) == 1
            and len(msg.get_all("Subject", [])) == 1
        )
        files = []
        for part in original.walk():
            ext = FORMATS.get(part.get_content_type())
            if not ext or (
                part.get_content_disposition() == "inline" and not part.get_filename()
            ):
                continue
            content = part.get_payload(decode=True) or b""
            if not content:
                continue
            if len(files) >= 10:
                raise store.Problem(422, "Se admiten hasta diez billetes por correo.")
            actual, _ = capture.decode(base64.b64encode(content).decode())
            if actual != ext:
                raise store.Problem(
                    422, "El tipo del adjunto no coincide con su contenido."
                )
            name = clean(Path(part.get_filename() or "billete." + ext).name, 160)
            files.append((ext, name, hashlib.sha256(content).hexdigest(), content))
        if not body and not files:
            raise store.Problem(
                422, "El correo no contiene texto ni billetes compatibles."
            )
        marker = ALERT_PREFIX.match(str(msg.get("Subject", "")).strip()) or ALERT_PREFIX.match(subject)
        return {
            "alert": ALERT_STATES[marker[1].lower()] if marker else None,
            "sender": sender,
            "subject": subject,
            "body": body,
            "files": files,
            "complete": complete,
            "plain_only": plain_only,
            "full_hash": hashlib.sha256(full_body.strip().encode()).hexdigest(),
            "message_id": clean(str(original.get("Message-ID", "")), 300),
            "forwarded": bool(forwarded)
            or bool(re.match(r"^(?:fw|fwd|rv|re)\s*:", subject, re.IGNORECASE)),
        }
    except (ValueError, IndexError, AttributeError, RecursionError) as exc:
        raise store.Problem(422, "No se pudo leer el formato MIME del correo.") from exc


def domain():
    value = os.getenv("TRIPPANEL_MAIL_DOMAIN", "").strip().lower()
    return value if len(value) <= 180 and ADDRESS.fullmatch("viajes@" + value) else ""


def writer(member):
    if member["role"] == "viewer":
        raise store.Problem(403, "Necesitas permiso de aportación.")


def mailbox(db, trip, member):
    writer(member)
    row = db.execute(
        "SELECT address FROM mail_aliases WHERE trip=? AND member=?",
        (trip, member["id"]),
    ).fetchone()
    return {
        "available": bool(domain()),
        "address": row["address"]
        if row and row["address"].endswith("@" + domain())
        else None,
    }


def set_mailbox(db, trip, member, enabled):
    writer(member)
    db.execute(
        "DELETE FROM mail_aliases WHERE trip=? AND member=?", (trip, member["id"])
    )
    if enabled:
        if not domain():
            raise store.Problem(
                409, "El administrador aún debe configurar el dominio de recepción."
            )
        address = "tp-" + secrets.token_hex(20) + "@" + domain()
        db.execute(
            "INSERT INTO mail_aliases VALUES(?,?,?)", (trip, member["id"], address)
        )
    return mailbox(db, trip, member)


def rule(db, trip, member, booking_id, sender=None):
    booking = json.loads(store.booking_row(db, trip, booking_id)["data"])
    if member["role"] != "reviewer" or not store.can_read(booking, member["id"]):
        raise store.Problem(403, "Necesitas permiso de revisión sobre esta reserva.")
    if booking["kind"] != "flight":
        raise store.Problem(400, "Las reglas de reprogramación se aplican a vuelos.")
    key = (trip, member["id"], booking_id)
    if sender is not None:
        sender = sender.strip().lower()
        if sender and not ADDRESS.fullmatch(sender):
            raise store.Problem(400, "Indica una dirección de proveedor válida.")
        db.execute(
            "DELETE FROM mail_rules WHERE trip=? AND member=? AND booking=?", key
        )
        if sender:
            db.execute("INSERT INTO mail_rules VALUES(?,?,?,?)", (*key, sender))
    row = db.execute(
        "SELECT sender FROM mail_rules WHERE trip=? AND member=? AND booking=?", key
    ).fetchone()
    return {"sender": row[0] if row else ""}


def automatic_match(mail, booking, patch):
    # Only an explicit, complete before/after notice can bypass human review.
    previous = booking.get("depart")
    locator = booking.get("private", {}).get("locator")
    if (
        "depart" not in patch
        or patch.keys() - {"depart", "flightNumber", "bagDropCloses"}
        or not previous
        or not locator
        or mail["forwarded"]
        or not mail["complete"]
        or not mail["plain_only"]
        or mail["files"]
    ):
        return False
    if mail["subject"].casefold() != "reprogramación confirmada":
        return False
    entries = {}
    for line in mail["body"].splitlines():
        if not line.strip():
            continue
        label, sep, value = line.partition(":")
        label = label.strip().lower()
        if not sep or label in entries:
            return False
        entries[label] = value.strip()
    # Dates and old schedule anchor this notice to the reservation being changed.
    expected = {
        "localizador": locator,
        "fecha": booking["date"],
        "vuelo anterior": booking.get("flightNumber"),
        "salida anterior": previous,
        "nueva salida": patch["depart"],
    }
    if patch.get("flightNumber"):
        expected["nuevo vuelo"] = patch["flightNumber"]
    if patch.get("bagDropCloses"):
        expected["cierre de equipaje"] = patch["bagDropCloses"]
    return entries == expected


def receipt(db, trip, member, id):
    writer(member)
    row = db.execute(
        "SELECT * FROM mail_receipts WHERE trip=? AND member=? AND id=?",
        (trip, member["id"], id),
    ).fetchone()
    if not row:
        raise store.Problem(404, "Correo no disponible.")
    return row


def receipt_view(db, row):
    state = row["state"]
    if row["booking"] and not db.execute("SELECT 1 FROM bookings WHERE trip=? AND id=?",
                                         (row["trip"], row["booking"])).fetchone():
        state = "cancelled"
    elif state == "proposal":
        change = db.execute("SELECT status FROM changes WHERE trip=? AND id=?",
                            (row["trip"], row["change_id"])).fetchone()
        if change and change[0] in ("applied", "closed"):
            state = change[0]
    return {
        **{
            k: row[k]
            for k in (
                "id",
                "sender",
                "subject",
                "body",
                "received",
                "state",
                "booking",
                "change_id",
                "verified",
            )
        },
        "state": state,
        "files": [
            dict(r)
            for r in db.execute(
                "SELECT idx,ext,name FROM mail_files WHERE receipt=? ORDER BY idx",
                (row["id"],),
            )
        ],
    }


def record_change(db, trip, id, row, kind, subject, body, source, received, patch):
    # The mailbox owns the original. Other assigned travelers get only relevant schedule evidence.
    titles = {
        "proposal": "Reprogramación recibida",
        "duplicate": "Copia del billete recibida",
        "offer": "Oferta de cambio recibida",
        "conflict": "Horario por contrastar",
    }
    times = list(dict.fromkeys(t for t in reconciliation.times_in(subject + " " + body) if t is not None))
    excerpt = (
        "Horas que figuran en el correo: " + ", ".join(times) + "."
        if times
        else "La fuente no indica una hora inequívoca."
    )
    store.save_change(
        db, trip, id, row, kind, titles[kind], excerpt, source, received, patch
    )


def mail_change(db, trip, sha, booking):
    original = "mail-" + hashlib.sha256((sha + "|" + booking).encode()).hexdigest()
    row = db.execute("SELECT id,kind,status FROM changes WHERE trip=? AND id IN (?,?) ORDER BY id DESC LIMIT 1",
                     (trip, original, original + "-revised")).fetchone()
    if not row:
        return original, None
    return row["id"], "applied" if row["status"] == "applied" else row["kind"]


def reconcile_mail(db, trip, member, mail, sha, received, verified):
    conflict_id = bool(
        mail["message_id"]
        and db.execute(
            "SELECT 1 FROM mail_receipts WHERE trip=? AND member=? AND message_id=? AND sha<>?",
            (trip, member["id"], mail["message_id"], sha),
        ).fetchone()
    )
    all_rows = db.execute("SELECT * FROM bookings WHERE trip=?", (trip,)).fetchall()
    rows = [r for r in all_rows if store.can_read(json.loads(r["data"]), member["id"])]
    found = reconciliation.matches(all_rows, mail["subject"] + "\n" + mail["body"])
    accessible = {r["id"] for r in rows}
    docs = {f[2] for f in mail["files"]}
    exact = set()
    if docs:
        original = {}
        for r in all_rows:
            record = json.loads(r["data"])
            original[r["id"]] = record.get("private", {}).get("sharedTicket", {}).get("id", r["id"])
        matching_documents = set()
        for bid in {original[bid] for bid in accessible}:
            attached = db.execute(
                "SELECT content FROM documents WHERE trip=? AND booking=?",
                (trip, bid),
            ).fetchone()
            if attached and hashlib.sha256(attached[0]).hexdigest() in docs:
                matching_documents.add(bid)
        exact = {bid for bid, source in original.items() if source in matching_documents}
    candidates = reconciliation.identify_leg(all_rows, {r["id"] for r in found} | exact, mail["body"])
    booking_id = change_id = None
    unidentified = "review" if mail["complete"] and not conflict_id else "ambiguous"
    state = unidentified if len(candidates) <= 1 else "ambiguous"
    if candidates and not candidates <= accessible:
        # A personal inbox must not disclose another member's reservations or their existence.
        candidates.clear()
        state = unidentified
    if len(candidates) == 1:
        booking_id = candidates.pop()
        row = store.booking_row(db, trip, booking_id)
        booking = store.read_booking(row["data"])
        kind, patch = store.classify_notice(
            db, trip, booking, mail["subject"], mail["body"], booking_id in exact
        )
        if conflict_id or not mail["complete"]:
            kind, patch = "conflict", {}
        change_id, state = mail_change(db, trip, sha, booking_id)
        if state is None:
            state = kind
            source = (mail["sender"] or "Remitente desconocido") + (
                " · verificado" if verified else " · sin verificar"
            )
            record_change(
                db,
                trip,
                change_id,
                row,
                kind,
                mail["subject"] or "Correo recibido",
                mail["body"],
                source,
                received,
                patch,
            )
            if (
                kind == "proposal"
                and verified
                and member["role"] == "reviewer"
                and automatic_match(mail, booking, patch)
            ):
                authorized = (
                    rule(db, trip, member, booking_id)["sender"] == mail["sender"]
                )
                if authorized:
                    store.approve(db, trip, member, change_id)
                    state = "automatic"
    return state, booking_id, change_id


def receive(db, trip, member, raw, verified_sender="", *, alert=None):
    writer(member)
    if alert is not None and (not isinstance(alert, str) or alert not in ALERT_STATES.values()):
        raise store.Problem(400, "Elige una alerta de precio o de asiento.")
    mail = parse(raw)
    alert_state = alert or mail["alert"]
    canonical = [
        mail["sender"],
        mail["subject"],
        mail["full_hash"],
        sorted(f[2] for f in mail["files"]),
    ]
    sha = hashlib.sha256(json.dumps(canonical, ensure_ascii=False).encode()).hexdigest()
    old = db.execute(
        "SELECT * FROM mail_receipts WHERE trip=? AND member=? AND sha=?",
        (trip, member["id"], sha),
    ).fetchone()
    if old:
        if alert_state and old["state"] in ("review", "ambiguous"):
            db.execute("UPDATE mail_receipts SET state=? WHERE id=?", (alert_state, old["id"]))
            return receipt_view(db, receipt(db, trip, member, old["id"]))
        if alert and old["state"] not in (alert, "discarded"):
            raise store.Problem(409, "El correo ya se guardó con otra clasificación.")
        return receipt_view(db, old)
    id = store.key()
    received = store.now()
    verified = bool(
        verified_sender
        and not mail["forwarded"]
        and verified_sender.lower() == mail["sender"]
    )
    if alert_state:
        state, booking_id, change_id = alert_state, None, None
    else:
        state, booking_id, change_id = reconcile_mail(db, trip, member, mail, sha, received, verified)
    db.execute(
        "INSERT INTO mail_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            id,
            trip,
            member["id"],
            sha,
            mail["message_id"],
            mail["sender"],
            mail["subject"],
            mail["body"],
            int(verified),
            received,
            state,
            booking_id,
            change_id,
        ),
    )
    db.executemany(
        "INSERT INTO mail_files VALUES(?,?,?,?,?,?)",
        [(id, i, *file) for i, file in enumerate(mail["files"])],
    )
    return receipt_view(db, receipt(db, trip, member, id))


def upload(db, trip, member, file, *, alert=None):
    writer(member)
    if not isinstance(file, str) or len(file) > 4 * ((MAX_MAIL + 2) // 3):
        raise store.Problem(400, "Selecciona un correo EML de hasta 4 MiB.")
    try:
        raw = base64.b64decode(file, validate=True)
    except (binascii.Error, ValueError):
        raise store.Problem(400, "Archivo EML no válido.")
    return receive(db, trip, member, raw, alert=alert)


def inbox(db, trip, member):
    result = mailbox(db, trip, member)
    result["receipts"] = [
        dict(r)
        for r in db.execute(
            """SELECT m.id,m.subject,m.received,CASE
                   WHEN m.booking IS NOT NULL AND b.id IS NULL THEN 'cancelled'
                   WHEN m.state='proposal' AND c.status IN ('applied','closed') THEN c.status ELSE m.state END AS state
               FROM mail_receipts m LEFT JOIN changes c ON c.trip=m.trip AND c.id=m.change_id
               LEFT JOIN bookings b ON b.trip=m.trip AND b.id=m.booking
               WHERE m.trip=? AND m.member=? ORDER BY m.rowid DESC""",
            (trip, member["id"]),
        )
    ]
    return result


def discard(db, row):
    if row["state"] == "discarded":
        return {}
    if row["state"] not in ("review", "ambiguous") and row["state"] not in ALERT_STATES.values():
        raise store.Problem(409, "Este correo ya está clasificado.")
    db.execute("DELETE FROM mail_files WHERE receipt=?", (row["id"],))
    db.execute(
        "UPDATE mail_receipts SET state='discarded',body='',subject='',sender='',message_id='' WHERE id=?",
        (row["id"],),
    )
    return {}


def link(db, trip, member, mail, booking_id):
    if mail["state"] not in ("review", "ambiguous"):
        if mail["booking"] == booking_id and mail["change_id"]:
            return receipt_view(db, mail)
        raise store.Problem(409, "Este correo ya está clasificado.")
    row = store.booking_row(db, trip, booking_id)
    booking = store.read_booking(row["data"])
    if not store.can_read(booking, member["id"]):
        raise store.Problem(404, "Reserva no disponible.")
    kind, patch = store.classify_notice(db, trip, booking, mail["subject"], mail["body"])
    # Ambiguous evidence stays open for a reviewer to propose the right correction explicitly.
    if mail["state"] == "ambiguous":
        kind, patch = "conflict", {}
    change_id, state = mail_change(db, trip, mail["sha"], booking_id)
    if state is None:
        state = kind
        record_change(db, trip, change_id, row, kind, mail["subject"] or "Correo recibido", mail["body"],
                      mail["sender"] or "Remitente desconocido", mail["received"], patch)
    db.execute(
        "UPDATE mail_receipts SET booking=?,change_id=?,state=? WHERE id=?",
        (booking_id, change_id, state, mail["id"]),
    )
    return receipt_view(db, receipt(db, trip, member, mail["id"]))


def selected_file(db, row, index):
    if index in (None, ""):
        return None
    if isinstance(index, bool) or not re.fullmatch(r"[0-9]", str(index)):
        raise store.Problem(400, "Adjunto no válido.")
    result = db.execute(
        "SELECT * FROM mail_files WHERE receipt=? AND idx=?", (row["id"], int(index))
    ).fetchone()
    if not result:
        raise store.Problem(404, "Adjunto no disponible.")
    return result


def draft(db, row, index):
    if row["state"] not in ("review", "ambiguous"):
        raise store.Problem(409, "Este correo ya está clasificado.")
    file = selected_file(db, row, index)
    text = row["subject"] + "\n" + row["body"]
    if file:
        # The draft uses the authorized copy already in memory. OCR may have to wait.
        db.commit()
        text += "\n\n" + capture.extract(file["ext"], file["content"])
    return {
        "id": row["id"],
        "channel": "mail",
        "fileIndex": index,
        "text": text,
        "fields": capture.suggest(text),
    }


def confirm(db, trip, member, row, data):
    if row["state"] == "booked":
        return row["booking"]
    if row["state"] not in ("review", "ambiguous"):
        raise store.Problem(409, "Este correo ya está clasificado.")
    file = selected_file(db, row, data.get("fileIndex"))
    attachment = ("billete." + file["ext"], file["content"]) if file else None
    id = store.new_booking(
        db,
        trip,
        member,
        {k: v for k, v in data.items() if k != "pdf"},
        source="email",
        attachment=attachment,
    )
    db.execute(
        "UPDATE mail_receipts SET state='booked',booking=? WHERE id=?", (id, row["id"])
    )
    return id


def deliver(db, recipient, raw, verified_sender=""):
    if not domain() or not recipient.lower().endswith("@" + domain()):
        raise store.Problem(404, "Destinatario no disponible.")
    member = db.execute(
        """SELECT m.* FROM mail_aliases a JOIN members m ON a.trip=m.trip AND a.member=m.id
                         WHERE a.address=?""",
        (recipient.lower(),),
    ).fetchone()
    if not member:
        raise store.Problem(404, "Destinatario no disponible.")
    cfg = identity.Config.environment()
    if cfg and not identity.active_grant(db, member, cfg):
        raise store.Problem(
            503, "Entrega aplazada hasta renovar el acceso a TripPanel."
        )
    return receive(db, member["trip"], member, raw, verified_sender)


def main():
    parser = argparse.ArgumentParser(
        description="Entrega local de un mensaje EML desde el MTA de confianza."
    )
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--recipient", required=True)
    parser.add_argument("--verified-sender", default="")
    args = parser.parse_args()
    try:
        if not args.db.is_file():
            raise sqlite3.OperationalError("base inexistente")
        raw = sys.stdin.buffer.read(MAX_MAIL + 1)
        with closing(store.connect(args.db, existing=True)) as db:
            db.execute("BEGIN IMMEDIATE")
            deliver(db, args.recipient, raw, args.verified_sender)
            db.commit()
        return os.EX_OK
    except store.Problem as exc:
        print(str(exc), file=sys.stderr)
        if exc.status == 503:
            return os.EX_TEMPFAIL
        return os.EX_NOUSER if exc.status in (403, 404) else os.EX_DATAERR
    except sqlite3.Error:
        print("Almacén no disponible. Reintentar la entrega.", file=sys.stderr)
        return os.EX_TEMPFAIL


if __name__ == "__main__":
    raise SystemExit(main())
