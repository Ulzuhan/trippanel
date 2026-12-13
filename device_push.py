"""Entrega Web Push por dispositivo para los cambios y recordatorios personales."""

import base64
import http.client
import json
import os
import re
import time
from contextlib import closing
from datetime import timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

import notifications
import store


def encode(raw):
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode(text, size):
    if not isinstance(text, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", text) or len(text) != (size * 8 + 5) // 6:
        raise ValueError("Clave de longitud o formato incorrectos.")
    raw = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    if encode(raw) != text:
        raise ValueError("Clave no canónica.")
    return raw


def public_bytes(key):
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    return key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


class Config:
    def __init__(self, private, contact):
        from cryptography.hazmat.primitives.asymmetric import ec
        import http_ece
        import jwt

        self.ece, self.jwt = http_ece, jwt
        self.private = ec.derive_private_key(int.from_bytes(decode(private, 32), "big"), ec.SECP256R1())
        if not contact.startswith("mailto:") or not notifications.valid_address(contact[7:]):
            raise ValueError("TRIPPANEL_PUSH_CONTACT requiere mailto: seguido de una dirección de contacto.")
        self.public = encode(public_bytes(self.private.public_key()))
        self.contact = contact
        self.authorizations = {}

    @classmethod
    def environment(cls):
        if not any(k.startswith("TRIPPANEL_PUSH_") for k in os.environ):
            return None
        return cls(os.getenv("TRIPPANEL_PUSH_PRIVATE_KEY", ""), os.getenv("TRIPPANEL_PUSH_CONTACT", ""))

    def authorization(self, origin, now):
        cached = self.authorizations.get(origin)
        if not cached or cached[0] <= now:
            token = self.jwt.encode({"aud": origin, "exp": now + 12 * 3600, "sub": self.contact},
                                    self.private, algorithm="ES256")
            if len(self.authorizations) >= 64:
                self.authorizations.clear()
            cached = self.authorizations[origin] = (now + 11 * 3600, f"vapid t={token}, k={self.public}")
        return cached[1]


def provider_url(value):
    if isinstance(value, str) and len(value) <= 2048 and value.isascii():
        match = re.fullmatch(
            r"https://(?:fcm\.googleapis\.com/(?:fcm/send|wp)/[\w:=-]+"
            r"|updates\.push\.services\.mozilla\.com/wpush/(?:v\d+/)?[\w=-]+"
            r"|(?:[a-z0-9-]+\.)+push\.apple\.com/[\w/-]+)", value)
        if match:
            return urlsplit(value)
    raise store.Problem(400, "El servicio push de este navegador no está admitido.")


def settings(db, trip, member, scope, grant, config, data):
    device = data.get("device")
    if not isinstance(device, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{24,80}", device):
        raise store.Problem(400, "Identificador de dispositivo no válido.")
    owner = (trip, member["id"], device)
    pref = db.execute("""SELECT * FROM push_subscriptions WHERE trip=? AND member=? AND device=?
                         AND principal=? AND binding=? AND grant_token IS ?""",
                      (*owner, member["session"], scope, grant)).fetchone()
    action = data.get("action")
    if action == "disable":
        if pref:
            db.execute("DELETE FROM push_subscriptions WHERE id=?", (pref["id"],))
        pref = None
    elif action == "save":
        if not config:
            raise store.Problem(409, "El administrador debe configurar Web Push.")
        if data.get("vapid") != config.public:
            raise store.Problem(409, "Vuelve a abrir los avisos para renovar la clave del dispositivo.")
        lead, changes, kinds = notifications.preferences(data)
        endpoint = data.get("endpoint")
        provider_url(endpoint)
        from cryptography.hazmat.primitives.asymmetric import ec
        try:
            public, auth = decode(data.get("p256dh"), 65), decode(data.get("auth"), 16)
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public)
        except ValueError as exc:
            raise store.Problem(400, "Las claves del dispositivo no son válidas.") from exc
        if db.execute("""SELECT 1 FROM push_subscriptions WHERE endpoint=? AND
                         (principal!=? OR binding!=? OR device!=?) LIMIT 1""",
                      (endpoint, member["session"], scope, device)).fetchone():
            raise store.Problem(409, "El navegador ya tiene otro perfil asociado a estos avisos.")
        if not pref:
            db.execute("DELETE FROM push_subscriptions WHERE trip=? AND member=? AND device=?", owner)
        if not pref and db.execute("SELECT count(*) FROM push_subscriptions WHERE trip=? AND member=?",
                                   owner[:2]).fetchone()[0] >= 8:
            raise store.Problem(409, "Este viaje ya tiene ocho dispositivos para este viajero.")
        if pref and (pref["endpoint"] != endpoint or pref["vapid"] != config.public):
            db.execute("DELETE FROM push_subscriptions WHERE id=?", (pref["id"],))
            pref = None
        subscription = pref["id"] if pref else store.key()
        db.execute("""INSERT INTO push_subscriptions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(trip,member,device) DO UPDATE SET public_key=excluded.public_key,
            auth_secret=excluded.auth_secret,lead=excluded.lead,changes=excluded.changes,kinds=excluded.kinds""",
            (subscription, trip, member["id"], member["session"], device, scope,
             grant, endpoint, public, auth, config.public, lead, changes, kinds))
        subscription = db.execute("SELECT id FROM push_subscriptions WHERE trip=? AND member=? AND device=?", owner).fetchone()[0]
        notifications.remember_language(db, "push", subscription)
        if not changes:
            db.execute("""DELETE FROM push_outbox WHERE kind='change' AND state='queued' AND subscription IN
                          (SELECT id FROM push_subscriptions WHERE trip=? AND member=? AND device=?)""", owner)
        return {"state": "active"}
    elif action != "status":
        raise store.Problem(400, "Operación de avisos desconocida.")
    result = {"key": config.public if config else "", "state": "off"}
    if pref:
        result.update(state="active" if config and pref["vapid"] == config.public
                      and pref["endpoint"] == data.get("endpoint") else "renew",
                      lead=pref["lead"], changes=bool(pref["changes"]), kinds=json.loads(pref["kinds"]))
    return result


DELIVERY = """SELECT q.*,s.trip,s.member,s.endpoint,s.public_key,s.auth_secret,s.lead,s.changes,s.kinds,
    1 AS verified,b.data,b.cancelled,t.zone,l.lang FROM push_outbox q JOIN push_subscriptions s ON s.id=q.subscription
    LEFT JOIN notification_languages l ON l.kind='push' AND l.subscription=s.id
    JOIN trips t ON t.id=s.trip JOIN booking_records b ON b.trip=s.trip AND b.id=q.booking
    JOIN members m ON m.trip=s.trip AND m.id=s.member AND m.session=s.principal
    WHERE q.state='queued' AND q.available<=? AND q.deadline>? AND s.binding=? AND s.vapid=?
    AND (s.grant_token IS NULL OR EXISTS (SELECT 1 FROM account_sessions a WHERE a.token=s.grant_token
        AND a.principal=m.session AND a.binding=s.binding AND a.expires>unixepoch()))"""


def retry_delay(value, now, attempts):
    delay = min(3600, 60 * 2 ** min(attempts, 6))
    if value:
        try:
            seconds = int(value) if value.isdecimal() else int(
                parsedate_to_datetime(value).astimezone(timezone.utc).timestamp() - now)
            delay = max(delay, seconds)
        except (ValueError, TypeError, OverflowError):
            pass
    return min(delay, 86400)


def transmit(config, row, handoff):
    from cryptography.hazmat.primitives.asymmetric import ec

    url = provider_url(row["endpoint"])
    conn = http.client.HTTPSConnection(url.hostname, timeout=5)
    claimed = False
    try:
        conn.connect()
        message = {"kind": row["kind"], "trip": row["trip"], "id": row["id"]}
        if notifications.language(row) == "en":
            # El texto lo pone push-worker.js. Sin "lang", en español (también en versiones anteriores).
            message["lang"] = "en"
        payload = json.dumps(message).encode()
        body = config.ece.encrypt(payload, dh=row["public_key"], auth_secret=row["auth_secret"],
                                  private_key=ec.generate_private_key(ec.SECP256R1()), version="aes128gcm")
        headers = {"Authorization": config.authorization("https://" + url.netloc, int(time.time())),
                   "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
                   "Topic": row["id"], "Urgency": "normal"}
        ttl = handoff()
        if not ttl:
            return None, None
        claimed = True
        headers["TTL"] = str(ttl)
        conn.request("POST", url.path, body, headers)
        reply = conn.getresponse()
        if reply.status in (404, 410):
            return "gone", None
        if reply.status == 429 or 500 <= reply.status < 600:
            return "queued", reply.getheader("Retry-After")
        return ("accepted" if 200 <= reply.status < 300 else "failed"), None
    except (OSError, http.client.HTTPException):
        return ("uncertain" if claimed else "queued"), None
    finally:
        conn.close()


def dispatch(db, config, scope, now):
    db.execute("BEGIN IMMEDIATE")
    args = (now, now, scope, config.public)
    row = db.execute(DELIVERY + " ORDER BY q.rowid LIMIT 1", args).fetchone()
    if row and not notifications.pending_text(row, now):
        db.execute("DELETE FROM push_outbox WHERE id=?", (row["id"],))
        db.commit()
        return True
    db.commit()
    if not row:
        return False
    started = time.monotonic()
    claimed = False

    def handoff():
        nonlocal claimed
        stamp = now + int(time.monotonic() - started)
        db.execute("BEGIN IMMEDIATE")
        current = db.execute(DELIVERY + " AND q.id=? AND s.endpoint=? AND s.public_key=? AND s.auth_secret=?",
                             (stamp, stamp, scope, config.public, row["id"], row["endpoint"],
                              row["public_key"], row["auth_secret"])).fetchone()
        if current and notifications.pending_text(current, stamp):
            db.execute("UPDATE push_outbox SET state='uncertain' WHERE id=?", (row["id"],))
            claimed = True
        db.commit()
        return row["deadline"] - stamp if claimed else None

    state, after = transmit(config, row, handoff)
    if state == "gone":
        db.execute("DELETE FROM push_subscriptions WHERE endpoint=? AND vapid=?", (row["endpoint"], config.public))
    elif state:
        db.execute("""UPDATE push_outbox SET state=?,available=?,attempts=attempts+1 WHERE id=? AND state=?""",
                   (state, now + retry_delay(after, now, row["attempts"]), row["id"], "uncertain" if claimed else "queued"))
    return True


def tick(path, config, scope, now=None, stop=None):
    stamp = int(time.time()) if now is None else now
    with closing(store.connect(path, existing=True)) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM push_outbox WHERE deadline<=?", (stamp,))
        notifications.schedule_for(db, stamp, scope, "push_subscriptions", "push_outbox", "s.vapid=?",
                                   (config.public,))
        db.commit()
        for _ in range(24):
            if stop and stop.is_set() or not dispatch(db, config, scope, int(time.time()) if now is None else stamp):
                break
