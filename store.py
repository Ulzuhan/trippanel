"""Modelo local de viajes, reservas y revisiones de TripPanel."""

import base64
import binascii
import hashlib
import json
import os
import re
import secrets
import sqlite3
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import i18n
import reconciliation

ROOT = Path(__file__).resolve().parent
FIXTURES = ROOT / "fixtures"
REPLAY = json.loads((FIXTURES / "replay-viaje.json").read_text())
VISITS = {"restaurant": i18n.mark("Restaurante"), "activity": i18n.mark("Actividad")}
TIMED_INTERVALS = {"car", *VISITS}
KINDS = {"flight", "ferry", "cruise", "stay", "transfer", "train", *TIMED_INTERVALS}
BOARDING_POINTS = {
    "flight": (("departureTerminal", i18n.mark("Terminal de salida"), "Departure terminal"),
               ("arrivalTerminal", i18n.mark("Terminal de llegada"), "Arrival terminal")),
    "ferry": (("departurePier", i18n.mark("Muelle de salida"), "Departure pier"),
              ("arrivalPier", i18n.mark("Muelle de llegada"), "Arrival pier")),
}


class Problem(Exception):
    """Error para quien usa la app. Con {variables}, `message` es la plantilla y los
    valores van aparte, para que i18n.py pueda traducir la plantilla."""

    def __init__(self, status, message, **values):
        super().__init__(message.format(**values) if values else message)
        self.status = status
        self.template = message
        self.values = values


def local_instant(day, clock, zone):
    """UTC para una hora local inequívoca. Los saltos y repeticiones quedan pendientes."""
    dt = datetime.fromisoformat(day + "T" + clock).replace(tzinfo=ZoneInfo(zone))
    try:
        utc = dt.astimezone(timezone.utc)
        local = utc.astimezone(dt.tzinfo)
    except OverflowError:
        return None
    if dt.utcoffset() != dt.replace(fold=1).utcoffset() or local != dt:
        return None
    return utc


def milestone_day(booking, key):
    if key == "arrive":
        return booking.get("arriveDate") or booking["date"]
    if key == "bagDropCloses":
        return booking.get("bagDropDate") or booking["date"]
    return booking["date"]


def booking_instants(bookings, member, zone):
    """Los hitos personales en UTC para ordenar Hoy y calcular el tiempo restante."""
    instants = {}
    for booking in bookings:
        if member not in booking["travelers"]:
            continue
        moments = {}
        for key in ("depart", "bagDropCloses", "arrive", "checkIn"):
            if clock := booking.get(key):
                day = milestone_day(booking, key)
                instant = local_instant(day, clock, zone)
                moments[key] = int(instant.timestamp()) if instant is not None else None
        instants[booking["id"]] = moments
    return instants


def proposal_instants(view):
    """Instantes hipotéticos de las propuestas vigentes que afectan al viajero."""
    bookings = {item["id"]: item for item in view["bookings"]}
    proposed = (
        {**bookings[change["booking"]], **change["patch"], "id": change["id"]}
        for change in view["changes"]
        if change["kind"] == "proposal" and change["status"] == "pending" and not change["patch"].get("cancelled")
        and change["booking"] in bookings and bookings[change["booking"]]["revision"] == change["base"]
    )
    return booking_instants(proposed, view["me"], view["timezone"])


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def key():
    return secrets.token_urlsafe(24)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def connect(path, *, existing=False, timeout=10):
    if existing:
        path = Path(path)
        # SQLite can fall back to read-only and create a read-only WAL/SHM on its first read.
        # Check before opening it so restoring the volume permissions also restores writes.
        if not os.access(path, os.W_OK) or not os.access(path.parent, os.W_OK | os.X_OK):
            raise sqlite3.OperationalError("El volumen de TripPanel no permite escritura.")
        for suffix in ("-wal", "-shm", "-journal"):
            sidecar = str(path) + suffix
            # SQLite creates and unlinks these as concurrent clients open and close.
            try:
                before = os.stat(sidecar)
                if os.access(sidecar, os.W_OK):
                    continue
                after = os.stat(sidecar)
            except FileNotFoundError:
                continue
            except OSError as exc:
                raise sqlite3.OperationalError("No se puede comprobar el diario de SQLite.") from exc
            if os.path.samestat(before, after) and before.st_ctime_ns == after.st_ctime_ns:
                raise sqlite3.OperationalError("El diario de SQLite no permite escritura.")
        path = path.absolute().as_uri() + "?mode=rw"
    db = sqlite3.connect(path, uri=existing, isolation_level=None, timeout=timeout)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def install_booking_archive(db):
    """The old name remains writable for releases that cannot distinguish archived legs."""
    with db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='bookings'").fetchone():
            # SQLite retargets the existing foreign keys and triggers in the same transaction.
            db.execute("ALTER TABLE bookings RENAME TO booking_records")
            db.execute("ALTER TABLE booking_records ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0")
        else:
            db.execute("""CREATE TABLE IF NOT EXISTS booking_records (
                trip TEXT REFERENCES trips, id TEXT, data TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL,
                cancelled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(trip,id))""")
        # Avoid JSON functions in this view. Recovery opens it with trusted_schema disabled.
        db.execute("""CREATE VIEW IF NOT EXISTS bookings AS
                      SELECT trip,id,data,revision,updated,rowid AS rowid FROM booking_records WHERE cancelled=0""")
        db.execute("""CREATE TRIGGER IF NOT EXISTS legacy_booking_insert INSTEAD OF INSERT ON bookings BEGIN
                      INSERT INTO booking_records(trip,id,data,revision,updated)
                      VALUES(NEW.trip,NEW.id,NEW.data,coalesce(NEW.revision,0),NEW.updated);
                      END""")
        db.execute("""CREATE TRIGGER IF NOT EXISTS legacy_booking_update INSTEAD OF UPDATE ON bookings BEGIN
                      UPDATE booking_records SET data=NEW.data,revision=NEW.revision,updated=NEW.updated
                      WHERE trip=OLD.trip AND id=OLD.id;
                      END""")
        db.execute("""CREATE TRIGGER IF NOT EXISTS legacy_booking_delete INSTEAD OF DELETE ON bookings BEGIN
                      DELETE FROM booking_records WHERE trip=OLD.trip AND id=OLD.id;
                      END""")
        # The old delete-trip implementation only sees active bookings.
        db.execute("""CREATE TRIGGER IF NOT EXISTS delete_booking_archive BEFORE DELETE ON trips BEGIN
                      DELETE FROM booking_records WHERE trip=OLD.id;
                      END""")


