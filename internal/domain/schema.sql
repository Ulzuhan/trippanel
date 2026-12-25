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

-- The member id is part of the trip history. Only the original principal
-- can be restored to a withdrawn place, never a new invitation bearer.
CREATE TABLE IF NOT EXISTS member_access (
            trip TEXT NOT NULL, member TEXT NOT NULL, version INTEGER NOT NULL,
            former TEXT REFERENCES sessions, documents INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(trip,member),
            FOREIGN KEY(trip,member) REFERENCES members ON DELETE CASCADE);

-- Even a previous version must not recycle a withdrawn person's slot.
CREATE TRIGGER IF NOT EXISTS keep_withdrawn_member BEFORE UPDATE OF session,invite ON members
        WHEN (NEW.session IS NOT NULL OR NEW.invite IS NOT NULL)
          AND EXISTS(SELECT 1 FROM member_access WHERE trip=OLD.trip AND member=OLD.id AND former IS NOT NULL)
        BEGIN
            SELECT RAISE(IGNORE);
        END;

CREATE TRIGGER IF NOT EXISTS version_member_access AFTER UPDATE OF session,invite ON members
        WHEN OLD.session IS NOT NEW.session OR OLD.invite IS NOT NEW.invite
        BEGIN
            INSERT INTO member_access(trip,member,version) VALUES(NEW.trip,NEW.id,1)
            ON CONFLICT(trip,member) DO UPDATE SET version=version+1;
        END;

CREATE TABLE IF NOT EXISTS booking_records (
                trip TEXT REFERENCES trips, id TEXT, data TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL,
                cancelled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(trip,id));

CREATE VIEW IF NOT EXISTS bookings AS
                      SELECT trip,id,data,revision,updated,rowid AS rowid FROM booking_records WHERE cancelled=0;

CREATE TRIGGER IF NOT EXISTS legacy_booking_insert INSTEAD OF INSERT ON bookings BEGIN
                      INSERT INTO booking_records(trip,id,data,revision,updated)
                      VALUES(NEW.trip,NEW.id,NEW.data,coalesce(NEW.revision,0),NEW.updated);
                      END;

CREATE TRIGGER IF NOT EXISTS legacy_booking_update INSTEAD OF UPDATE ON bookings BEGIN
                      UPDATE booking_records SET data=NEW.data,revision=NEW.revision,updated=NEW.updated
                      WHERE trip=OLD.trip AND id=OLD.id;
                      END;

CREATE TRIGGER IF NOT EXISTS legacy_booking_delete INSTEAD OF DELETE ON bookings BEGIN
                      DELETE FROM booking_records WHERE trip=OLD.trip AND id=OLD.id;
                      END;

CREATE TRIGGER IF NOT EXISTS delete_booking_archive BEFORE DELETE ON trips BEGIN
                      DELETE FROM booking_records WHERE trip=OLD.id;
                      END;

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

-- A private annotation belongs to a person, never to the shared itinerary.
-- Keep the version after clearing to protect against an older editor.
CREATE TABLE IF NOT EXISTS booking_bookers (
            trip TEXT NOT NULL, booking TEXT NOT NULL, member TEXT NOT NULL, booker TEXT,
            version INTEGER NOT NULL, PRIMARY KEY(trip,member,booking),
            FOREIGN KEY(trip,member) REFERENCES members ON DELETE CASCADE,
            FOREIGN KEY(trip,booker) REFERENCES members ON DELETE CASCADE,
            FOREIGN KEY(trip,booking) REFERENCES booking_records ON DELETE CASCADE);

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

CREATE TABLE IF NOT EXISTS mcp_clients (
            id TEXT PRIMARY KEY, principal TEXT NOT NULL REFERENCES sessions, binding TEXT NOT NULL,
            label TEXT NOT NULL, redirect TEXT NOT NULL, UNIQUE(principal,binding,redirect));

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

