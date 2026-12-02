"""Una fase del ensayo alojado, dentro de una imagen aislada y con un volumen de laboratorio."""

import hashlib
import json
import os
import subprocess
import sys
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

from test_account import Account, Client


def run(phase):
    if phase == "update":
        subprocess.run(
            [sys.executable, "-m", "unittest", "test_planning_alerts"], check=True
        )
    lab = Account()
    lab.setUp()
    try:
        path = Path("/data/account-smoke.json")
        saved = (
            json.loads(path.read_text())
            if phase != "seed"
            else {"secret": lab.idp.secret}
        )
        lab.idp.secret = saved["secret"]
        cfg = replace(lab.cfg, secret=lab.idp.secret)
        lab.app = SimpleNamespace(provider=SimpleNamespace(cfg=cfg), server_port=8766)
        env = {
            **os.environ,
            "TRIPPANEL_AUTH_MODE": "account",
            "TRIPPANEL_OIDC_ISSUER": cfg.issuer,
            "TRIPPANEL_OIDC_CLIENT_ID": cfg.client,
            "TRIPPANEL_OIDC_CLIENT_SECRET": cfg.secret,
            "TRIPPANEL_OIDC_REDIRECT_URI": cfg.redirect,
            "TRIPPANEL_OIDC_INTERNAL_BASE": cfg.internal,
            "TRIPPANEL_OIDC_REQUIRED_GROUP": cfg.group,
        }
        app = subprocess.Popen(
            [
                sys.executable,
                "/app/server.py",
                "--db",
                "/data/hosted.sqlite3",
                "--port",
                "8766",
            ],
            env=env,
            stdout=subprocess.DEVNULL,
        )
        try:
            guest = Client(lab.app)
            for _ in range(120):
                if app.poll() is not None:
                    raise RuntimeError("La imagen terminó antes de abrir /healthz.")
                try:
                    guest.request("/healthz")
                    break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("La imagen no respondió a /healthz.")
            assert not guest.request("/api/session", {})["authenticated"]
            guest.request("/api/demo", {}, status=401)
            if phase == "seed":
                owner, reader = lab.login("alex"), lab.login("noa")
                trip = owner.request("/api/demo", {})["id"]
                root = "/api/trips/" + trip
                token = owner.request(root + "/invite", {"member": "noa"})["token"]
                reader.request("/api/join", {"token": token})
                for msg in ("m01", "m02", "m03"):
                    owner.request(root + "/replay/" + msg, {})
                pdf = owner.request(root + "/documents/flight-a")
                saved.update(
                    trip=trip,
                    owner=owner.cookies,
                    reader=reader.cookies,
                    pdf=hashlib.sha256(pdf).hexdigest(),
                    share=owner.request(root + "/share", {})["share"],
                )
            root = "/api/trips/" + saved["trip"]
            owner, reader = Client(lab.app), Client(lab.app)
            owner.cookies, reader.cookies = saved["owner"], saved["reader"]
            assert reader.request(root)["me"] == "noa"
            reader.request(root + "/documents/flight-a", status=404)
            reader.request(root + "/changes/m03/approve", {}, status=403)
            assert (
                hashlib.sha256(owner.request(root + "/documents/flight-a")).hexdigest()
                == saved["pdf"]
            )
            if phase == "update":
                owner.request(root + "/changes/m03/approve", {})
                saved["added"] = owner.request(
                    root + "/bookings",
                    {
                        "kind": "stay",
                        "date": "2027-02-07",
                        "location": "Hotel de prueba",
                        "checkIn": "16:00",
                        "checkOutDate": "2027-02-09",
                        "travelers": ["alex"],
                    },
                )["id"]
            if phase != "seed":
                view = owner.request(root)
                assert view["notices"] == ["m03"]
                bookings = {b["id"]: b for b in view["bookings"]}
                assert (
                    bookings["flight-a"]["depart"],
                    bookings["flight-b"]["depart"],
                ) == ("13:00", "15:40")
                assert bookings[saved["added"]]["checkOutDate"] == "2027-02-09"
                feed = guest.request("/s/" + saved["share"] + "/calendar.ics")
                assert b"FICT-A7" not in feed and b"DTSTART:20270206T050000Z" in feed
            if phase == "return":
                assert lab.login("alex").request(root)["me"] == "alex"
                lab.idp.access = {"groups": []}
                lab.login("sin-grupo", status=403)
            path.write_text(json.dumps(saved))
            print(
                {
                    "seed": "Account · sesiones y permisos iniciales verificados",
                    "update": "Account · aprobación y nueva estancia guardadas en la candidata",
                    "return": "Account · sesiones, nueva estancia, aprobación, permisos y calendario recuperados",
                }[phase]
            )
        finally:
            app.terminate()
            app.wait(timeout=12)
    finally:
        lab.doCleanups()


if __name__ == "__main__":
    os.umask(0o077)
    run(sys.argv[1])