def initialize(db):
    db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS account_identities (
            issuer TEXT, subject TEXT, principal TEXT NOT NULL UNIQUE REFERENCES sessions, PRIMARY KEY(issuer,subject));
        CREATE TABLE IF NOT EXISTS account_sessions (
            token TEXT PRIMARY KEY, principal TEXT NOT NULL REFERENCES sessions, binding TEXT NOT NULL,
            sid TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS account_sessions_principal ON account_sessions(principal,binding,expires);
        CREATE TABLE IF NOT EXISTS login_attempts (
            state TEXT PRIMARY KEY,browser TEXT NOT NULL,binding TEXT NOT NULL,nonce TEXT NOT NULL,
            verifier TEXT NOT NULL,continuation TEXT NOT NULL,expires INTEGER NOT NULL,
            claimed INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS account_revocations (
            issuer TEXT,client TEXT,jti TEXT,subject TEXT NOT NULL,sid TEXT NOT NULL,issued INTEGER NOT NULL,
            received INTEGER NOT NULL,PRIMARY KEY(issuer,client,jti));
        CREATE TABLE IF NOT EXISTS trips (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, zone TEXT NOT NULL,
            demo INTEGER NOT NULL, owner TEXT NOT NULL, share TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS members (
            trip TEXT REFERENCES trips, id TEXT, name TEXT NOT NULL, role TEXT NOT NULL,
            session TEXT REFERENCES sessions, invite TEXT UNIQUE,
            PRIMARY KEY(trip,id), UNIQUE(trip,session));
        CREATE INDEX IF NOT EXISTS joined_trips ON members(session,trip) WHERE session IS NOT NULL;
    """)
    install_booking_archive(db)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS wallet_files (sha TEXT PRIMARY KEY, content BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS booking_wallets (
            trip TEXT NOT NULL,booking TEXT NOT NULL,principal TEXT NOT NULL REFERENCES sessions,
            version INTEGER NOT NULL,apple TEXT REFERENCES wallet_files,google TEXT,
            PRIMARY KEY(trip,booking,principal),FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE INDEX IF NOT EXISTS wallet_file_refs ON booking_wallets(apple) WHERE apple IS NOT NULL;
        CREATE TABLE IF NOT EXISTS flight_outcomes (
            trip TEXT NOT NULL, booking TEXT NOT NULL, principal TEXT NOT NULL REFERENCES sessions,
            state TEXT NOT NULL CHECK(state IN ('pending','flown','missed')), revision INTEGER NOT NULL,
            version INTEGER NOT NULL, PRIMARY KEY(trip,booking,principal),
            FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS documents (
            trip TEXT, booking TEXT, name TEXT NOT NULL, content BLOB NOT NULL,
            PRIMARY KEY(trip,booking), FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS booking_documents (
            trip TEXT NOT NULL, booking TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
            name TEXT NOT NULL, content BLOB NOT NULL, readers TEXT NOT NULL,
            version INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(trip,id),
            FOREIGN KEY(trip,booking) REFERENCES booking_records ON DELETE CASCADE,
            FOREIGN KEY(trip,owner) REFERENCES members ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS booking_document_list ON booking_documents(trip,booking,owner);
        CREATE TABLE IF NOT EXISTS booking_document_requests (
            trip TEXT NOT NULL, member TEXT NOT NULL, request TEXT NOT NULL, sha TEXT NOT NULL,
            document TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(trip,member,request),
            FOREIGN KEY(trip,document) REFERENCES booking_documents ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS booking_submissions (
            trip TEXT NOT NULL, member TEXT NOT NULL, request TEXT NOT NULL, sha TEXT NOT NULL, booking TEXT NOT NULL,
            PRIMARY KEY(trip,member,request), FOREIGN KEY(trip,member) REFERENCES members,
            FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS trip_duplicates (
            source TEXT,member TEXT,request TEXT,intent TEXT NOT NULL,destination TEXT NOT NULL REFERENCES trips,
            PRIMARY KEY(source,member,request),FOREIGN KEY(source,member) REFERENCES members);
        CREATE TABLE IF NOT EXISTS planned_bookings (
            trip TEXT REFERENCES trips,id TEXT,fields TEXT NOT NULL,booking TEXT,confirmed_by TEXT,confirmation_sha TEXT,
            discarded INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(trip,id),FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS checklist_templates (
            principal TEXT REFERENCES sessions,id TEXT,name TEXT NOT NULL,intent TEXT NOT NULL,items TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(principal,id));
        CREATE TABLE IF NOT EXISTS checklist_template_uses (
            trip TEXT REFERENCES trips,principal TEXT,template TEXT,PRIMARY KEY(trip,principal,template),
            FOREIGN KEY(principal,template) REFERENCES checklist_templates);
        CREATE TABLE IF NOT EXISTS imports (
            id TEXT PRIMARY KEY, trip TEXT NOT NULL, member TEXT NOT NULL, sha TEXT NOT NULL,
            ext TEXT NOT NULL, content BLOB, evidence TEXT NOT NULL, fields TEXT NOT NULL,
            booking TEXT, created INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(trip,member,sha),
            FOREIGN KEY(trip,member) REFERENCES members, FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS pasted_sources (
            id TEXT PRIMARY KEY, trip TEXT NOT NULL, member TEXT NOT NULL, sha TEXT NOT NULL,
            original TEXT NOT NULL, url TEXT NOT NULL, booking TEXT, created INTEGER NOT NULL DEFAULT (unixepoch()),
            UNIQUE(trip,member,sha), UNIQUE(trip,booking), FOREIGN KEY(trip,member) REFERENCES members,
            FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE INDEX IF NOT EXISTS pending_pastes_by_date ON pasted_sources(created) WHERE booking IS NULL;
        CREATE TABLE IF NOT EXISTS multileg_paste_text (
            source TEXT PRIMARY KEY REFERENCES pasted_sources(id) ON DELETE CASCADE,
            original TEXT NOT NULL, url TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS pending_documents_by_member ON imports(trip,member,created DESC,id DESC)
            WHERE booking IS NULL;
        CREATE INDEX IF NOT EXISTS pending_sources_by_member ON pasted_sources(trip,member,created DESC,id DESC)
            WHERE booking IS NULL;
        CREATE TABLE IF NOT EXISTS import_batches (
            id TEXT PRIMARY KEY, trip TEXT NOT NULL, member TEXT NOT NULL, digest TEXT NOT NULL,
            created INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(trip,member,digest),
            FOREIGN KEY(trip,member) REFERENCES members);
        CREATE INDEX IF NOT EXISTS batch_expiry ON import_batches(created);
        CREATE TABLE IF NOT EXISTS import_batch_files (
            batch TEXT NOT NULL REFERENCES import_batches ON DELETE CASCADE, slot INTEGER NOT NULL,
            name TEXT NOT NULL, size INTEGER NOT NULL, sha TEXT NOT NULL, receipt TEXT,
            entries INTEGER NOT NULL DEFAULT 0, issues INTEGER NOT NULL DEFAULT 0,
            error TEXT NOT NULL DEFAULT '', retryable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(batch,slot));
        CREATE TABLE IF NOT EXISTS migration_fields (
            source TEXT PRIMARY KEY REFERENCES pasted_sources(id) ON DELETE CASCADE,
            format TEXT NOT NULL, label TEXT NOT NULL, fields TEXT NOT NULL, fingerprint TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS tripit_stay_sources (
            source TEXT PRIMARY KEY REFERENCES pasted_sources(id) ON DELETE CASCADE, checkout_sha TEXT NOT NULL,
            arrival_hash TEXT NOT NULL, checkout_hash TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS tripit_checkout_by_sha ON tripit_stay_sources(checkout_sha);
        CREATE TABLE IF NOT EXISTS migration_draft_aliases (
            id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES pasted_sources(id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS assistant_keys (
            id TEXT PRIMARY KEY, trip TEXT, member TEXT, label TEXT NOT NULL, secret TEXT NOT NULL UNIQUE,
            scopes TEXT NOT NULL, expires INTEGER NOT NULL, FOREIGN KEY(trip,member) REFERENCES members);
        CREATE TABLE IF NOT EXISTS assistant_requests (
            trip TEXT, member TEXT, tool TEXT, request TEXT, sha TEXT NOT NULL, result TEXT NOT NULL,
            PRIMARY KEY(trip,member,tool,request), FOREIGN KEY(trip,member) REFERENCES members);
        CREATE TABLE IF NOT EXISTS assistant_credentials (
            id TEXT PRIMARY KEY, principal TEXT NOT NULL REFERENCES sessions, trip TEXT REFERENCES trips,
            label TEXT NOT NULL, secret TEXT UNIQUE, scopes TEXT NOT NULL, expires INTEGER NOT NULL,
            binding TEXT NOT NULL, subject TEXT, sid TEXT, sealed BLOB, renewed INTEGER, suspended TEXT,
            used INTEGER, created INTEGER NOT NULL DEFAULT (unixepoch()));
        CREATE INDEX IF NOT EXISTS assistant_credentials_principal ON assistant_credentials(principal,trip);
        CREATE TABLE IF NOT EXISTS mcp_grants (
            credential TEXT PRIMARY KEY REFERENCES assistant_credentials ON DELETE CASCADE,
            client TEXT NOT NULL, redirect TEXT NOT NULL, resource TEXT NOT NULL,
            challenge TEXT NOT NULL, code TEXT UNIQUE, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_account_requests (
            credential TEXT REFERENCES assistant_credentials ON DELETE CASCADE, tool TEXT, request TEXT,
            sha TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(credential,tool,request));
        CREATE TABLE IF NOT EXISTS assistant_authorizations (
            state TEXT PRIMARY KEY REFERENCES login_attempts ON DELETE CASCADE,
            principal TEXT NOT NULL REFERENCES sessions, trip TEXT REFERENCES trips,
            label TEXT NOT NULL, scopes TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS mail_aliases (
            trip TEXT, member TEXT, address TEXT NOT NULL UNIQUE, PRIMARY KEY(trip,member),
            FOREIGN KEY(trip,member) REFERENCES members);
        CREATE TABLE IF NOT EXISTS imap_sources (
            id TEXT PRIMARY KEY,trip TEXT NOT NULL,member TEXT NOT NULL,principal TEXT NOT NULL REFERENCES sessions,
            binding TEXT NOT NULL,username TEXT NOT NULL,folder TEXT NOT NULL,sealed BLOB NOT NULL,automatic INTEGER NOT NULL,
            epoch INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,checked INTEGER NOT NULL DEFAULT 0,
            processed INTEGER NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,issue TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT '',due INTEGER NOT NULL DEFAULT 0,claim TEXT,lease INTEGER NOT NULL DEFAULT 0,
            UNIQUE(trip,member),FOREIGN KEY(trip,member) REFERENCES members);
        CREATE INDEX IF NOT EXISTS imap_due ON imap_sources(binding,due) WHERE automatic=1;
        CREATE TABLE IF NOT EXISTS mail_rules (
            trip TEXT, member TEXT, booking TEXT, sender TEXT NOT NULL,
            PRIMARY KEY(trip,member,booking), FOREIGN KEY(trip,member) REFERENCES members,
            FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS mail_receipts (
            id TEXT PRIMARY KEY, trip TEXT NOT NULL, member TEXT NOT NULL, sha TEXT NOT NULL,
            message_id TEXT NOT NULL, sender TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
            verified INTEGER NOT NULL, received TEXT NOT NULL, state TEXT NOT NULL,
            booking TEXT, change_id TEXT, UNIQUE(trip,member,sha),
            FOREIGN KEY(trip,member) REFERENCES members, FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE INDEX IF NOT EXISTS receipt_by_change ON mail_receipts(trip,change_id) WHERE change_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS mail_files (
            receipt TEXT REFERENCES mail_receipts ON DELETE CASCADE, idx INTEGER NOT NULL,
            ext TEXT NOT NULL, name TEXT NOT NULL, sha TEXT NOT NULL, content BLOB NOT NULL,
            PRIMARY KEY(receipt,idx));
        CREATE TABLE IF NOT EXISTS booking_places (
            trip TEXT, booking TEXT, slot TEXT, lat REAL, lon REAL, version INTEGER NOT NULL,
            PRIMARY KEY(trip,booking,slot), FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS connection_estimates (
            trip TEXT, arriving TEXT, departing TEXT, minimum INTEGER, maximum INTEGER, source TEXT,
            version INTEGER NOT NULL, PRIMARY KEY(trip,arriving,departing),
            FOREIGN KEY(trip,arriving) REFERENCES booking_records, FOREIGN KEY(trip,departing) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS ideas (
            trip TEXT, id TEXT, owner TEXT NOT NULL, name TEXT NOT NULL, day TEXT NOT NULL,
            note TEXT NOT NULL, lat REAL, lon REAL, shared INTEGER NOT NULL, version INTEGER NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(trip,id), FOREIGN KEY(trip,owner) REFERENCES members);
        CREATE TABLE IF NOT EXISTS idea_votes (
            trip TEXT,idea TEXT,member TEXT,choice TEXT NOT NULL CHECK(choice IN ('yes','no')),
            PRIMARY KEY(trip,idea,member), FOREIGN KEY(trip,idea) REFERENCES ideas,
            FOREIGN KEY(trip,member) REFERENCES members);
        CREATE TRIGGER IF NOT EXISTS reset_idea_votes AFTER UPDATE OF version ON ideas
        WHEN NEW.version!=OLD.version BEGIN
            DELETE FROM idea_votes WHERE trip=NEW.trip AND idea=NEW.id;
        END;
        CREATE TABLE IF NOT EXISTS checklist (
            trip TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL,
            name TEXT NOT NULL, day TEXT NOT NULL, shared INTEGER NOT NULL, assignee TEXT,
            done INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(trip,id), FOREIGN KEY(trip,owner) REFERENCES members,
            FOREIGN KEY(trip,assignee) REFERENCES members);
        CREATE TABLE IF NOT EXISTS costs (
            trip TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
            day TEXT NOT NULL, booking TEXT, currency TEXT NOT NULL, units INTEGER NOT NULL,
            digits INTEGER NOT NULL, shared INTEGER NOT NULL, version INTEGER NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(trip,id),
            FOREIGN KEY(trip,owner) REFERENCES members, FOREIGN KEY(trip,booking) REFERENCES booking_records);
        CREATE TABLE IF NOT EXISTS trip_notes (
            seq INTEGER PRIMARY KEY, trip TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
            title TEXT NOT NULL, body TEXT NOT NULL, day TEXT NOT NULL, shared INTEGER NOT NULL,
            version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
            UNIQUE(trip,id), FOREIGN KEY(trip,owner) REFERENCES members);
        CREATE INDEX IF NOT EXISTS trip_notes_by_trip ON trip_notes(trip,seq) WHERE deleted=0;
        CREATE TABLE IF NOT EXISTS changes (
            trip TEXT REFERENCES trips, id TEXT, booking TEXT, kind TEXT NOT NULL, subject TEXT NOT NULL,
            body TEXT NOT NULL, source TEXT NOT NULL, received TEXT NOT NULL, base INTEGER,
            patch TEXT NOT NULL, previous TEXT NOT NULL, status TEXT NOT NULL, actor TEXT, PRIMARY KEY(trip,id));
        CREATE TABLE IF NOT EXISTS notices (
            trip TEXT, change_id TEXT, member TEXT, PRIMARY KEY(trip,change_id,member),
            FOREIGN KEY(trip,change_id) REFERENCES changes);
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id TEXT PRIMARY KEY, trip TEXT NOT NULL, member TEXT NOT NULL, principal TEXT NOT NULL,
            device TEXT NOT NULL, binding TEXT NOT NULL, grant_token TEXT REFERENCES account_sessions ON DELETE CASCADE,
            endpoint TEXT NOT NULL, public_key BLOB NOT NULL, auth_secret BLOB NOT NULL, vapid TEXT NOT NULL,
            lead INTEGER NOT NULL, changes INTEGER NOT NULL, kinds TEXT NOT NULL, UNIQUE(trip,member,device),
            FOREIGN KEY(trip,member) REFERENCES members);
        CREATE INDEX IF NOT EXISTS push_by_endpoint ON push_subscriptions(endpoint);
        CREATE INDEX IF NOT EXISTS push_by_grant ON push_subscriptions(grant_token);
        CREATE TABLE IF NOT EXISTS push_outbox (
            id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
            subscription TEXT NOT NULL REFERENCES push_subscriptions ON DELETE CASCADE,
            kind TEXT NOT NULL, ref TEXT NOT NULL, booking TEXT NOT NULL, deadline INTEGER NOT NULL,
            state TEXT NOT NULL DEFAULT 'queued', available INTEGER NOT NULL DEFAULT 0,
            attempts INTEGER NOT NULL DEFAULT 0, UNIQUE(subscription,kind,ref));
        CREATE INDEX IF NOT EXISTS push_due ON push_outbox(state,available);
        CREATE INDEX IF NOT EXISTS push_expiry ON push_outbox(deadline);
        -- Earlier recovery clients delete Account sessions with foreign keys disabled.
        CREATE TRIGGER IF NOT EXISTS purge_session_push AFTER DELETE ON account_sessions BEGIN
            DELETE FROM push_outbox WHERE subscription IN
                (SELECT id FROM push_subscriptions WHERE grant_token=OLD.token);
            DELETE FROM push_subscriptions WHERE grant_token=OLD.token;
        END;
        CREATE TRIGGER IF NOT EXISTS push_confirmed_change AFTER INSERT ON notices BEGIN
            INSERT OR IGNORE INTO push_outbox(subscription,kind,ref,booking,deadline)
            SELECT s.id,'change',NEW.change_id,c.booking,unixepoch()+86400
            FROM push_subscriptions s JOIN changes c ON c.trip=s.trip AND c.id=NEW.change_id
            WHERE s.trip=NEW.trip AND s.member=NEW.member AND s.changes=1;
        END;
        CREATE TABLE IF NOT EXISTS email_subscriptions (
            id TEXT PRIMARY KEY,trip TEXT NOT NULL,member TEXT NOT NULL,binding TEXT NOT NULL,principal TEXT NOT NULL,
            address TEXT NOT NULL,verified INTEGER NOT NULL,proof TEXT NOT NULL,expires INTEGER NOT NULL,
            lead INTEGER NOT NULL,changes INTEGER NOT NULL,kinds TEXT NOT NULL,UNIQUE(trip,member),
            FOREIGN KEY(trip,member) REFERENCES members);
        -- Idioma de cada aviso, aparte: las versiones anteriores insertan suscripciones sin
        -- lista de columnas. Sin fila, español. Los disparadores la limpian también cuando
        -- una versión anterior borra la suscripción.
        CREATE TABLE IF NOT EXISTS notification_languages (
            kind TEXT NOT NULL, subscription TEXT NOT NULL, lang TEXT NOT NULL, PRIMARY KEY(kind,subscription));
        CREATE TRIGGER IF NOT EXISTS forget_email_language AFTER DELETE ON email_subscriptions BEGIN
            DELETE FROM notification_languages WHERE kind='email' AND subscription=OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS forget_push_language AFTER DELETE ON push_subscriptions BEGIN
            DELETE FROM notification_languages WHERE kind='push' AND subscription=OLD.id;
        END;
        CREATE TABLE IF NOT EXISTS email_requests (principal TEXT,recipient TEXT,created INTEGER);
        CREATE TABLE IF NOT EXISTS email_outbox (
            id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))), subscription TEXT NOT NULL,
            kind TEXT NOT NULL,ref TEXT NOT NULL,booking TEXT,content TEXT NOT NULL DEFAULT '',
            deadline INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'queued',available INTEGER NOT NULL DEFAULT 0,
            UNIQUE(subscription,kind,ref),FOREIGN KEY(subscription) REFERENCES email_subscriptions ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS email_due ON email_outbox(state,available);
        -- A rolled-back scheduler sees rail journeys as transfers. A transfer
        -- subscription alone must never enqueue a rail reminder.
        CREATE TRIGGER IF NOT EXISTS rail_reminder_opt_in BEFORE INSERT ON email_outbox
        WHEN NEW.kind='reminder' AND EXISTS (
            SELECT 1 FROM email_subscriptions s JOIN bookings b ON b.trip=s.trip AND b.id=NEW.booking
            WHERE s.id=NEW.subscription AND json_extract(b.data,'$.transportMode')='rail'
            AND NOT EXISTS (SELECT 1 FROM json_each(s.kinds) WHERE value='train')
        ) BEGIN SELECT RAISE(IGNORE); END;
        CREATE TRIGGER IF NOT EXISTS remove_unsubscribed_rail_reminders AFTER UPDATE OF kinds ON email_subscriptions
        WHEN OLD.kinds!=NEW.kinds AND NOT EXISTS (SELECT 1 FROM json_each(NEW.kinds) WHERE value='train')
        BEGIN
            DELETE FROM email_outbox WHERE subscription=NEW.id AND kind='reminder' AND state='queued'
            AND booking IN (SELECT id FROM bookings WHERE trip=NEW.trip AND json_extract(data,'$.transportMode')='rail');
        END;
        CREATE TRIGGER IF NOT EXISTS email_confirmed_change AFTER INSERT ON notices BEGIN
            INSERT OR IGNORE INTO email_outbox(subscription,kind,ref,booking,deadline)
            SELECT s.id,'change',NEW.change_id,c.booking,unixepoch()+86400
            FROM email_subscriptions s JOIN changes c ON c.trip=s.trip AND c.id=NEW.change_id
            WHERE s.trip=NEW.trip AND s.member=NEW.member AND s.verified=1 AND s.changes=1;
        END;
        CREATE TRIGGER IF NOT EXISTS visit_reminder_opt_in BEFORE INSERT ON email_outbox
        WHEN NEW.kind='reminder' AND EXISTS (
            SELECT 1 FROM email_subscriptions s JOIN bookings b ON b.trip=s.trip AND b.id=NEW.booking
            WHERE s.id=NEW.subscription AND json_extract(b.data,'$.visitKind') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM json_each(s.kinds) WHERE value=json_extract(b.data,'$.visitKind'))
        ) BEGIN SELECT RAISE(IGNORE); END;
        CREATE TRIGGER IF NOT EXISTS rental_reminder_opt_in BEFORE INSERT ON email_outbox
        WHEN NEW.kind='reminder' AND EXISTS (
            SELECT 1 FROM email_subscriptions s JOIN bookings b ON b.trip=s.trip AND b.id=NEW.booking
            WHERE s.id=NEW.subscription AND json_extract(b.data,'$.transportMode')='rental'
            AND (NEW.ref NOT IN (NEW.booking||':pickup:'||NEW.deadline, NEW.booking||':return:'||NEW.deadline)
                OR NOT EXISTS (SELECT 1 FROM json_each(s.kinds) WHERE value='car'))
        ) BEGIN SELECT RAISE(IGNORE); END;
        CREATE TRIGGER IF NOT EXISTS remove_unsubscribed_rental_reminders AFTER UPDATE OF kinds ON email_subscriptions
        WHEN OLD.kinds!=NEW.kinds AND NOT EXISTS (SELECT 1 FROM json_each(NEW.kinds) WHERE value='car') BEGIN
            DELETE FROM email_outbox WHERE subscription=NEW.id AND kind='reminder' AND state='queued'
            AND booking IN (SELECT id FROM bookings WHERE trip=NEW.trip AND json_extract(data,'$.transportMode')='rental');
        END;
        CREATE TRIGGER IF NOT EXISTS remove_unsubscribed_visit_reminders AFTER UPDATE OF kinds ON email_subscriptions
        WHEN OLD.kinds!=NEW.kinds BEGIN
            DELETE FROM email_outbox WHERE subscription=NEW.id AND kind='reminder' AND state='queued'
            AND booking IN (SELECT id FROM bookings WHERE trip=NEW.trip AND json_extract(data,'$.visitKind') IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM json_each(NEW.kinds) WHERE value=json_extract(bookings.data,'$.visitKind')));
        END;
    """)
    # v0.3 kept one credential per member in assistant_keys. Move them once: after a
    # rollback, an older release finds that table empty and grants nothing.
    db.execute("BEGIN IMMEDIATE")
    db.execute("""
        INSERT OR IGNORE INTO assistant_credentials(id,principal,trip,label,secret,scopes,expires,binding)
        SELECT k.id,m.session,k.trip,k.label,k.secret,k.scopes,k.expires,'local'
        FROM assistant_keys k JOIN members m ON m.trip=k.trip AND m.id=k.member
        WHERE m.session IS NOT NULL AND k.expires>unixepoch()
    """)
    db.execute("DELETE FROM assistant_keys")
    db.execute("COMMIT")
    # A previous release can leave superseded proposals pending, including after a rollback.
    db.execute("""
        UPDATE changes SET status='closed'
        WHERE status='pending' AND EXISTS (
            SELECT 1 FROM booking_records b WHERE b.trip=changes.trip AND b.id=changes.booking
            AND (b.cancelled=1 OR b.revision>changes.base))
    """)
    # An older release reads flightNumber directly when sharing the itinerary.
    # Repeat on startup in case a rollback allowed new duplicates to be stored.
    db.create_function("itinerary_flight_number", 3, itinerary_flight_number, deterministic=True)
    db.execute("""
        UPDATE booking_records SET data=json_set(data,'$.flightNumber','')
        WHERE json_extract(data,'$.kind')='flight' AND json_extract(data,'$.flightNumber')!=''
          AND itinerary_flight_number(json_extract(data,'$.flightNumber'),
                                      json_extract(data,'$.private.locator'),
                                      json_extract(data,'$.private.groupLocator'))=''
    """)
    # An older scheduler reads these rows as ferries. Keep each channel's opt-in
    # effective across a rollback, including reminders queued before an opt-out.
    for channel in ("email", "push"):
        db.executescript(f"""
            CREATE TRIGGER IF NOT EXISTS {channel}_skip_cancelled BEFORE INSERT ON {channel}_outbox
            WHEN NEW.kind='reminder' AND EXISTS (
                SELECT 1 FROM {channel}_subscriptions s JOIN booking_records b ON b.trip=s.trip AND b.id=NEW.booking
                WHERE s.id=NEW.subscription AND b.cancelled=1
            ) BEGIN SELECT RAISE(IGNORE); END;
            CREATE TRIGGER IF NOT EXISTS {channel}_cruise_opt_in BEFORE INSERT ON {channel}_outbox
            WHEN NEW.kind='reminder' AND EXISTS (
                SELECT 1 FROM {channel}_subscriptions s JOIN bookings b ON b.trip=s.trip AND b.id=NEW.booking
                WHERE s.id=NEW.subscription AND json_extract(b.data,'$.transportMode')='cruise'
                AND NOT EXISTS (SELECT 1 FROM json_each(s.kinds) WHERE value='cruise')
            ) BEGIN SELECT RAISE(IGNORE); END;
            CREATE TRIGGER IF NOT EXISTS {channel}_cruise_opt_out AFTER UPDATE OF kinds ON {channel}_subscriptions
            WHEN OLD.kinds!=NEW.kinds AND NOT EXISTS (SELECT 1 FROM json_each(NEW.kinds) WHERE value='cruise')
            BEGIN
                DELETE FROM {channel}_outbox WHERE subscription=NEW.id AND kind='reminder' AND state='queued'
                AND booking IN (SELECT id FROM bookings WHERE trip=NEW.trip AND json_extract(data,'$.transportMode')='cruise');
            END;
        """)


def field(data, name, *, limit=160, required=False):
    value = data.get(name, "")
    if (
        not isinstance(value, str)
        or len(value) > limit
        or any((ord(c) < 32 and c not in "\r\n\t") or 0xD800 <= ord(c) <= 0xDFFF for c in value)
    ):
        raise Problem(400, "Campo no válido.")
    value = " ".join(value.split())
    if required and not value:
        raise Problem(400, "Completa los campos obligatorios.")
    return value


def time_field(data, name, required=False):
    value = field(data, name, required=required)
    if value and not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise Problem(400, "Usa una hora válida en formato HH:MM.")
    return value


def booking_url(value):
    if value == "":
        return ""
    error = "Introduce un enlace completo http o https, sin espacios ni credenciales."
    if not isinstance(value, str) or len(value) > 2048 or re.search(r"[\s\\\x00-\x1f\x7f-\x9f\ud800-\udfff]", value):
        raise Problem(400, error)
    try:
        url = urlsplit(value)
        valid = url.scheme in ("https", "http") and url.hostname and url.username is None
        if not valid or url.port == 0:
            raise ValueError
    except ValueError:
        raise Problem(400, error)
    return value


# Fixed order of the buttons. "booking" lives in private.url, which earlier releases already show.
LINK_KINDS = ("booking", "checkin", "directions", "source")
# Mailbox and account pages only open for whoever contributed the booking.
ACCOUNT_LINK_HOSTS = ("mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com",
                      "mail.yahoo.com", "mail.proton.me", "tripit.com")


def account_link(value):
    url = urlsplit(value)
    host = url.hostname or ""
    if host in ("icloud.com", "www.icloud.com"):
        return url.path == "/mail" or url.path.startswith("/mail/")
    return any(host == known or host.endswith("." + known) for known in ACCOUNT_LINK_HOSTS)


def booking_links(data):
    """Validated links by kind. A link to a mailbox or an account becomes the source link."""
    links = data.get("links") or []
    if not isinstance(links, list) or len(links) > len(LINK_KINDS):
        raise Problem(400, "Indica como mucho un enlace de cada tipo: reserva, check-in, cómo llegar y fuente.")
    chosen = {}
    if url := booking_url(data.get("url", "")):
        chosen["booking"] = url
    for link in links:
        if not isinstance(link, dict) or link.keys() != {"kind", "url"} or link["kind"] not in LINK_KINDS \
                or not booking_url(link["url"]):
            raise Problem(400, "Cada enlace necesita un tipo conocido y una dirección.")
        if chosen.setdefault(link["kind"], link["url"]) != link["url"]:
            raise Problem(400, "Indica como mucho un enlace de cada tipo: reserva, check-in, cómo llegar y fuente.")
    result = {}
    for kind in LINK_KINDS:
        if kind in chosen:
            target = "source" if account_link(chosen[kind]) else kind
            if result.setdefault(target, chosen[kind]) != chosen[kind]:
                raise Problem(400, "Solo cabe un enlace a tu correo o a tu cuenta por reserva.")
    return result


def visible_links(booking, person):
    """Hide the source link from everyone but its contributor, including account links saved as the booking link."""
    private = booking["private"]
    links = private.pop("links", [])
    if private.get("url") and account_link(private["url"]):
        legacy = private.pop("url")
        if not any(link["kind"] == "source" for link in links):
            links.append({"kind": "source", "url": legacy})
    if person != booking.get("contributor"):
        links = [link for link in links if link["kind"] != "source"]
    if links:
        private["links"] = sorted(links, key=lambda link: LINK_KINDS.index(link["kind"]))


def source_link_count(db, trip, ids):
    marks = ",".join("?" * len(ids))
    return db.execute(
        f"""SELECT count(*) FROM bookings b, json_each(b.data, '$.private.links') l
            WHERE b.trip=? AND b.id IN ({marks}) AND json_extract(l.value, '$.kind')='source'""",
        (trip, *ids),
    ).fetchone()[0]


def get_member(db, trip, session):
    member = db.execute(
        "SELECT * FROM members WHERE trip=? AND session=?", (trip, session)
    ).fetchone()
    if not member:
        raise Problem(404, "Viaje no disponible.")
    return member


def owner_only(db, trip, member, action="access"):
    owner = db.execute("SELECT owner FROM trips WHERE id=?", (trip,)).fetchone()[0]
    if member["id"] == owner:
        return
    # Frases completas, que se traducen mejor que un trozo de frase.
    if action == "delete":
        raise Problem(403, "Solo quien creó el viaje puede borrarlo.")
    if action == "details":
        raise Problem(403, "Solo quien creó el viaje puede cambiar sus datos.")
    raise Problem(403, "Solo quien creó el viaje puede gestionar el acceso.")


def checked_day(day, zone):
    try:
        day = date.fromisoformat(day).isoformat()
        ZoneInfo(zone)
    except (ValueError, ZoneInfoNotFoundError):
        raise Problem(400, "Comprueba la fecha y la zona horaria.")
    return day


def create_trip(db, session, data, demo=False):
    trip = key()
    if demo:
        title, day, zone, owner = (
            "Filipinas",
            REPLAY["date"],
            REPLAY["timezone"],
            "alex",
        )
        people = [(m["id"], m["id"].capitalize(), m["role"]) for m in REPLAY["members"]]
    else:
        title = field(data, "title", required=True)
        zone = field(data, "timezone", required=True)
        day = checked_day(field(data, "date", required=True), zone)
        owner = key()
        people = [(owner, field(data, "name", required=True), "reviewer")]
    db.execute(
        "INSERT INTO trips VALUES(?,?,?,?,?,?,NULL)",
        (trip, title, day, zone, int(demo), owner),
    )
    for person, name, role in people:
        db.execute(
            "INSERT INTO members VALUES(?,?,?,?,?,NULL)",
            (trip, person, name, role, session if person == owner else None),
        )
    if demo:
        for booking in REPLAY["bookings"]:
            file = booking.get("private", {}).get("attachment")
            insert_booking(
                db, trip, booking, day, (FIXTURES / file).read_bytes() if file else None
            )
    return trip


def invitation(db, trip, member, data):
    owner_only(db, trip, member)
    person = field(data, "member")
    token = key()
    if person:
        updated = db.execute(
            "UPDATE members SET invite=? WHERE trip=? AND id=? AND session IS NULL",
            (digest(token), trip, person),
        ).rowcount
        if not updated:
            raise Problem(409, "Esa persona ya se ha unido o no pertenece al viaje.")
    else:
        name = field(data, "name", required=True)
        role = field(data, "role")
        if role not in {"viewer", "contributor", "reviewer"}:
            raise Problem(400, "Rol no válido.")
        db.execute(
            "INSERT INTO members VALUES(?,?,?,?,NULL,?)",
            (trip, key(), name, role, digest(token)),
        )
    return token


def join(db, session, token):
    member = db.execute(
        "SELECT * FROM members WHERE invite=?", (digest(token),)
    ).fetchone()
    if not member:
        raise Problem(404, "La invitación ya se usó o no está disponible.")
    if db.execute(
        "SELECT 1 FROM members WHERE trip=? AND session=?", (member["trip"], session)
    ).fetchone():
        raise Problem(409, "Ya formas parte del viaje con esta sesión.")
    db.execute(
        "UPDATE members SET session=?, invite=NULL WHERE invite=?",
        (session, digest(token)),
    )
    return member["trip"]


# Contenido con horas en la zona del viaje: mientras exista, cambiar la zona movería esas horas.
ZONED_CONTENT = ("bookings", "planned_bookings", "changes", "ideas", "imports", "import_batches", "pasted_sources")


def update_trip(db, trip, member, data):
    owner_only(db, trip, member, "details")
    info = db.execute("SELECT * FROM trips WHERE id=?", (trip,)).fetchone()
    if info["demo"]:
        raise Problem(409, "El viaje de ejemplo no se puede editar.")
    title = field(data, "title") or info["title"]
    zone = field(data, "timezone") or info["zone"]
    day = checked_day(field(data, "date") or info["day"], zone)
    if zone != info["zone"] and any(
        db.execute(f"SELECT 1 FROM {table} WHERE trip=? LIMIT 1", (trip,)).fetchone()
        for table in ZONED_CONTENT
    ):
        raise Problem(
            409,
            "La zona horaria solo se puede cambiar antes de añadir reservas, ideas o importaciones: cambiarla movería sus horas.",
        )
    db.execute("UPDATE trips SET title=?, day=?, zone=? WHERE id=?", (title, day, zone, trip))
    return {"title": title, "date": day, "timezone": zone}


# Tablas con columna trip, de hijas a madres. Lo que cuelga de ellas sin esa columna se va en
# cascada: salidas de avisos, ficheros de lotes, adjuntos de correo y borradores pegados.
# La prueba de guarda falla si aparece una tabla con viaje que no esté aquí.
TRIP_TABLES = (
    "assistant_requests", "assistant_keys", "assistant_credentials", "assistant_authorizations", "booking_places", "booking_submissions", "booking_wallets",
    "booking_document_requests", "booking_documents",
    "flight_outcomes", "connection_estimates", "documents", "notices", "changes", "checklist_template_uses",
    "checklist", "costs", "idea_votes", "ideas", "email_subscriptions", "push_subscriptions", "imap_sources",
    "import_batches", "imports", "mail_receipts", "mail_aliases", "mail_rules", "pasted_sources",
    "planned_bookings", "trip_notes", "booking_records", "members",
)


def delete_trip(db, trip, member, title):
    """Borra el viaje y todo lo suyo. `title` confirma que se borra el viaje que se ve."""
    owner_only(db, trip, member, "delete")
    if field({"title": title}, "title") != db.execute("SELECT title FROM trips WHERE id=?", (trip,)).fetchone()[0]:
        raise Problem(400, "Escribe el nombre exacto del viaje para borrarlo.")
    # Las claves se comprueban al confirmar: si algo siguiera apuntando al viaje, no se borra nada.
    db.execute("PRAGMA defer_foreign_keys=ON")
    db.execute("DELETE FROM trip_duplicates WHERE source=? OR destination=?", (trip, trip))
    for table in TRIP_TABLES:
        db.execute(f"DELETE FROM {table} WHERE trip=?", (trip,))
    db.execute("DELETE FROM trips WHERE id=?", (trip,))
    db.execute(
        "DELETE FROM wallet_files WHERE NOT EXISTS (SELECT 1 FROM booking_wallets WHERE apple=wallet_files.sha)"
    )


def itinerary_flight_number(number, locator, group_locator):
    """Conserva el texto del vuelo salvo que sea un localizador de la reserva."""
    if not number:
        return ""

    def compact(value):
        return re.sub(r"[\s-]", "", value or "").upper()

    code = compact(number)
    return "" if code in (compact(locator), compact(group_locator)) else number


def separate_flight_number(booking):
    if booking.get("flightNumber"):
        private = booking.get("private", {})
        booking["flightNumber"] = itinerary_flight_number(
            booking["flightNumber"], private.get("locator"), private.get("groupLocator")
        )


def stored_cutoff(fields):
    # v0.8 interprets every bare closing time as occurring on departure day.
    # Keep an earlier deadline in its own field, including in pending proposals.
    result = dict(fields)
    if fields.get("bagDropDate") and fields.get("bagDropCloses"):
        result.update(previousDayBagDrop=fields["bagDropCloses"], bagDropCloses="")
    elif "bagDropDate" in fields:
        result["previousDayBagDrop"] = ""
    return result


def unpack_cutoff(fields):
    clock = fields.pop("previousDayBagDrop", "")
    if clock and fields.get("bagDropCloses"):
        # A server without dated cutoffs supplied a new, same-day deadline.
        fields.pop("bagDropDate", None)
    elif clock and fields.get("bagDropDate"):
        fields["bagDropCloses"] = clock
    return fields


def stored_booking(fields):
    booking = stored_cutoff(fields)
    separate_flight_number(booking)
    # Previous releases understand transfers and preserve additional fields on edits.
    if booking["kind"] in ("train", "car"):
        booking.update(kind="transfer", transportMode="rail" if fields["kind"] == "train" else "rental")
    elif booking["kind"] == "cruise":
        booking.update(kind="ferry", transportMode="cruise")
    elif booking["kind"] in VISITS:
        place = booking["location"]
        booking.update({"visitKind": booking["kind"], "kind": "transfer", "from": place, "to": place})
    return booking


def insert_booking(db, trip, booking, day, content=None):
    booking = stored_booking(dict(booking, date=day))
    db.execute(
        "INSERT INTO booking_records(trip,id,data,updated) VALUES(?,?,?,?)",
        (trip, booking["id"], json.dumps(booking), now()),
    )
    if content is not None:
        db.execute(
            "INSERT INTO documents VALUES(?,?,?,?)",
            (trip, booking["id"], booking["private"]["attachment"], content),
        )


def read_booking(data):
    booking = unpack_cutoff(json.loads(data))
    if booking.get("bagDropDate") and (
            date.fromisoformat(booking["date"]) - date.fromisoformat(booking["bagDropDate"])).days != 1:
        # A legacy edit moved the flight without confirming the new deadline.
        booking.pop("bagDropDate")
        booking["bagDropCloses"] = ""
    separate_flight_number(booking)
    if booking.get("transportMode") in ("rail", "rental") and booking["kind"] == "transfer":
        booking["kind"] = "train" if booking.pop("transportMode") == "rail" else "car"
    elif booking["kind"] == "ferry" and booking.get("transportMode") == "cruise":
        booking["kind"] = booking.pop("transportMode")
    elif booking.get("visitKind") in VISITS and booking["kind"] == "transfer":
        booking["kind"] = booking.pop("visitKind")
        del booking["from"], booking["to"]
    return booking


def validate_arrival(db, trip, booking):
    if booking["kind"] == "car" and not booking.get("arrive"):
        raise Problem(400, "Indica la hora de devolución del coche.")
    strict_interval = booking["kind"] in TIMED_INTERVALS or booking["kind"] == "cruise"
    if booking["kind"] == "cruise" and not booking.get("arrive"):
        raise Problem(400, "Indica la hora de llegada al puerto.")
    if strict_interval:
        zone = db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0]
        for day, clock in ((booking["date"], booking["depart"]),
                           (booking.get("arriveDate") or booking["date"], booking.get("arrive"))):
            if clock and local_instant(day, clock, zone) is None:
                raise Problem(400, "Revisa la fecha y la hora. Deben identificar un instante inequívoco en la zona del viaje.")
    if not booking.get("arrive") or not booking.get("depart"):
        return
    arrival = (booking.get("arriveDate") or booking["date"], booking["arrive"])
    if strict_interval and arrival <= (booking["date"], booking["depart"]):
        raise Problem(400, "El final debe ser posterior al inicio de la reserva.")
    if arrival < (booking["date"], booking["depart"]):
        raise Problem(400, "Comprueba la fecha y la hora de llegada.")


def checkout_date(data, day):
    value = field(data, "checkOutDate")
    if value:
        try:
            value = date.fromisoformat(value).isoformat()
        except ValueError:
            raise Problem(400, "Comprueba la fecha de salida del alojamiento.")
        if value <= day:
            raise Problem(
                400, "La salida del alojamiento debe ser posterior a la entrada."
            )
    return value


def bag_drop_date(data, day, departure, closes):
    cutoff = schedule_day(data, "bagDropDate")
    if cutoff and not closes:
        raise Problem(400, "Indica la hora de cierre de equipaje o borra su fecha.")
    if cutoff and cutoff != day:
        if (date.fromisoformat(day) - date.fromisoformat(cutoff)).days != 1:
            raise Problem(400, "El cierre de equipaje debe ser el día del vuelo o el anterior.")
        return cutoff
    if closes > departure:
        raise Problem(400, "El equipaje debe cerrar antes de la salida. Si cierra el día anterior, indica la fecha.")
    return ""


def convert_ticket_times(db, trip, data):
    """Interpreta los hitos del billete en sus aeropuertos y devuelve horas de agenda."""
    trip_zone = db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0]
    zone = ZoneInfo(trip_zone)

    def origin_instant(day, clock, source_zone, label):
        try:
            day = date.fromisoformat(day).isoformat()
            instant = local_instant(day, clock, source_zone)
        except (ValueError, ZoneInfoNotFoundError):
            raise Problem(400, "Comprueba la fecha y la zona de {field}. Usa una zona como Europe/Madrid.",
                          field=i18n.shown(label))
        if instant is None:
            raise Problem(400, "La hora de {field} se repite o no existe en esa fecha y zona.",
                          field=i18n.shown(label))
        try:
            local = instant.astimezone(zone)
        except OverflowError:
            raise Problem(400, "Comprueba la fecha y la zona de {field}. Usa una zona como Europe/Madrid.",
                          field=i18n.shown(label))
        # La agenda almacena horas civiles. No puede distinguir las dos repeticiones
        # de una hora al atrasar el reloj en la zona del propio viaje.
        if local_instant(local.date().isoformat(), local.strftime("%H:%M"), trip_zone) != instant:
            raise Problem(400, "La hora de {field} no es inequívoca en la zona del viaje.",
                          field=i18n.shown(label))
        return local, instant

    day = field(data, "date", required=True)
    origin = field(data, "departureTimezone", required=True)
    departure, departure_utc = origin_instant(day, time_field(data, "depart", True), origin,
                                               i18n.mark("salida"))
    fields = {"date": departure.date().isoformat(), "depart": departure.strftime("%H:%M"),
              "arrive": "", "arriveDate": "", "bagDropCloses": "", "departureTimezone": origin}
    if clock := time_field(data, "arrive"):
        arrival, arrival_utc = origin_instant(field(data, "arriveDate", required=True), clock,
                                              field(data, "arrivalTimezone", required=True), i18n.mark("llegada"))
        if arrival_utc < departure_utc:
            raise Problem(400, "La llegada es anterior a la salida. Comprueba la fecha y las zonas del billete.")
        fields.update(arrive=arrival.strftime("%H:%M"),
                      arriveDate=arrival.date().isoformat() if arrival.date() != departure.date() else "")
    if clock := time_field(data, "bagDropCloses"):
        cutoff, cutoff_utc = origin_instant(field(data, "bagDropDate") or day, clock, origin,
                                            i18n.mark("cierre de equipaje"))
        if cutoff_utc > departure_utc:
            raise Problem(400, "El equipaje debe cerrar antes de la salida.")
        fields["bagDropCloses"] = cutoff.strftime("%H:%M")
        if cutoff.date() != departure.date():
            fields["bagDropDate"] = bag_drop_date({"bagDropDate": cutoff.date().isoformat()},
                                                   fields["date"], fields["depart"], fields["bagDropCloses"])
    elif field(data, "bagDropDate"):
        raise Problem(400, "Indica la hora de cierre de equipaje o borra su fecha.")
    return fields