-- Private transport history is optional. Receipts from earlier releases keep
-- their IDs and original evidence even when their delivery channel is unknown.
CREATE TABLE IF NOT EXISTS mail_activity (
            receipt TEXT PRIMARY KEY REFERENCES mail_receipts(id) ON DELETE CASCADE,
            origin TEXT, repeats INTEGER NOT NULL DEFAULT 0,
            last_received TEXT, last_origin TEXT);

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

CREATE TRIGGER IF NOT EXISTS email_skip_cancelled BEFORE INSERT ON email_outbox
            WHEN NEW.kind='reminder' AND EXISTS (
                SELECT 1 FROM email_subscriptions s JOIN booking_records b ON b.trip=s.trip AND b.id=NEW.booking
                WHERE s.id=NEW.subscription AND b.cancelled=1
            ) BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER IF NOT EXISTS email_cruise_opt_in BEFORE INSERT ON email_outbox
            WHEN NEW.kind='reminder' AND EXISTS (
                SELECT 1 FROM email_subscriptions s JOIN bookings b ON b.trip=s.trip AND b.id=NEW.booking
                WHERE s.id=NEW.subscription AND json_extract(b.data,'$.transportMode')='cruise'
                AND NOT EXISTS (SELECT 1 FROM json_each(s.kinds) WHERE value='cruise')
            ) BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER IF NOT EXISTS email_cruise_opt_out AFTER UPDATE OF kinds ON email_subscriptions
            WHEN OLD.kinds!=NEW.kinds AND NOT EXISTS (SELECT 1 FROM json_each(NEW.kinds) WHERE value='cruise')
            BEGIN
                DELETE FROM email_outbox WHERE subscription=NEW.id AND kind='reminder' AND state='queued'
                AND booking IN (SELECT id FROM bookings WHERE trip=NEW.trip AND json_extract(data,'$.transportMode')='cruise');
            END;

CREATE TRIGGER IF NOT EXISTS push_skip_cancelled BEFORE INSERT ON push_outbox
            WHEN NEW.kind='reminder' AND EXISTS (
                SELECT 1 FROM push_subscriptions s JOIN booking_records b ON b.trip=s.trip AND b.id=NEW.booking
                WHERE s.id=NEW.subscription AND b.cancelled=1
            ) BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER IF NOT EXISTS push_cruise_opt_in BEFORE INSERT ON push_outbox
            WHEN NEW.kind='reminder' AND EXISTS (
                SELECT 1 FROM push_subscriptions s JOIN bookings b ON b.trip=s.trip AND b.id=NEW.booking
                WHERE s.id=NEW.subscription AND json_extract(b.data,'$.transportMode')='cruise'
                AND NOT EXISTS (SELECT 1 FROM json_each(s.kinds) WHERE value='cruise')
            ) BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER IF NOT EXISTS push_cruise_opt_out AFTER UPDATE OF kinds ON push_subscriptions
            WHEN OLD.kinds!=NEW.kinds AND NOT EXISTS (SELECT 1 FROM json_each(NEW.kinds) WHERE value='cruise')
            BEGIN
                DELETE FROM push_outbox WHERE subscription=NEW.id AND kind='reminder' AND state='queued'
                AND booking IN (SELECT id FROM bookings WHERE trip=NEW.trip AND json_extract(data,'$.transportMode')='cruise');
            END;

INSERT OR IGNORE INTO assistant_credentials(id,principal,trip,label,secret,scopes,expires,binding)
 SELECT k.id,m.session,k.trip,k.label,k.secret,k.scopes,k.expires,'local'
 FROM assistant_keys k JOIN members m ON m.trip=k.trip AND m.id=k.member
 WHERE m.session IS NOT NULL AND k.expires>unixepoch();
DELETE FROM assistant_keys;

UPDATE changes SET status='closed'
 WHERE status='pending' AND EXISTS (
   SELECT 1 FROM booking_records b WHERE b.trip=changes.trip AND b.id=changes.booking
   AND (b.cancelled=1 OR b.revision>changes.base));
