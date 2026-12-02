"""Prueba el mapa con un viaje temporal y teselas interceptadas en el navegador."""

from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
from unittest.mock import patch
import os

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import server
import store


if __name__ == "__main__":
    with TemporaryDirectory() as directory, ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as app:
        with patch.dict(os.environ, {"TRIPPANEL_STREET_TILES": "https://tiles.example.test/{z}/{x}/{y}.png"}):
            app.street_map = server.street_map_config()
        app.db_path = Path(directory) / "trip.db"
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        try:
            subprocess.run(["node", ROOT / "tests/street_map_browser.cjs", f"http://127.0.0.1:{app.server_port}"], check=True)
        finally:
            app.shutdown()