def departure_zone(data):
    zone = field(data, "departureTimezone")
    if zone:
        try:
            ZoneInfo(zone)
        except (ValueError, ZoneInfoNotFoundError):
            raise Problem(400, "Comprueba la zona horaria del aeropuerto de salida.")
    return zone


def booking_fields(db, trip, member, people, data, source, attachment):
    kind = field(data, "kind")
    if kind not in KINDS:
        raise Problem(400, "Tipo de reserva desconocido.")
    day = field(data, "date", required=True)
    try:
        day = date.fromisoformat(day).isoformat()
    except ValueError:
        raise Problem(400, "Fecha no válida.")
    travelers = data.get("travelers")
    if (
        not isinstance(travelers, list)
        or not travelers
        or not all(isinstance(p, str) and p in people for p in travelers)
    ):
        raise Problem(400, "Selecciona los viajeros de la reserva.")
    travelers = list(dict.fromkeys(travelers))
    private = {
        "allowedMembers": list(dict.fromkeys([member["id"], *travelers])),
        "locator": field(data, "locator"),
        "note": field(data, "note", limit=1000),
    }
    links = booking_links(data)
    if "booking" in links:
        private["url"] = links.pop("booking")
    if links:
        private["links"] = [{"kind": kind, "url": links[kind]} for kind in LINK_KINDS if kind in links]
    booking = {
        "id": key(),
        "date": day,
        "kind": kind,
        "source": source,
        "contributor": member["id"],
        "travelers": travelers,
        "private": private,
        "provider": field(data, "provider"),
    }
    if kind == "stay":
        booking.update(
            location=field(data, "location", required=True),
            checkIn=time_field(data, "checkIn"),
            checkOutDate=checkout_date(data, day),
        )
    else:
        if kind in VISITS:
            booking["location"] = field(data, "location", required=True)
            private["address"] = field(data, "address")
            if data.get("partySize") is not None:
                size = data["partySize"]
                if type(size) is not int or not 1 <= size <= 9007199254740991:
                    raise Problem(400, "Las plazas reservadas deben ser un número entero positivo.")
                private["partySize"] = size
        else:
            booking["from"] = field(data, "from", required=True)
            booking["to"] = field(data, "to", required=True)
        booking.update(depart=time_field(data, "depart", kind != "transfer"), arrive=time_field(data, "arrive"))
        arrival_day = field(data, "arriveDate")
        if arrival_day:
            try:
                booking["arriveDate"] = date.fromisoformat(arrival_day).isoformat()
            except ValueError:
                raise Problem(400, "Fecha de llegada no válida.")
            if not booking["arrive"]:
                raise Problem(400, "Indica la hora de llegada.")
        validate_arrival(db, trip, booking)
    if kind in BOARDING_POINTS:
        for name, _, _ in BOARDING_POINTS[kind]:
            if value := field(data, name):
                booking[name] = value
        if allowance := field(data, "baggageAllowance"):
            private["baggageAllowance"] = allowance
    if kind == "flight":
        booking.update(
            flightNumber=field(data, "flightNumber"),
            bagDropCloses=time_field(data, "bagDropCloses"),
        )
        if cutoff := bag_drop_date(data, day, booking["depart"], booking["bagDropCloses"]):
            booking["bagDropDate"] = cutoff
        if booking["bagDropCloses"]:
            zone = db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0]
            if local_instant(cutoff or day, booking["bagDropCloses"], zone) is None:
                raise Problem(400, "La hora de cierre se repite o no existe en la zona del viaje. Comprueba el billete.")
        if zone := departure_zone(data):
            booking["departureTimezone"] = zone
    if kind == "cruise":
        booking["ship"] = field(data, "ship")
        private["cabin"] = field(data, "cabin")
    if kind == "train":
        booking.update(trainNumber=field(data, "trainNumber"), platform=field(data, "platform"))
        private["seat"] = field(data, "seat")
    if kind == "car":
        for name in ("pickupInstructions", "returnInstructions"):
            private[name] = field(data, name, limit=500)
    content = None
    if attachment is not None:
        private["attachment"], content = attachment
    elif data.get("pdf"):
        encoded = data["pdf"]
        if not isinstance(encoded, str) or len(encoded) > 5600000:
            raise Problem(400, "El PDF debe ocupar como máximo 4 MiB.")
        try:
            content = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise Problem(400, "Archivo no válido.")
        if not content.startswith(b"%PDF-") or len(content) > 4 * 1024 * 1024:
            raise Problem(400, "Selecciona un PDF de hasta 4 MiB.")
        private["attachment"] = "billete.pdf"
    return booking, content


