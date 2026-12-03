"""Conserva los recibos entre versiones y exige volver a conectar el buzón tras una restauración."""

import argparse
import base64
import os
from email.message import EmailMessage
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
        ticket = (ROOT / "fixtures/billete-vuelo.pdf").read_bytes()
        alert_message = EmailMessage()
        alert_message["From"] = "asientos@operador.example"
        alert_message["Subject"] = "[TripPanel asiento] Ventanilla disponible"
        alert_message.set_content("FICT-A7 · Asiento 14A")
        alert_message.add_attachment(ticket, maintype="application", subtype="pdf", filename="asiento.pdf")
        remote.messages[2] = alert_message.as_bytes()
        options = {"SSL_CERT_FILE": str(cert), "TRIPPANEL_IMAP_HOST": "localhost",
                   "TRIPPANEL_IMAP_PORT": str(remote.server_address[1]),
                   "TRIPPANEL_IMAP_KEY": base64.urlsafe_b64encode(os.urandom(32)).decode()}
        with running(previous, db) as base:
            cookie = session(base)
            trip = "/api/trips/" + request(base, "/api/demo", cookie=cookie, data={})[1]["id"]
            sam = session(base)
            invite = request(base, trip + "/invite", cookie=cookie, data={"member": "sam"})[1]["token"]
            request(base, "/api/join", cookie=sam, data={"token": invite})
            inbox = trip + "/mail"
        with running(ROOT, db, options) as base:
            link = request(base, inbox + "/imap", cookie=cookie, data={"action": "connect", "username": "viajero",
                           "password": "clave-de-prueba", "folder": "Filipinas", "automatic": False})[1]["source"]
            read = {"action": "sync", "id": link["id"]}
            assert request(base, inbox + "/imap", cookie=cookie, data=read)[1]["source"]["processed"] == 1
        with running(previous, db) as base:
            alert, = request(base, inbox, cookie=cookie)[1]["receipts"]
            private = inbox + "/" + alert["id"]
            assert request(base, private, cookie=cookie)[1]["body"] == "FICT-A7 · Asiento 14A"
            assert request(base, private + "/files/0", cookie=cookie)[1] == ticket
            request(base, private + "/files/0", cookie=sam, status=404)
            remote.messages[3] = mail("Segundo ferry")
        with running(ROOT, db, options) as base:
            assert request(base, inbox + "/imap", cookie=cookie, data=read)[1]["source"]["processed"] == 2
            assert remote.fetched == [2, 3]
        copy_database(db, root / "backup")
        copy_database(root / "backup", root / "restaurada", restore=True)
        with running(ROOT, root / "restaurada", options) as base:
            assert request(base, inbox + "/imap", cookie=cookie)[1]["source"] is None
            assert len(request(base, inbox, cookie=cookie)[1]["receipts"]) == 2
            saved = request(base, private, cookie=cookie)[1]
            assert (saved["state"], saved["booking"], saved["change_id"]) == ("seat-alert", None, None)
            assert request(base, private + "/files/0", cookie=cookie)[1] == ticket
            request(base, private, cookie=sam, status=404)
    print("Retorno con la misma base, alerta de asiento personal y dos recibos restaurados sin credencial IMAP.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=Path, required=True)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().previous.resolve(), Path(tmp))
