"""Procesa un mapa ficticio y prueba TripPanel contra el binario real de OSRM."""

import argparse
import json
from contextlib import ExitStack, closing
from http.server import ThreadingHTTPServer
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import routing
import server
import store
from test_trip import Browser


def check(engine, connection, image, browser_command):
    cli = [engine] + (["--connection", connection] if connection else [])
    name = "trippanel-osrm-test-" + uuid4().hex[:12]
    volume = name + "-data"

    def run(*args, **kwargs):
        return subprocess.run([*cli, *args], check=True, **kwargs)

    with ExitStack() as stack:
        if not image:
            image = "localhost/" + name + ":test"
            run("build", "-t", image, str(ROOT / "deploy/osrm"))
            stack.callback(run, "image", "rm", image)
        run("volume", "create", volume)
        stack.callback(run, "volume", "rm", volume)
        prepare = """cat > /data/lab.osm
osrm-extract -t 1 -p /opt/car.lua /data/lab.osm
osrm-partition -t 1 /data/lab.osrm
osrm-customize -t 1 /data/lab.osrm"""
        run("run", "--rm", "-i", "--network=none", "-v", volume + ":/data",
            "--entrypoint", "sh", image, "-ec", prepare, input=(ROOT / "fixtures/routing-network.osm").read_bytes())
        run("run", "-d", "--name", name, "--read-only", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--cpus", "1", "--memory", "128m", "--memory-swap", "128m",
            "-p", "127.0.0.1::5000", "-v", volume + ":/data:ro",
            image, "osrm-routed", "/data/lab.osrm", "--algorithm", "mld", "--mmap=1", "-t", "1",
            "--disable-feature-dataset", "ROUTE_STEPS", "--disable-feature-dataset", "ROUTE_GEOMETRY",
            "--verbosity", "WARNING")
        stack.callback(run, "rm", "-f", name)
        endpoint = run("port", name, "5000/tcp", capture_output=True, text=True).stdout.strip()
        router = routing.Router("127.0.0.1", int(endpoint.rsplit(":", 1)[1]), False, "Red ficticia de prueba", False)
        for attempt in range(40):
            try:
                sample = router.driving({"lat": 10.29, "lon": 123.91}, {"lat": 10.31, "lon": 123.98})
                break
            except store.Problem as error:
                if error.status != 503 or attempt == 39:
                    raise
                time.sleep(0.25)
        assert 5 < sample["minutes"] < 40 and 7000 < sample["metres"] < 15000, sample
        tmp = stack.enter_context(tempfile.TemporaryDirectory())
        app = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), server.Handler))
        app.db_path, app.router = Path(tmp) / "trip.db", router
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        stack.callback(app.shutdown)
        owner = Browser(app.server_port)
        trip = "/api/trips/" + owner.post("/api/demo")["id"]
        url = trip + "/connections/ferry-a/flight-a/driving"
        assert owner.get(url) == sample
        stops = [{"key": "ferry-a/to", "revision": 0, "lat": 10.29, "lon": 123.91}]
        for i, lon in enumerate((123.95, 123.92)):
            key = f"visita-del-puerto-{i}"
            owner.post(trip + "/ideas/" + key, {"name": f"Visita {i}", "day": "2027-02-06", "shared": False,
                                                "lat": 10.30, "lon": lon, "version": 0})
            stops.append({"key": "idea/" + key, "lat": 10.30, "lon": lon})
        stops.append({"key": "flight-a/from", "revision": 0, "lat": 10.31, "lon": 123.98})
        table = owner.post(trip + "/day-route/driving", {"day": "2027-02-06", "stops": stops})["seconds"]
        assert all(len(row) == 4 for row in table) and len(table) == 4
        assert table[0][2] + table[2][1] + table[1][3] < table[0][1] + table[1][2] + table[2][3]
        print("Cuatro paradas consultadas en una tabla de OSRM con el límite de 128 MiB.", flush=True)
        assert owner.get(trip)["connections"][0]["minimum"] is None
        owner.post(trip + "/connection-estimate", {
            "arriving": "ferry-a", "departing": "flight-a", "version": 0, "source": "osrm",
            "minimum": sample["minutes"], "maximum": sample["minutes"],
        })
        connection_estimate = owner.get(trip)["connections"][0]
        assert connection_estimate["source"] == "osrm" and connection_estimate["maximum"] == sample["minutes"]
        viewer = Browser(app.server_port)
        viewer.post("/api/join", {"token": owner.post(trip + "/invite", {"member": "noa"})["token"]})
        viewer.get(url, 403)
        owner.post(trip + "/bookings/ferry-a/place", {"slot": "to", "lat": 0, "lon": 0, "version": 0})
        owner.get(url, 422)
        print("OSRM real, consulta voluntaria y ausencia de cobertura verificadas.", json.dumps(sample), flush=True)
        if browser_command:
            subprocess.run([*browser_command, f"http://127.0.0.1:{app.server_port}", tmp], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=["docker", "podman"], default="docker")
    parser.add_argument("--connection")
    parser.add_argument("--image", help="imagen ya construida para probar exactamente sus bytes")
    parser.add_argument("browser", nargs=argparse.REMAINDER, help="comando opcional que recibe el origen local")
    args = parser.parse_args()
    check(args.engine, args.connection, args.image, args.browser)