def new_booking(db, trip, member, data, *, source="manual", attachment=None, planned_group=None, check_existing=True):
    if member["role"] == "viewer":
        raise Problem(403, "Necesitas permiso de aportación.")
    extra = data.get("additionalLegs", [])
    if not isinstance(extra, list) or len(extra) >= 200 or any(not isinstance(leg, dict) for leg in extra):
        raise Problem(400, "Indica hasta 200 tramos por reserva.")
    if extra and planned_group:
        raise Problem(400, "Confirma cada tramo del itinerario previsto por separado.")
    people = {r[0] for r in db.execute("SELECT id FROM members WHERE trip=?", (trip,))}
    first, content = booking_fields(db, trip, member, people, data, source, attachment)
    common_locator = field(data, "commonLocator") or first["private"]["locator"]
    if extra and common_locator != first["private"]["locator"]:
        if first["private"]["locator"]:
            first["private"]["groupLocator"] = common_locator
        else:
            first["private"]["locator"] = common_locator
    bookings = [first]
    for leg in extra:
        if {"pdf", "additionalLegs"} & leg.keys():
            raise Problem(400, "Adjunta el billete compartido una sola vez.")
        fields = {**leg, "provider": field(leg, "provider") or first["provider"],
                  "locator": field(leg, "locator") or common_locator}
        booking, _ = booking_fields(db, trip, member, people, fields, source, None)
        if common_locator and booking["private"]["locator"] != common_locator:
            booking["private"]["groupLocator"] = common_locator
        previous = bookings[-1]
        start = booking.get("depart") or booking.get("checkIn")
        prior = previous.get("depart") or previous.get("checkIn")
        if booking["date"] < previous["date"] or (booking["date"] == previous["date"] and start and prior and start < prior):
            raise Problem(400, "Ordena los tramos por fecha de inicio.")
        if previous["kind"] == booking["kind"] == "cruise" and (
                booking["date"], start) < (previous.get("arriveDate") or previous["date"], previous["arrive"]):
            raise Problem(400, "La siguiente etapa del crucero sale antes de llegar a puerto.")
        bookings.append(booking)

    request = field(data, "requestId") if source == "manual" else ""
    if request and not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,120}", request):
        raise Problem(400, "Identificador de solicitud no válido.")
    db.execute("SAVEPOINT save_booking")
    try:
        if request:
            fingerprint = digest(json.dumps(data, sort_keys=True, separators=(",", ":")))
            saved = db.execute("SELECT sha,booking FROM booking_submissions WHERE trip=? AND member=? AND request=?",
                               (trip, member["id"], request)).fetchone()
            if saved and saved["sha"] != fingerprint:
                raise Problem(409, "La solicitud ya guardó otra reserva.")
            if saved:
                return saved["booking"]
        if check_existing and not planned_group and any(b["private"]["locator"] for b in bookings):
            import reservation_review
            reservation_review.check_existing(db, trip, member, bookings, data.get("confirmDistinct"))
        for position, booking in enumerate(bookings, 1):
            if booking["kind"] == "flight" and not (booking["flightNumber"] or booking["private"]["locator"]):
                raise Problem(400, "Indica el número de vuelo o el localizador privado de la reserva.")
            if extra:
                booking["multiLeg"] = {"id": first["id"], "position": position, "count": len(bookings)}
                if position > 1 and content is not None:
                    booking["private"]["sharedTicket"] = {"id": first["id"], "name": first["private"]["attachment"]}
            elif planned_group:
                booking["multiLeg"] = planned_group
            insert_booking(db, trip, booking, booking["date"], content if position == 1 else None)
        if request:
            db.execute("INSERT INTO booking_submissions VALUES(?,?,?,?,?)", (trip, member["id"], request, fingerprint, first["id"]))
        return first["id"]
    except Exception:
        db.execute("ROLLBACK TO save_booking")
        raise
    finally:
        db.execute("RELEASE save_booking")


