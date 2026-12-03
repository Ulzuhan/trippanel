"""Importación personal de una carpeta IMAPS, por petición o con sincronización opcional."""

import base64
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
import hashlib
import imaplib
import json
import logging
import os
import re
import sqlite3
import ssl
import threading
import time

import identity
import inbound
import store

SLOT = threading.BoundedSemaphore(1)
PER_RUN = 12
WINDOW = 512
POLL_SECONDS = 30
INTERVAL = 15 * 60
MAX_UID = 2**32 - 1


@dataclass(frozen=True)
class Config:
    host: str
    port: int
    key: bytes = field(repr=False)

    @classmethod
    def environment(cls):
        host = os.getenv("TRIPPANEL_IMAP_HOST", "").strip().lower()
        key = os.getenv("TRIPPANEL_IMAP_KEY", "")
        port = os.getenv("TRIPPANEL_IMAP_PORT", "") or "993"
        if not (host or key) and port == "993":
            return None
        try:
            secret = base64.b64decode(key, altchars=b"-_", validate=True)
            if len(secret) != 32 or not 1 <= int(port) <= 65535 or not re.fullmatch(r"[a-z0-9.-]{1,253}", host):
                raise ValueError()
        except ValueError:
            raise ValueError("Configura el host, el puerto TLS y una clave IMAP de 32 bytes en base64.") from None
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        AESGCM(secret)
        return cls(host, int(port), secret)

    def binding(self, cfg):
        return store.digest(json.dumps([self.host, self.port, cfg.binding if cfg else "local"]))


def seal(cfg, row, value=None):
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    context = json.dumps([row[k] for k in ("id", "trip", "member", "principal", "binding", "username", "folder")]).encode()
    cipher = AESGCM(cfg.key)
    if value is not None:
        nonce = os.urandom(12)
        return nonce + cipher.encrypt(nonce, value.encode(), context)
    try:
        return cipher.decrypt(row["sealed"][:12], row["sealed"][12:], context).decode()
    except InvalidTag:
        raise store.Problem(409, "La clave de la instalación ha cambiado. Desconecta y vuelve a enlazar la carpeta.")


def folder_argument(folder):
    # IMAP4rev1 modified UTF-7, including the special encoding of a literal ampersand.
    def encode(match):
        return "&" + base64.b64encode(match[0].encode("utf-16be")).decode().rstrip("=").replace("/", ",") + "-"
    encoded = re.sub(r"[^ -~]+", encode, folder.replace("&", "&-"))
    return '"' + encoded.replace("\\", "\\\\").replace('"', '\\"') + '"'


class Mailbox(imaplib.IMAP4_SSL):
    def read(self, size):
        if size > inbound.MAX_MAIL + 1:
            raise store.Problem(503, "El servidor de correo devolvió un bloque demasiado grande.")
        return super().read(size)


def checked(result):
    status, data = result
    if status != "OK":
        raise store.Problem(503, "El servidor de correo no completó la lectura.")
    return data


@contextmanager
def selected(cfg, username, password, folder):
    try:
        with Mailbox(cfg.host, cfg.port, ssl_context=ssl.create_default_context(), timeout=10) as mailbox:
            try:
                if "AUTH=PLAIN" in mailbox.capabilities:
                    mailbox.authenticate("PLAIN", lambda challenge: b"\0" + username.encode() + b"\0" + password.encode())
                else:
                    mailbox.login('"' + username.replace("\\", "\\\\").replace('"', '\\"') + '"', password)
            except imaplib.IMAP4.abort:
                raise
            except imaplib.IMAP4.error:
                raise store.Problem(422, "El proveedor rechazó el acceso. Comprueba el usuario y la contraseña de aplicación.")
            status, count = mailbox.select(folder_argument(folder), readonly=True)
            if status != "OK":
                raise store.Problem(422, "El proveedor no permite abrir esa carpeta en modo de lectura.")
            yield mailbox, int(count[0])
    except (OSError, imaplib.IMAP4.error, ValueError, UnicodeError):
        raise store.Problem(503, "No se pudo completar la conexión IMAP segura.") from None


