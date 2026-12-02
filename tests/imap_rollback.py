"""Conserva los recibos entre versiones y exige volver a conectar el buzón tras una restauración."""

import argparse
import base64
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from image_smoke import request, session
from imap_fixture import certificate, mail, provider
from train_rollback import ROOT, running

import sys
sys.path.insert(0, str(ROOT))
from recovery import copy_database


def check(previous, root):
    db = root / "viaje.db"
    cert, key = certificate(root)
    with provider(cert, key) as remote:
        options = {"SSL_CERT_FILE": str(cert), "TRIPPANEL_IMAP_HOST": "localhost",
                   "TRIPPANEL_IMAP_PORT": str(remote.server_address[1]),
                   "TRIPPANEL_IMAP_KEY": base64.urlsafe_b64encode(os.urandom(32)).decode()}
        with running(previous, db) as base:
            cookie = session(base)
            inbox = "/api/trips/" + request(base, "/api/demo", cookie=cookie, data={})[1]["id"] + "/mail"
        with running(ROOT, db, options) as base:
            link = request(base, inbox + "/imap", cookie=cookie, data={"action": "connect", "username": "viajero",
                           "password": "clave-de-prueba", "folder": "Filipinas", "automatic": False})[1]["source"]
            read = {"action": "sync", "id": link["id"]}
            assert request(base, inbox + "/imap", cookie=cookie, data=read)[1]["source"]["processed"] == 1
        with running(previous, db) as base:
            assert len(request(base, inbox, cookie=cookie)[1]["receipts"]) == 1
            remote.messages[3] = mail("Segundo ferry")
        with running(ROOT, db, options) as base:
            assert request(base, inbox + "/imap", cookie=cookie, data=read)[1]["source"]["processed"] == 2
            assert remote.fetched == [2, 3]
        copy_database(db, root / "backup")
        copy_database(root / "backup", root / "restaurada", restore=True)
        with running(ROOT, root / "restaurada", options) as base:
            assert request(base, inbox + "/imap", cookie=cookie)[1]["source"] is None
            assert len(request(base, inbox, cookie=cookie)[1]["receipts"]) == 2
    print("Retorno con la misma base, lectura reanudada y dos recibos restaurados sin credencial IMAP.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().previous.resolve(), Path(tmp))