def booking_row(db, trip, booking):
    row = db.execute(
        "SELECT * FROM bookings WHERE trip=? AND id=?", (trip, booking)
    ).fetchone()
    if not row:
        raise Problem(404, "Reserva no disponible.")
    return row


def leg_ids(db, trip, first):
    # This is the immutable receipt for a creation request, even if a leg was later archived.
    return [row[0] for row in db.execute("""SELECT id FROM booking_records WHERE trip=? AND json_extract(data,'$.multiLeg.id')=?
                                           ORDER BY json_extract(data,'$.multiLeg.position')""", (trip, first))]


def can_read(booking, person):
    if "private" in booking:
        return person in booking["private"].get("allowedMembers", [])
    return person == booking.get("contributor") or person in booking.get(
        "travelers", []
    )


def document(db, trip, member, booking):
    if booking.startswith("doc."):
        import booking_documents
        return booking_documents.read(db, trip, member, booking)
    record = json.loads(booking_row(db, trip, booking)["data"])
    if not can_read(record, member["id"]):
        raise Problem(404, "Billete no disponible.")
    original = record.get("private", {}).get("sharedTicket", {}).get("id", booking)
    row = db.execute(
        "SELECT * FROM documents WHERE trip=? AND booking=?", (trip, original)
    ).fetchone()
    if not row:
        raise Problem(404, "Billete no disponible.")
    return row