def mailbox_number(mailbox, name):
    _, values = mailbox.response(name)
    if not values or values[0] is None:
        return None
    if len(values) != 1 or not re.fullmatch(rb"[0-9]{1,10}", values[0]) or not 1 <= int(values[0]) <= MAX_UID:
        raise store.Problem(503, "El proveedor devolvió identificadores de carpeta no válidos.")
    return int(values[0])


def bounds(mailbox, count):
    epoch = mailbox_number(mailbox, "UIDVALIDITY")
    if not epoch:
        raise store.Problem(503, "El proveedor no identifica la edición de esta carpeta.")
    following = mailbox_number(mailbox, "UIDNEXT")
    if following or not count:
        return epoch, following - 1 if following else 0
    last = checked(mailbox.fetch("*", "(UID)"))
    found = re.search(rb"\bUID ([0-9]+)\b", last[0] or b"")
    if not found or not 1 <= int(found[1]) <= MAX_UID:
        raise store.Problem(503, "No se pudo localizar el último correo de la carpeta.")
    return epoch, int(found[1])


def message(mailbox, uid):
    meta = checked(mailbox.uid("FETCH", str(uid), "(UID RFC822.SIZE)"))
    for line in meta:
        if not isinstance(line, bytes) or not re.search(rb"\bUID " + str(uid).encode() + rb"\b", line):
            continue
        size = re.search(rb"\bRFC822\.SIZE ([0-9]+)\b", line)
        if not size:
            raise store.Problem(503, "El proveedor no indicó el tamaño del correo.")
        if int(size[1]) > inbound.MAX_MAIL:
            return None, "Supera los 4 MiB."
        parts = checked(mailbox.uid("FETCH", str(uid), f"(UID BODY.PEEK[]<0.{inbound.MAX_MAIL + 1}>)"))
        if parts in ([], [None]):
            return None, ""  # Expunged by another mail client.
        for index, part in enumerate(parts):
            if not isinstance(part, tuple) or not re.search(rb"\bBODY\[\](?:<0>)? \{[0-9]+\}$", part[0], re.I):
                continue
            # Servers may put UID before the literal or on its closing line.
            tail = parts[index + 1] if index + 1 < len(parts) else None
            if not isinstance(tail, bytes) or not tail.rstrip().endswith(b")"):
                continue
            metadata = part[0] + b" " + tail
            if re.search(rb"\bUID " + str(uid).encode() + rb"\b", metadata):
                if len(part[1]) == int(size[1]):
                    return part[1], ""
                break
        raise store.Problem(503, "El proveedor no entregó el correo completo.")
    if meta in ([], [None]):
        return None, ""
    raise store.Problem(503, "La respuesta del proveedor no identifica el correo solicitado.")


def settings(db, trip, member, config, account):
    inbound.writer(member)
    row = db.execute("""SELECT id,binding,username,folder,automatic,checked,processed,skipped,issue,status
                        FROM imap_sources WHERE trip=? AND member=? AND principal=?""",
                     (trip, member["id"], member["session"])).fetchone()
    source = dict(row) if row else None
    if source:
        binding = source.pop("binding")
        source["available"] = bool(config and binding == config.binding(account))
    return {"host": config.host if config else "", "source": source}


def read_identity(db, trip, principal, member_id, account, session):
    member = store.get_member(db, trip, principal)
    inbound.writer(member)
    if (member["id"] != member_id or (session and session(db) != principal)
            or (account and not identity.active_grant(db, member, account))):
        raise store.Problem(401, "Vuelve a entrar en TripPanel para leer la carpeta.")
    return member


