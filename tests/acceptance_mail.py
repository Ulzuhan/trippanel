"""Entregar uno de los cuatro mensajes ficticios por la entrada del MTA local."""

from email.message import EmailMessage
from email.policy import SMTP
from email.utils import format_datetime
from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys


def deliver(database, recipient, message_id):
    root = Path(__file__).resolve().parents[1]
    fixtures = root / "fixtures"
    scenario = json.loads((fixtures / "replay-viaje.json").read_text())
    source = next(m for m in scenario["messages"] if m["id"] == message_id)
    message = EmailMessage(policy=SMTP)
    message["From"] = source["from"]
    message["To"] = recipient
    message["Subject"] = source["subject"]
    message["Message-ID"] = f"<{message_id}@replay.example>"
    message["Date"] = format_datetime(datetime.fromisoformat(source["receivedAt"]))
    message.set_content(source["body"])
    for name in source.get("attachments", []):
        message.add_attachment((fixtures / name).read_bytes(), maintype="application", subtype="pdf", filename=name)
    options = ["--verified-sender", source["from"]] if source["from"] == scenario["messages"][0]["from"] else []
    subprocess.run([sys.executable, root / "inbound.py", "--db", database, "--recipient", recipient, *options],
                   input=message.as_bytes(), check=True)


if __name__ == "__main__":
    deliver(*sys.argv[1:])