def save_change(db, trip, change_id, row, kind, subject, body, source, received, patch):
    booking = read_booking(row["data"]) if row else {}
    if ({"bagDropDate", "bagDropCloses"} & patch.keys()) and (patch.get("bagDropDate") or booking.get("bagDropDate")):
        effective = {**booking, **patch}
        patch = {**patch, "bagDropDate": effective.get("bagDropDate") or "",
                 "bagDropCloses": effective.get("bagDropCloses") or ""}
    before = {name: booking.get(name) for name in patch}
    db.execute(
        "INSERT OR IGNORE INTO changes VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
        (
            trip,
            change_id,
            row["id"] if row else None,
            kind,
            subject,
            body,
            source,
            received,
            row["revision"] if row else None,
            json.dumps(stored_cutoff(patch)),
            json.dumps(before),
            "pending" if kind in ("proposal", "revision") else "recorded",
        ),
    )


def import_demo_message(db, trip, member, msg_id):
    owner_only(db, trip, member)
    if not db.execute("SELECT demo FROM trips WHERE id=?", (trip,)).fetchone()[0]:
        raise Problem(400, "El buzón de ejemplo solo existe en el viaje ficticio.")
    messages = REPLAY["messages"]
    known = {r[0] for r in db.execute("SELECT id FROM changes WHERE trip=?", (trip,))}
    if msg_id in known:
        return
    msg = next((m for m in messages if m["id"] not in known), None)
    if not msg or msg["id"] != msg_id:
        raise Problem(409, "Actualiza el buzón antes de continuar.")
    rows = db.execute("SELECT * FROM bookings WHERE trip=?", (trip,)).fetchall()
    body = msg["body"]
    candidates = reconciliation.matches(rows, body)
    row = candidates[0] if len(candidates) == 1 else None
    kind, patch = "conflict", {}
    if row:
        booking = read_booking(row["data"])
        duplicate = booking.get("private", {}).get("attachment") in msg.get(
            "attachments", []
        )
        kind, patch = classify_notice(db, trip, booking, msg["subject"], body, duplicate)
    save_change(
        db,
        trip,
        msg_id,
        row,
        kind,
        msg["subject"],
        body,
        msg["from"],
        msg["receivedAt"],
        patch,
    )