def connect_folder(db, trip, member, cfg, account, data, session):
    name = store.field(data, "username", required=True, limit=254)
    folder = store.field(data, "folder", required=True, limit=255)
    password = data.get("password")
    automatic = data.get("automatic")
    if (not isinstance(password, str) or not 1 <= len(password) <= 1024 or type(automatic) != bool
            or any(ord(c) < 32 or ord(c) == 127 for c in name + folder + password)):
        raise store.Problem(400, "Revisa la carpeta, el usuario y la contraseña de aplicación.")
    row = {"id": store.key(), "trip": trip, "member": member["id"], "principal": member["session"],
           "binding": cfg.binding(account), "username": name, "folder": folder}
    db.commit()
    with selected(cfg, name, password, folder) as (mailbox, count):
        epoch, _ = bounds(mailbox, count)
    db.execute("BEGIN IMMEDIATE")
    read_identity(db, trip, row["principal"], row["member"], account, session)
    try:
        db.execute("""INSERT INTO imap_sources(id,trip,member,principal,binding,username,folder,sealed,automatic,epoch)
                      VALUES(:id,:trip,:member,:principal,:binding,:username,:folder,:sealed,:automatic,:epoch)""",
                   {**row, "sealed": seal(cfg, row, password), "automatic": automatic, "epoch": epoch})
    except sqlite3.IntegrityError:
        raise store.Problem(409, "Ya hay una carpeta conectada a este viaje y perfil.")


def synchronize(db, source, cfg, account, session=None):
    token = store.key()
    if not db.execute("""UPDATE imap_sources SET claim=?,lease=unixepoch()+120 WHERE id=? AND lease<=unixepoch()
                      AND (? OR (automatic=1 AND due<=unixepoch()))""",
                      (token, source["id"], session is not None)).rowcount:
        raise store.Problem(409, "La carpeta ya se está leyendo.")
    db.commit()

    def authorized():
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("UPDATE imap_sources SET lease=unixepoch()+120 WHERE id=? AND claim=? AND (? OR automatic=1)",
                          (source["id"], token, session is not None)).rowcount:
            raise store.Problem(409, "La conexión se ha interrumpido.")
        return read_identity(db, source["trip"], source["principal"], source["member"], account, session)

    def checkpoint(uid, raw=None, issue=""):
        member = authorized()
        if raw is not None:
            db.execute("SAVEPOINT imap_message")
            try:
                inbound.receive(db, source["trip"], member, raw)
            except store.Problem as exc:
                if exc.status not in (400, 413, 415, 422):
                    raise
                db.execute("ROLLBACK TO imap_message")
                issue = "Formato de correo o adjunto incompatible."
            db.execute("RELEASE imap_message")
        db.execute("""UPDATE imap_sources SET cursor=?,checked=unixepoch(),processed=processed+?,skipped=skipped+?,
                      issue=CASE WHEN ?='' THEN issue ELSE ? END WHERE id=?""",
                   (uid, int(raw is not None and not issue), int(bool(issue)), issue,
                    f"UID {uid} · {issue}" if issue else "", source["id"]))
        db.commit()

    try:
        authorized()
        password = seal(cfg, source)
        db.commit()
        with selected(cfg, source["username"], password, source["folder"]) as (mailbox, count):
            epoch, upper = bounds(mailbox, count)
            authorized()
            if epoch != source["epoch"]:
                db.execute("UPDATE imap_sources SET epoch=?,cursor=0 WHERE id=?", (epoch, source["id"]))
            cursor = db.execute("SELECT cursor FROM imap_sources WHERE id=?", (source["id"],)).fetchone()[0]
            db.commit()
            budget = PER_RUN
            deadline = time.monotonic() + 25
            for _ in range(8):
                if cursor >= upper or not budget or time.monotonic() >= deadline:
                    break
                end = min(cursor + WINDOW, upper)
                matches = checked(mailbox.uid("SEARCH", None, "UID", f"{cursor + 1}:{end}"))
                if len(matches) != 1 or not isinstance(matches[0], bytes):
                    raise store.Problem(503, "El proveedor no pudo enumerar los correos.")
                uids = sorted(int(s) for s in matches[0].split())
                if len(uids) > WINDOW or len(set(uids)) != len(uids) or any(not cursor < u <= end for u in uids):
                    raise store.Problem(503, "El proveedor devolvió una lista de correos incoherente.")
                for uid in uids:
                    if not budget or time.monotonic() >= deadline:
                        break
                    authorized()
                    db.commit()
                    raw, issue = message(mailbox, uid)
                    checkpoint(uid, raw, issue)
                    cursor = uid
                    budget -= 1
                else:
                    if cursor < end:
                        checkpoint(end)
                        cursor = end
                    continue
                break
        more = cursor < upper
        db.execute("""UPDATE imap_sources SET status=?,checked=unixepoch(),due=unixepoch()+?,lease=0,claim=NULL
                      WHERE id=? AND claim=?""", ("more" if more else "ok", 60 if more else INTERVAL, source["id"], token))
        db.commit()
    except Exception as exc:
        db.rollback()
        db.execute("""UPDATE imap_sources SET status=?,due=unixepoch()+?,lease=0,claim=NULL WHERE id=? AND claim=?""",
                   (str(exc) if isinstance(exc, store.Problem) else "Lectura interrumpida.", INTERVAL, source["id"], token))
        db.commit()
        raise


