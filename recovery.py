"""Copia consistente y restauración de una instalación local de TripPanel."""

import argparse
import os
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path


def check_core_schema(db):
    db.execute("PRAGMA trusted_schema=OFF")
    # These tables and columns also exist in the first local version.
    db.execute(
        """SELECT t.id,m.role,b.revision,d.content,c.status,n.change_id,s.id
           FROM trips t,members m,bookings b,documents d,changes c,notices n,sessions s LIMIT 0"""
    )


def validate(db):
    check_core_schema(db)
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("La copia no supera la comprobación de integridad.")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("La copia contiene referencias inválidas.")


def copy_database(source, destination, *, restore=False):
    source_uri = source.resolve(strict=True).as_uri() + "?mode=ro"
    # Never mix a restored database with a journal left by another SQLite writer.
    for path in (
        destination,
        *(Path(str(destination) + s) for s in ("-wal", "-shm", "-journal")),
    ):
        if os.path.lexists(path):
            raise FileExistsError(f"Elige un destino nuevo. Ya existe {path}.")
    with tempfile.NamedTemporaryFile(
        dir=destination.parent, prefix=".trippanel-"
    ) as temporary:
        with (
            closing(sqlite3.connect(source_uri, uri=True)) as original,
            closing(sqlite3.connect(temporary.name)) as copy,
        ):
            original.backup(copy, pages=256)
            copy.execute("PRAGMA journal_mode=DELETE")
            validate(copy)
            if restore:
                # The snapshot predates any grants revoked or invitations used since backup.
                copy.execute("UPDATE trips SET share=NULL WHERE share IS NOT NULL")
                copy.execute("UPDATE members SET invite=NULL WHERE invite IS NOT NULL")
                for table in (
                    "mcp_grants",
                    "assistant_keys",
                    "assistant_credentials",
                    "assistant_account_requests",
                    "assistant_authorizations",
                    "mail_aliases",
                    "mail_rules",
                    "imap_sources",
                    "push_outbox",
                    "push_subscriptions",
                    "account_sessions",
                    "login_attempts",
                    "email_outbox",
                    "email_subscriptions",
                    "notification_languages",
                ):
                    exists = copy.execute(
                        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
                        (table,),
                    ).fetchone()
                    if exists:
                        copy.execute("DELETE FROM " + table)
                copy.commit()
        os.fsync(temporary.fileno())
        # Link publishes an entire verified database and refuses concurrent replacement.
        os.link(temporary.name, destination)
        directory = os.open(destination.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True, dest="command")
    backup = commands.add_parser(
        "backup", help="Tomar una instantánea con SQLite en funcionamiento."
    )
    backup.add_argument("--db", type=Path, required=True)
    backup.add_argument("--output", type=Path, required=True)
    restore = commands.add_parser(
        "restore", help="Recuperar la copia en una base de datos nueva."
    )
    restore.add_argument("--backup", type=Path, required=True)
    restore.add_argument("--db", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == "backup":
            copy_database(args.db, args.output)
            print("Copia verificada y guardada.")
        else:
            copy_database(args.backup, args.db, restore=True)
            print("Base restaurada y verificada.")
    except (OSError, sqlite3.Error, ValueError) as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