def schedule_day(data, name, *, required=False):
    value = field(data, name, required=required)
    try:
        return date.fromisoformat(value).isoformat() if value else ""
    except ValueError:
        raise Problem(400, "Comprueba la fecha del horario.")


def schedule_patch(db, trip, booking, data):
    kind = booking["kind"]
    start = "checkIn" if kind == "stay" else "depart"
    updated = {start: time_field(data, "time", required=kind not in ("transfer", "stay"))}
    if "time" not in data:
        raise Problem(400, "Indica el horario de inicio.")
    if "date" in data:
        updated["date"] = schedule_day(data, "date", required=True)
    day = updated.get("date", booking["date"])
    if kind == "stay":
        updated["checkOutDate"] = checkout_date({**booking, **data}, day)
    else:
        if "arrive" in data:
            updated["arrive"] = time_field(data, "arrive")
        if "arriveDate" in data:
            updated["arriveDate"] = schedule_day(data, "arriveDate")
        if updated.get("arriveDate", booking.get("arriveDate")) and not updated.get("arrive", booking.get("arrive")):
            raise Problem(400, "Indica también la hora de fin.")
    if kind == "flight":
        if "flightNumber" in data:
            number = field(data, "flightNumber")
            private = booking.get("private", {})
            if number and not itinerary_flight_number(number, private.get("locator"), private.get("groupLocator")):
                raise Problem(400, "El número de vuelo debe ser distinto del localizador privado.")
            if number:
                updated["flightNumber"] = number
        closes = time_field(data, "bagDropCloses") if "bagDropCloses" in data else (booking.get("bagDropCloses") or "")
        cutoff = data.get("bagDropDate", booking.get("bagDropDate", "") if closes else "")
        updated["bagDropDate"] = bag_drop_date({"bagDropDate": cutoff}, day, updated[start], closes)
        updated["bagDropCloses"] = closes
    effective = {**booking, **updated}
    validate_arrival(db, trip, effective)
    changes = {k: v for k, v in updated.items() if v != (booking.get(k) or "")}
    if changes:
        zone = db.execute("SELECT zone FROM trips WHERE id=?", (trip,)).fetchone()[0]
        for clock, date_field in ((start, "date"), ("arrive", "arriveDate"), ("bagDropCloses", "bagDropDate")):
            day_changed = date_field in changes or ("date" in changes and not effective.get(date_field))
            if effective.get(clock) and (day_changed or clock in changes):
                if local_instant(effective.get(date_field) or day, effective[clock], zone) is None:
                    raise Problem(400, "La hora debe identificar un instante inequívoco en la zona del viaje.")
    return changes


def classify_notice(db, trip, booking, subject, body, same_document=False):
    kind, patch = reconciliation.classify(booking, subject, body, same_document)
    if kind == "proposal":
        try:
            schedule_patch(db, trip, booking, {**patch, "time": patch.get("depart", booking["depart"])})
        except Problem:
            return "conflict", {}
    return kind, patch


def propose(db, trip, member, data, *, proposal_id=None):
    row = booking_row(db, trip, field(data, "booking", required=True))
    booking = read_booking(row["data"])
    if member["role"] == "viewer" or not can_read(booking, member["id"]):
        raise Problem(403, "Necesitas acceso a la reserva.")
    patch = schedule_patch(db, trip, booking, data)
    if "flightNumber" in patch and not public_flight_number({**booking, **patch}):
        raise Problem(400, "Indica el código de la aerolínea y el número de vuelo, por ejemplo PR2680.")
    if not patch:
        raise Problem(400, "El horario coincide con el vigente.")
    subject = "Propuesta de horario sin conexión" if proposal_id else "Propuesta de horario"
    proposal_id = proposal_id or key()
    save_change(
        db,
        trip,
        proposal_id,
        row,
        "proposal",
        subject,
        field(data, "reason", required=True),
        member["name"],
        now(),
        patch,
    )
    return proposal_id


