"""Ejecuta una prueba de navegador con una cuenta y un TripPanel efímeros en loopback."""

import subprocess
import sys
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_account import Account, identity


def main(command):
    if not command:
        raise SystemExit("Indica el comando de prueba. Recibirá el origen de TripPanel como último argumento.")
    lab = Account()
    try:
        lab.setUp()
        issuer = f"http://127.0.0.1:{lab.idp.server_port}/auth/v1"
        app = f"http://127.0.0.1:{lab.app.server_port}"
        lab.idp.issuer = issuer
        lab.idp.redirect = app + identity.CALLBACK
        lab.idp.person, lab.idp.sid = "viajera-de-prueba", "sesion-de-prueba"
        lab.app.provider = identity.Provider(replace(lab.cfg, issuer=issuer, redirect=lab.idp.redirect))
        lab.app.house_links = True  # Como en KaiCorp: con el selector de aplicaciones.
        return subprocess.run([*command, app]).returncode
    finally:
        lab.doCleanups()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
