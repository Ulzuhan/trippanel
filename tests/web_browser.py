"""Ejecuta los recorridos web en una instalación temporal aislada."""

from contextlib import ExitStack, closing, nullcontext
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
from unittest.mock import patch
import os

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import device_push
import server
import store


def run(*scripts):
    with TemporaryDirectory() as directory, ExitStack() as stack, server.TripServer(("127.0.0.1", 0), server.Handler) as app:
        with patch.dict(os.environ, {"TRIPPANEL_STREET_TILES": "https://tiles.example.test/{z}/{x}/{y}.png"}):
            app.street_map = server.street_map_config()
        if "imap_browser.cjs" in scripts:
            import imap_mail
            from imap_fixture import certificate, provider
            cert, key = certificate(Path(directory))
            mailbox = stack.enter_context(provider(cert, key))
            stack.enter_context(patch.dict(os.environ, {"SSL_CERT_FILE": str(cert)}))
            app.imap = imap_mail.Config("localhost", mailbox.server_address[1], os.urandom(32))
        if "wallet_browser.cjs" in scripts:
            from wallet_fixture import air_pass_fields, sample_pass
            (Path(directory) / "ejemplo.pkpass").write_bytes(sample_pass(fields=air_pass_fields()))
        if "push_browser.cjs" in scripts:
            app.push = device_push.Config(device_push.encode(os.urandom(32)), "mailto:prueba@example.invalid")
        app.db_path = Path(directory) / "trip.db"
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        try:
            for script in scripts:
                command = ["node", ROOT / "tests" / script, f"http://127.0.0.1:{app.server_port}", directory]
                environment = nullcontext()
                if script == "acceptance_browser.cjs":
                    environment = patch.dict(os.environ, {"TRIPPANEL_MAIL_DOMAIN": "replay.example"})
                if script in ("acceptance_browser.cjs", "airport_browser.cjs"):
                    command.append(sys.executable)
                # El selector y el pie de KaiCorp Labs, solo en su recorrido: el resto corre como una instalación propia.
                app.house_links = script == "house_browser.cjs"
                app.mcp_clients = ({"lector": f"http://127.0.0.1:{app.server_port}/test-client"}
                                   if script in ("mcp_oauth_browser.cjs", "accessibility_browser.cjs") else {})
                with environment:
                    subprocess.run(command, check=True)
        finally:
            app.shutdown()


if __name__ == "__main__":
    scripts = sys.argv[1:] or (
        "acceptance_browser.cjs", "street_map_browser.cjs", "checklist_browser.cjs", "costs_browser.cjs", "directory_browser.cjs",
        "paste_browser.cjs", "links_browser.cjs", "migration_browser.cjs", "train_browser.cjs", "idea_votes_browser.cjs", "trip_copy_browser.cjs",
        "notes_browser.cjs", "visits_browser.cjs", "car_browser.cjs", "reservation_review_browser.cjs", "multileg_browser.cjs", "offline_ideas_browser.cjs",
        "offline_schedule_browser.cjs", "day_route_browser.cjs", "push_browser.cjs", "flight_history_browser.cjs",
        "batch_import_browser.cjs", "cruise_browser.cjs", "wallet_browser.cjs", "mail_schedule_browser.cjs", "imap_browser.cjs",
        "terminal_maps_browser.cjs", "passenger_guide_browser.cjs", "flight_status_browser.cjs", "today_offline_browser.cjs",
        "mcp_oauth_browser.cjs", "airport_browser.cjs", "booking_documents_browser.cjs", "assistants_browser.cjs", "english_browser.cjs", "house_browser.cjs",
    )
    run(*scripts)