def approve(db, trip, member, change_id, *, confirm_booking=None):
    change = db.execute(
        "SELECT * FROM changes WHERE trip=? AND id=?", (trip, change_id)
    ).fetchone()
    if not change or (change["kind"] not in ("proposal", "revision") and change["status"] != "superseded"):
        raise Problem(404, "Propuesta no disponible.")
    # A retry of the same approval must still resolve after the booking was archived.
    row = db.execute("SELECT * FROM booking_records WHERE trip=? AND id=?", (trip, change["booking"])).fetchone()
    if not row:
        raise Problem(404, "Reserva no disponible.")
    booking = read_booking(row["data"])
    if member["role"] != "reviewer" or not can_read(booking, member["id"]):
        raise Problem(403, "Necesitas permiso de revisión sobre esta reserva.")
    if change["status"] == "superseded":
        return {"status": "review", "id": change_id + "-revised"}
    if change["status"] == "applied":
        return
    if row["cancelled"] or change["status"] != "pending" or row["revision"] != change["base"]:
        raise Problem(
            409, "La reserva ha cambiado. Revisa el horario y crea una propuesta nueva."
        )
    patch = unpack_cutoff(json.loads(change["patch"]))
    if patch.get("cancelled") and confirm_booking != row["id"]:
        raise Problem(409, "Confirma qué reserva quieres cancelar solo en TripPanel.")
    if change_id.startswith("mail-"):
        # Older servers could store just the hour from a notice moving a flight
        # to another day. An approval must cover exactly what its reviewer saw.
        receipt = db.execute("SELECT subject,body FROM mail_receipts WHERE trip=? AND change_id=? LIMIT 1",
                             (trip, change_id)).fetchone()
        if receipt:
            kind, current = classify_notice(db, trip, booking, receipt["subject"], receipt["body"])
            if kind != "proposal" or {**booking, **current} != {**booking, **patch}:
                replacement = change_id + "-revised"
                db.execute("""UPDATE changes SET kind='conflict',status='superseded',patch='{}',previous='{}',
                              subject='Propuesta anterior sustituida' WHERE trip=? AND id=?""", (trip, change_id))
                subject = "Reprogramación por revisar" if kind == "proposal" else "Aviso de horario revisado"
                save_change(db, trip, replacement, row, kind, subject, change["body"], change["source"],
                            change["received"], current)
                db.execute("UPDATE mail_receipts SET change_id=?,state=? WHERE trip=? AND change_id=?",
                           (replacement, kind, trip, change_id))
                return {"status": "review", "id": replacement}
    cancelled = bool(patch.get("cancelled"))
    if not cancelled:
        booking.update(patch)
        separate_flight_number(booking)
        if booking["kind"] == "cruise":
            validate_arrival(db, trip, booking)
    db.execute(
        "UPDATE booking_records SET data=?, revision=revision+1, updated=?,cancelled=? WHERE trip=? AND id=?",
        (row["data"] if cancelled else json.dumps(stored_booking(booking)), now(), cancelled, trip, row["id"]),
    )
    db.execute(
        "UPDATE changes SET status='applied', actor=? WHERE trip=? AND id=?",
        (member["id"], trip, change_id),
    )
    # Keep the history and offline fingerprints, but only the current revision can be approved.
    db.execute("""UPDATE changes SET status='closed'
                  WHERE trip=? AND booking=? AND status='pending' AND base<=?""",
               (trip, row["id"], row["revision"]))
    if change["kind"] == "revision":
        import reservation_review
        reservation_review.reconcile(db, trip, row["id"], patch)
    db.executemany(
        "INSERT INTO notices VALUES(?,?,?)",
        [(trip, change_id, who) for who in booking["travelers"]],
    )


def pending_imports(db, trip, member, page=None):
    if member["role"] == "viewer":
        return [], False
    rows = db.execute("""SELECT id,ext,created,label FROM (
        SELECT id,ext,created,rowid AS seq,NULL AS label FROM imports
        WHERE trip=? AND member=? AND booking IS NULL AND created>=unixepoch()-86400
        UNION ALL SELECT p.id,coalesce(m.format,'paste'),p.created,p.rowid,m.label FROM pasted_sources p
        LEFT JOIN migration_fields m ON m.source=p.id
        WHERE p.trip=? AND p.member=? AND p.booking IS NULL AND p.created>=unixepoch()-86400
    ) ORDER BY created DESC,seq DESC,id LIMIT ? OFFSET ?""",
        (trip, member["id"], trip, member["id"], 26 if page else -1, (page-1)*25 if page else 0))
    result = list(map(dict, rows))
    more = page is not None and len(result) > 25
    return result[:25] if more else result, more


def add_port_calls(bookings):
    stages = {(b["multiLeg"]["id"], b["multiLeg"]["position"]): b for b in bookings
              if b["kind"] == "cruise" and b.get("multiLeg")}
    for (group, position), arrival in stages.items():
        onward = stages.get((group, position + 1))
        if not onward or arrival["to"].casefold() != onward["from"].casefold():
            continue
        if arrival.get("ship") and onward.get("ship") and arrival["ship"].casefold() != onward["ship"].casefold():
            continue
        arrival["portCall"] = {"next": onward["id"], "date": onward["date"], "depart": onward["depart"],
                               "overlap": bool(arrival.get("arrive") and (onward["date"], onward["depart"]) <
                                               (arrival.get("arriveDate") or arrival["date"], arrival["arrive"]))}


def public_flight_number(booking):
    private = booking.get("private", {})
    number = itinerary_flight_number(
        booking.get("flightNumber"), private.get("locator"), private.get("groupLocator")
    ).strip().upper()
    match = re.fullmatch(r"([A-Z][A-Z0-9]|[0-9][A-Z])[\s-]*([0-9]{1,4})", number, re.ASCII)
    if not match:
        return None
    return "".join(match.groups())


def airport_departure_day(booking, trip_zone):
    if not booking.get("departureTimezone"):
        return None
    instant = local_instant(booking["date"], booking["depart"], trip_zone)
    if instant:
        try:
            return instant.astimezone(ZoneInfo(booking["departureTimezone"])).date().isoformat()
        except (OverflowError, ZoneInfoNotFoundError):
            return None
    return None


def change_source(change):
    if not change["id"].startswith("mail-"):
        return change["source"]
    # Older versions stored the sender's private address in the shared source.
    for suffix in (" · verificado", " · sin verificar"):
        if change["source"].endswith(suffix):
            return "Correo" + suffix
    return "Correo"


def trip_view(db, trip, member=None, *, include_travelers=False, first_drafts=False):
    info = db.execute("SELECT * FROM trips WHERE id=?", (trip,)).fetchone()
    bookings = []
    cancelled = []
    accessible = set()
    changed_tickets = set()
    for row in db.execute(
        "SELECT * FROM booking_records WHERE trip=? ORDER BY rowid", (trip,)
    ):
        b = read_booking(row["data"])
        details = b.get("private", {})
        if member and row["revision"] and (details.get("attachment") or details.get("sharedTicket")):
            changed_tickets.add(details.get("sharedTicket", {}).get("id", b["id"]))
        if row["cancelled"]:
            if member and can_read(b, member["id"]):
                accessible.add(b["id"])
                b.pop("private", None)
                cancelled.append(dict(b, cancelled=True, revision=row["revision"], updated=row["updated"]))
            continue
        if member and can_read(b, member["id"]):
            accessible.add(b["id"])
            if b["kind"] == "flight":
                number = public_flight_number(b)
                if number:
                    b["trackingNumber"] = number
                    if day := airport_departure_day(b, info["zone"]):
                        b["trackingDate"] = day
            b["canPropose"] = member["role"] != "viewer"
            ticket = b.get("private", {}).pop("sharedTicket", None)
            if ticket:
                b["private"].update(attachment=ticket["name"], documentId=ticket["id"])
            if "private" in b:
                visible_links(b, member["id"])
        else:
            b.pop("private", None)
        if not member:
            for name in ("contributor", "source", "provider"):
                b.pop(name, None)
            if not include_travelers:
                b.pop("travelers", None)
        bookings.append(dict(b, revision=row["revision"], updated=row["updated"]))
    add_port_calls(bookings)
    if accessible:
        import booking_documents
        booking_documents.add_visible(db, trip, member, {b["id"]: b for b in bookings if b["id"] in accessible})
    for b in bookings:
        private = b.get("private", {})
        if private.get("attachment") and private.get("documentId", b["id"]) in changed_tickets:
            b["ticketChanged"] = True
    result = {
        "id": trip,
        "title": info["title"],
        "date": info["day"],
        "timezone": info["zone"],
        "bookings": bookings,
    }
    if not member:
        return result
    # Only the personal review screen gets shortcuts into the mailbox. No subject,
    # sender, raw body or attachment metadata goes into the trip or a portable copy.
    originals = {}
    if first_drafts and member["role"] != "viewer":
        mail = db.execute("""SELECT id,state,received FROM mail_receipts
                             WHERE trip=? AND member=? AND state IN ('review','ambiguous')
                             ORDER BY rowid DESC LIMIT 6""", (trip, member["id"])).fetchall()
        result["pendingMail"] = [dict(r) for r in mail[:5]]
        result["moreMail"] = len(mail) > 5
        originals = {r["change_id"]: r["id"] for r in db.execute(
            """SELECT id, change_id FROM mail_receipts WHERE trip=? AND member=? AND change_id IS NOT NULL""",
            (trip, member["id"]))}
    changes = []
    for r in db.execute(
        """SELECT c.*, EXISTS(SELECT 1 FROM mail_receipts m WHERE m.trip=c.trip AND m.change_id=c.id AND m.state='automatic') AS automatic FROM changes c WHERE c.trip=? ORDER BY c.rowid DESC""",
        (trip,),
    ):
        if r["booking"] in accessible or (
            r["booking"] is None and member["id"] == info["owner"]
        ):
            changes.append(
                {
                    **{
                        k: r[k]
                        for k in (
                            "id",
                            "booking",
                            "subject",
                            "body",
                            "received",
                            "base",
                            "status",
                            "actor",
                        )
                    },
                    "source": change_source(r),
                    **({"receipt": originals[r["id"]]} if r["id"] in originals else {}),
                    "automatic": bool(r["automatic"]),
                    "kind": "proposal" if r["kind"] == "revision" else r["kind"],
                    "patch": unpack_cutoff(json.loads(r["patch"])),
                    "previous": json.loads(r["previous"]),
                }
            )
    people = [
        dict(r)
        for r in db.execute(
            "SELECT id,name,role,session IS NOT NULL AS joined FROM members WHERE trip=? ORDER BY rowid",
            (trip,),
        )
    ]
    result.update(
        members=people,
        me=member["id"],
        owner=member["id"] == info["owner"],
        demo=bool(info["demo"]),
        changes=changes,
        cancelled=cancelled,
        share=info["share"] if member["id"] == info["owner"] else None,
    )
    result["imports"], more = pending_imports(db, trip, member, 1 if first_drafts else None)
    if first_drafts:
        result["moreImports"] = more
    result["notices"] = [
        r[0]
        for r in db.execute(
            "SELECT change_id FROM notices WHERE trip=? AND member=?",
            (trip, member["id"]),
        )
    ]
    if info["demo"]:
        imported = {
            r[0] for r in db.execute("SELECT id FROM changes WHERE trip=?", (trip,))
        }
        result["demoClock"] = max(
            (m["receivedAt"][:16] for m in REPLAY["messages"] if m["id"] in imported),
            default=info["day"] + "T08:00",
        )
        if result["owner"]:
            result["nextMessage"] = next(
                (m["id"] for m in REPLAY["messages"] if m["id"] not in imported), None
            )
    return result