def route(db, trip, member, cfg, account, data, session):
    inbound.writer(member)
    if data is None:
        return settings(db, trip, member, cfg, account)
    action = data.get("action")
    source = db.execute("SELECT * FROM imap_sources WHERE trip=? AND member=? AND principal=?",
                        (trip, member["id"], member["session"])).fetchone()
    if action != "connect" and (not source or source["id"] != data.get("id")):
        raise store.Problem(409, "La conexión ha cambiado. Vuelve a abrir la bandeja.")
    if action == "disconnect":
        db.execute("DELETE FROM imap_sources WHERE id=?", (source["id"],))
    elif not cfg or (source and cfg.binding(account) != source["binding"]):
        raise store.Problem(409, "El proveedor IMAP no está disponible para esta conexión.")
    elif action == "automatic" and type(data.get("enabled")) == bool:
        db.execute("UPDATE imap_sources SET automatic=? WHERE id=?", (data["enabled"], source["id"]))
    elif action in ("connect", "sync"):
        if action == "connect" and source:
            raise store.Problem(409, "Desconecta primero la carpeta actual.")
        if not SLOT.acquire(blocking=False):
            raise store.Problem(429, "Hay otra carpeta en lectura. Inténtalo en un momento.")
        try:
            if action == "connect":
                connect_folder(db, trip, member, cfg, account, data, session)
            else:
                synchronize(db, source, cfg, account, session)
        finally:
            SLOT.release()
    else:
        raise store.Problem(400, "Acción de carpeta desconocida.")
    return settings(db, trip, member, cfg, account)


def start(path, cfg, account):
    stop = threading.Event()
    def work():
        while not stop.wait(POLL_SECONDS):
            if not SLOT.acquire(blocking=False):
                continue
            try:
                with closing(store.connect(path, existing=True)) as db:
                    source = db.execute("""SELECT * FROM imap_sources WHERE automatic=1 AND binding=? AND
                                           due<=unixepoch() AND lease<=unixepoch() ORDER BY due,rowid LIMIT 1""",
                                        (cfg.binding(account),)).fetchone()
                    if source:
                        synchronize(db, source, cfg, account)
            except store.Problem:
                pass  # The connection's status is available to its traveller.
            except Exception:
                logging.getLogger(__name__).error("No se pudo completar la lectura programada de IMAP.")
            finally:
                SLOT.release()
    thread = threading.Thread(target=work, name="trippanel-imap", daemon=True)
    thread.start()
    return stop, thread
