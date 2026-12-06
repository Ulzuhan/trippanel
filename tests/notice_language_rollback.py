"""Vuelve a una versión sin idioma de avisos sobre una base que ya guarda ese idioma."""

import argparse
import socket
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from image_smoke import request, session
from train_rollback import ROOT, running


def closed_port():
    """Un puerto sin servidor: los avisos se dan de alta y su envío queda pendiente."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def languages(db):
    with closing(sqlite3.connect(db)) as conn:
        return conn.execute(
            "SELECT s.address,l.lang FROM email_subscriptions s LEFT JOIN notification_languages l "
            "ON l.kind='email' AND l.subscription=s.id"
        ).fetchall(), conn.execute("SELECT count(*) FROM notification_languages").fetchone()[0]


def later(db):
    """Entre arranques: cada alta pide un código, y el límite es uno por minuto."""
    with closing(sqlite3.connect(db)) as conn:
        conn.execute("UPDATE email_requests SET created=created-3600")
        conn.commit()


def check(previous, directory):
    db = directory / "avisos.sqlite3"
    smtp = {"TRIPPANEL_SMTP_MODE": "local", "TRIPPANEL_SMTP_HOST": "127.0.0.1",
            "TRIPPANEL_SMTP_PORT": str(closed_port()), "TRIPPANEL_SMTP_FROM": "avisos@trippanel.example"}
    subscribe = {"action": "subscribe", "lead": 60, "changes": True, "kinds": []}
    with running(ROOT, db, smtp) as base:
        alex = session(base)
        path = "/api/trips/" + request(base, "/api/demo", cookie=alex, data={})[1]["id"]
        request(base, path + "/notifications", cookie=alex + "; tp_lang=en",
                data={**subscribe, "address": "alex@example.invalid"})
    assert languages(db) == ([("alex@example.invalid", "en")], 1), languages(db)
    later(db)

    # The previous version ignores the new table and keeps working. Replacing the subscription
    # deletes the old one, and the table's trigger drops its language: the new one has none.
    with running(previous, db, smtp) as base:
        request(base, path + "/notifications", cookie=alex, data={**subscribe, "address": "luz@example.invalid"})
        assert request(base, path + "/notifications", cookie=alex)[1]["address"] == "luz@example.invalid"
    assert languages(db) == ([("luz@example.invalid", None)], 0), languages(db)
    later(db)

    # Back on this version: that subscription is sent in Spanish, and the next one made in
    # English stores its language.
    with running(ROOT, db, smtp) as base:
        assert request(base, path + "/notifications", cookie=alex)[1]["address"] == "luz@example.invalid"
        request(base, path + "/notifications", cookie=alex + "; tp_lang=en",
                data={**subscribe, "address": "sam@example.invalid"})
    assert languages(db) == ([("sam@example.invalid", "en")], 1), languages(db)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True, type=Path)
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        check(args.previous.resolve(), Path(directory))
    print("La versión anterior da de alta avisos sobre una base con idiomas de avisos, y esta versión la retoma.")


if __name__ == "__main__":
    sys.exit(main())
