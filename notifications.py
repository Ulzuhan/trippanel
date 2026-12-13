"""Preferencias personales, cola persistente y entrega SMTP de avisos de TripPanel."""

import hmac
import json
import logging
import os
import re
import secrets
import smtplib
import ssl
import threading
import time
from contextlib import closing
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import formatdate

import i18n
import identity
import store

LOG = logging.getLogger("trippanel.notifications")
LEADS = (30, 60, 120, 1440)
EMAIL = re.compile(r"[A-Za-z0-9_'%+.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
TYPES = {
    "flight": i18n.mark("vuelo"),
    "ferry": i18n.mark("ferry"),
    "cruise": i18n.mark("crucero"),
    "train": i18n.mark("tren"),
    "car": i18n.mark("coche de alquiler"),
    "transfer": i18n.mark("traslado"),
    "stay": i18n.mark("alojamiento"),
    # Los de store.VISITS, en minúscula.
    "restaurant": i18n.mark("restaurante"),
    "activity": i18n.mark("actividad"),
}


def remember_language(db, kind, subscription):
    """Guarda el idioma en curso (el de quien activa o ajusta el aviso) para sus envíos.
    La tabla notification_languages está en store.initialize."""
    db.execute(
        """INSERT INTO notification_languages VALUES(?,?,?)
        ON CONFLICT(kind,subscription) DO UPDATE SET lang=excluded.lang""",
        (kind, subscription, i18n.current()),
    )


def language(row):
    """Idioma de un envío. Sin fila en notification_languages, español."""
    return i18n.pick(row["lang"]) if "lang" in row.keys() else i18n.DEFAULT


def valid_address(value):
    return isinstance(value, str) and len(value) <= 254 and EMAIL.fullmatch(value)


@dataclass(frozen=True)
class SMTPConfig:
    host: str
    port: int
    mode: str
    sender: str
    user: str
    password: str = field(repr=False)

    @classmethod
    def environment(cls):
        if not any(k.startswith("TRIPPANEL_SMTP_") for k in os.environ):
            return None

        def get(key, default=""):
            return os.getenv("TRIPPANEL_SMTP_" + key, default)

        host, mode, sender = get("HOST"), get("MODE", "starttls"), get("FROM")
        user, password = get("USER"), get("PASSWORD")
        port = int(get("PORT", "465" if mode == "tls" else "587"))
        if (
            not host
            or not valid_address(sender)
            or not 1 <= port <= 65535
            or mode not in ("tls", "starttls", "local")
            or bool(user) != bool(password)
            or (mode == "local" and (host not in identity.LOOPBACK or user))
        ):
            raise ValueError("Comprueba la configuración TRIPPANEL_SMTP.")
        return cls(host, port, mode, sender, user, password)


def binding(cfg):
    return cfg.binding if cfg else "local"


def settings(db, trip, member, cfg, smtp):
    pref = db.execute(
        "SELECT * FROM email_subscriptions WHERE trip=? AND member=? AND binding=?",
        (trip, member["id"], binding(cfg)),
    ).fetchone()
    result = {"available": bool(smtp), "state": "off"}
    if pref:
        result.update(
            state="active" if pref["verified"] else "pending",
            address=pref["address"],
            lead=pref["lead"],
            changes=bool(pref["changes"]),
            kinds=json.loads(pref["kinds"]),
        )
        latest = db.execute(
            "SELECT state FROM email_outbox WHERE subscription=? ORDER BY rowid DESC LIMIT 1",
            (pref["id"],),
        ).fetchone()
        result["delivery"] = latest[0] if latest else ""
    return result


def preferences(data):
    lead, changes, kinds = data.get("lead"), data.get("changes"), data.get("kinds")
    if (
        type(lead) is not int
        or lead not in LEADS
        or type(changes) is not bool
        or not isinstance(kinds, list)
        or not all(isinstance(k, str) and k in TYPES for k in kinds)
    ):
        raise store.Problem(
            400, "Comprueba la antelación y las categorías de aviso."
        )
    return lead, changes, json.dumps(sorted(set(kinds)))


def update(db, trip, member, cfg, smtp, data):
    member_id = member["id"]
    pref = db.execute(
        "SELECT * FROM email_subscriptions WHERE trip=? AND member=? AND binding=?",
        (trip, member_id, binding(cfg)),
    ).fetchone()
    action = data.get("action")
    if action == "disable":
        if pref:
            db.execute("DELETE FROM email_subscriptions WHERE id=?", (pref["id"],))
        return settings(db, trip, member, cfg, smtp)
    if not smtp:
        raise store.Problem(
            409, "El administrador debe configurar el correo de salida."
        )
    if action == "confirm":
        proof = store.field(data, "code", required=True, limit=128)
        if (
            not pref
            or pref["verified"]
            or pref["expires"] <= time.time()
            or not hmac.compare_digest(pref["proof"], store.digest(proof))
        ):
            raise store.Problem(400, "El código no coincide o ha caducado.")
        db.execute(
            "UPDATE email_subscriptions SET verified=1, proof='',expires=0 WHERE id=?",
            (pref["id"],),
        )
        remember_language(db, "email", pref["id"])
        db.execute(
            "DELETE FROM email_outbox WHERE subscription=? AND kind='verify'",
            (pref["id"],),
        )
    elif action in ("subscribe", "preferences"):
        lead, changes, categories = preferences(data)
        if action == "preferences":
            if not pref or not pref["verified"]:
                raise store.Problem(409, "Primero verifica tu dirección.")
            db.execute(
                "UPDATE email_subscriptions SET lead=?, changes=?, kinds=? WHERE id=?",
                (lead, changes, categories, pref["id"]),
            )
            remember_language(db, "email", pref["id"])
            if not changes:
                db.execute(
                    "DELETE FROM email_outbox WHERE subscription=? AND kind='change' AND state='queued'",
                    (pref["id"],),
                )
        else:
            address = data.get("address")
            if not valid_address(address):
                raise store.Problem(400, "Indica una dirección de correo válida.")
            # Shared across trips and sessions. Disabling a subscription does not reset the limit.
            person = store.digest(member["session"])
            dest = store.digest(address.casefold())
            db.execute("DELETE FROM email_requests WHERE created<=unixepoch()-3600")
            count = db.execute(
                """SELECT count(*),max(created) FROM email_requests
                                  WHERE principal=? OR recipient=?""",
                (person, dest),
            ).fetchone()
            if count[0] >= 4 or (count[1] is not None and count[1] > time.time() - 60):
                raise store.Problem(429, "Espera antes de solicitar otro código.")
            db.execute(
                "INSERT INTO email_requests VALUES(?,?,unixepoch())", (person, dest)
            )
            db.execute(
                "DELETE FROM email_subscriptions WHERE trip=? AND member=?",
                (trip, member_id),
            )
            subscription, code = store.key(), secrets.token_urlsafe(12)
            db.execute(
                """INSERT INTO email_subscriptions VALUES(?,?,?,?,?,?,0,?,unixepoch()+900,?,?,?)""",
                (
                    subscription,
                    trip,
                    member_id,
                    binding(cfg),
                    member["session"],
                    address,
                    store.digest(code),
                    lead,
                    changes,
                    categories,
                ),
            )
            db.execute(
                "INSERT INTO email_outbox(subscription,kind,ref,content,deadline) VALUES(?,'verify','address',?,unixepoch()+900)",
                (subscription, code),
            )
            remember_language(db, "email", subscription)
    else:
        raise store.Problem(400, "Operación de avisos desconocida.")
    return settings(db, trip, member, cfg, smtp)


def timed_reminder(day, clock, label, zone):
    dt = store.local_instant(day, clock, zone)
    if dt is not None:
        text = i18n.t("{label} a las {clock} del {day} ({zone}).")
        return int(dt.timestamp()), text.format(label=i18n.shown(label), clock=clock, day=day, zone=zone)


def milestone(booking, zone):
    for key, label in (
        ("bagDropCloses", i18n.mark("Cierre de equipaje")),
        ("depart", i18n.mark("Inicio") if booking.get("kind") in store.VISITS else i18n.mark("Salida")),
        ("checkIn", i18n.mark("Entrada")),
    ):
        if booking.get(key):
            return timed_reminder(store.milestone_day(booking, key), booking[key], label, zone)
    return None


def reminders(booking, zone):
    if booking["kind"] == "car":
        for action, day, clock, label in (
            ("pickup", booking["date"], booking["depart"], i18n.mark("Recogida")),
            ("return", booking.get("arriveDate") or booking["date"], booking["arrive"], i18n.mark("Devolución")),
        ):
            event = timed_reminder(day, clock, label, zone)
            if event:
                yield f"{booking['id']}:{action}:{event[0]}", *event
    else:
        event = milestone(booking, zone)
        if event:
            yield f"{booking['id']}:{event[0]}", *event


def schedule(db, now, scope):
    schedule_for(db, now, scope, "email_subscriptions", "email_outbox", "s.verified=1")


def schedule_for(db, now, scope, subscriptions, outbox, enabled, extra=()):
    rows = db.execute(
        f"""SELECT s.*, b.id AS booking,b.data,t.zone FROM {subscriptions} s
        JOIN trips t ON t.id=s.trip JOIN bookings b ON b.trip=s.trip
        JOIN members m ON m.trip=s.trip AND m.id=s.member AND m.session=s.principal
        WHERE s.binding=? AND {enabled}""",
        (scope, *extra),
    )
    for row in rows:
        b = store.read_booking(row["data"])
        if row["member"] not in b["travelers"] or b["kind"] not in json.loads(
            row["kinds"]
        ):
            continue
        for ref, deadline, _ in reminders(b, row["zone"]):
            if deadline - row["lead"] * 60 <= now < deadline:
                db.execute(
                    f"""INSERT OR IGNORE INTO {outbox}(subscription,kind,ref,booking,deadline)
                               VALUES(?,'reminder',?,?,?)""",
                    (row["id"], ref, row["booking"], deadline),
                )


def message(row, text, smtp):
    msg = EmailMessage()
    msg["From"], msg["To"] = smtp.sender, row["address"]
    msg["Message-ID"] = "<" + row["id"] + "@" + smtp.sender.rsplit("@", 1)[1] + ">"
    msg["Date"] = formatdate(usegmt=True)
    with i18n.using(language(row)):
        msg["Subject"] = {
            "verify": i18n.t("Verifica tu correo en TripPanel"),
            "change": i18n.t("Cambio confirmado en TripPanel"),
            "reminder": i18n.t("Recordatorio de TripPanel"),
        }[row["kind"]]
    msg.set_content(text, cte="quoted-printable")
    return msg


def pending_text(row, now):
    """Texto del aviso en el idioma de quien lo activó, o None si ya no procede."""
    with i18n.using(language(row)):
        return compose(row, now)


def compose(row, now):
    if row["kind"] == "verify":
        if not row["verified"]:
            return (
                i18n.t("Introduce este código en el viaje desde el que activaste los avisos de TripPanel. Caduca en 15 minutos.")
                + "\n\n"
                + row["content"]
            )
        return None
    if not row["verified"] or not row["data"]:
        return None
    b = store.read_booking(row["data"])
    if row["member"] not in b["travelers"]:
        return None
    if "cancelled" in row.keys() and row["cancelled"]:
        if row["kind"] == "change" and row["changes"]:
            return i18n.t("Una reserva se ha marcado como cancelada solo en TripPanel. Consulta Cambios para ver los detalles.")
        return None
    if row["kind"] == "change":
        if row["changes"]:
            text = i18n.t("Se ha confirmado un cambio en tu reserva de {type}. Abre Cambios en TripPanel para consultar el horario vigente.")
            return text.format(type=i18n.shown(TYPES[b["kind"]]))
        return None
    if b["kind"] not in json.loads(row["kinds"]):
        return None
    for ref, deadline, text in reminders(b, row["zone"]):
        if row["ref"] == ref and row["deadline"] == deadline and now >= deadline - row["lead"] * 60:
            follow = i18n.t("Abre Hoy en TripPanel para consultar tu reserva de {type}.")
            return text + " " + follow.format(type=i18n.shown(TYPES[b["kind"]]))
    return None


DELIVERY = """SELECT q.*,s.address,s.verified,s.member,s.changes,s.kinds,s.lead,m.session,t.zone,b.data,b.cancelled,l.lang
    FROM email_outbox q JOIN email_subscriptions s ON s.id=q.subscription
    JOIN trips t ON t.id=s.trip JOIN members m ON m.trip=s.trip AND m.id=s.member AND m.session=s.principal
    LEFT JOIN booking_records b ON b.trip=s.trip AND b.id=q.booking
    LEFT JOIN notification_languages l ON l.kind='email' AND l.subscription=s.id
    WHERE q.state='queued' AND q.available<=? AND q.deadline>? AND s.binding=?"""


def eligible(db, row, cfg, now):
    if cfg and not identity.active_grant(db, row, cfg):
        db.execute(
            "UPDATE email_outbox SET available=? WHERE id=?", (now + 60, row["id"])
        )
        return None
    text = pending_text(row, now)
    if not text:
        db.execute("DELETE FROM email_outbox WHERE id=?", (row["id"],))
    return text


def dispatch(db, smtp, cfg, now):
    db.execute("BEGIN IMMEDIATE")
    db.execute(
        """UPDATE email_outbox SET state='expired',content='' WHERE
        (state='queued' OR (kind='verify' AND content<>'')) AND deadline<=?""",
        (now,),
    )
    row = db.execute(
        DELIVERY + " ORDER BY q.rowid LIMIT 1", (now, now, binding(cfg))
    ).fetchone()
    if not row:
        db.commit()
        return False
    text = eligible(db, row, cfg, now)
    db.commit()
    if not text:
        return True

    started = time.monotonic()
    claimed = False

    def handoff():
        nonlocal claimed
        stamp = now + int(time.monotonic() - started)
        db.execute("BEGIN IMMEDIATE")
        current = db.execute(
            DELIVERY + " AND q.id=?", (stamp, stamp, binding(cfg), row["id"])
        ).fetchone()
        text = eligible(db, current, cfg, stamp) if current else None
        if not text:
            db.commit()
            return None
        raw = message(current, text, smtp).as_bytes(policy=SMTP)
        db.execute("UPDATE email_outbox SET state='uncertain' WHERE id=?", (row["id"],))
        db.commit()
        claimed = True
        return raw

    status = send(smtp, row["address"], handoff)
    if status:
        db.execute(
            """UPDATE email_outbox SET state=?,available=?,content=CASE WHEN ?='queued' THEN content ELSE '' END
                      WHERE id=? AND state=?""",
            (status, now + 60, status, row["id"], "uncertain" if claimed else "queued"),
        )
    return True


def response_status(code):
    return "queued" if 400 <= code < 500 else "failed"


def send(config, recipient, handoff):
    conn = None
    submitting = False
    try:
        if config.mode == "tls":
            conn = smtplib.SMTP_SSL(
                config.host,
                config.port,
                context=ssl.create_default_context(),
                timeout=8,
            )
        else:
            conn = smtplib.SMTP(config.host, config.port, timeout=8)
            if config.mode == "starttls":
                conn.starttls(context=ssl.create_default_context())
        if config.user:
            conn.login(config.user, config.password)
        conn.ehlo_or_helo_if_needed()
        code, _ = conn.mail(config.sender)
        if code != 250:
            return response_status(code)
        code, _ = conn.rcpt(recipient)
        if code not in (250, 251, 252):
            return response_status(code)
        raw = handoff()
        if raw is None:
            return None
        submitting = True
        code, _ = conn.data(raw)
        return "accepted" if code == 250 else response_status(code)
    except smtplib.SMTPResponseException as exc:
        return response_status(exc.smtp_code)
    except OSError:
        return "uncertain" if submitting else "queued"
    finally:
        if conn:
            conn.close()


def tick(path, smtp, cfg, now=None, stop=None):
    stamp = int(time.time()) if now is None else now
    with closing(store.connect(path, existing=True)) as db:
        db.execute("BEGIN IMMEDIATE")
        schedule(db, stamp, binding(cfg))
        db.commit()
        for _ in range(100):
            if stop and stop.is_set():
                break
            if not dispatch(db, smtp, cfg, int(time.time()) if now is None else stamp):
                break


def start(path, smtp, cfg, push=None):
    import device_push

    stop = threading.Event()

    def work():
        while not stop.is_set():
            try:
                if smtp:
                    tick(path, smtp, cfg, stop=stop)
                if push and not stop.is_set():
                    device_push.tick(path, push, binding(cfg), stop=stop)
            except Exception:
                LOG.exception("No se pudo procesar la cola de avisos.")
            stop.wait(30)

    thread = threading.Thread(target=work, name="trip-notifications", daemon=True)
    thread.start()
    return stop, thread
