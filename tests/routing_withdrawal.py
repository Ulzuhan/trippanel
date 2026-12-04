"""Ensayo con imágenes locales y un grafo de Filipinas ya preparado, en una VM Linux de laboratorio."""

import argparse
from contextlib import contextmanager, ExitStack
import json
import subprocess
import time
from urllib.error import URLError
from urllib.request import urlopen
from uuid import uuid4

from philippines_routes import trip_connection
from test_trip import Browser

GRAPH_SHA256 = "606536dd9a72f1adb2b36f33579986f07dea6ffd9087e08511af9a2ef2ac25fc"


def pod(*args):
    return subprocess.check_output(["podman", *args], text=True).strip()


def counters(name, limit_mib):
    def read(key):
        return pod("exec", name, "cat", "/sys/fs/cgroup/memory." + key)
    assert int(read("max")) == limit_mib * 1024**2
    assert int(read("swap.max")) == int(read("swap.current")) == 0
    events = dict(line.split() for line in read("events").splitlines())
    assert events["oom"] == events["oom_kill"] == "0"
    return int(read("peak"))


@contextmanager
def web(image, network, volume, *, motor=False, restored=False):
    env = ["-e", "TRIPPANEL_STREET_TILES=https://tile.openstreetmap.org/{z}/{x}/{y}.png"]
    if motor:
        env.extend(["-e", "TRIPPANEL_OSRM_URL=http://motor:5000",
                    "-e", "TRIPPANEL_OSRM_DATASET=Filipinas 2026-12-01"])
    else:
        env.extend(["-e", "TRIPPANEL_REQUIRE_EXISTING_DB=1"])
    db = "/data/restored.db" if restored else "/data/trippanel.sqlite3"
    cid = pod("run", "-d", "--pull=never", "--network", network, "--read-only", "--cap-drop=all",
              "--security-opt=no-new-privileges", "--pids-limit=120", "--memory=384m", "--memory-swap=384m",
              "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=96m", "-v", volume + ":/data:rw,nosuid,nodev",
              "-p", "127.0.0.1::8765", *env, image, "python3", "server.py", "--listen", "0.0.0.0", "--db", db)
    try:
        port = int(pod("port", cid, "8765/tcp").removeprefix("127.0.0.1:"))
        for _ in range(50):
            try:
                with urlopen(f"http://127.0.0.1:{port}/healthz", timeout=1) as response:
                    if json.load(response) == {"status": "ok"}:
                        break
            except (URLError, OSError):
                time.sleep(0.2)
        else:
            raise RuntimeError("La web de ensayo no respondió a la sonda de salud.")
        yield cid, port
    finally:
        pod("stop", cid)
        pod("rm", "-v", cid)


def rehearse(args):
    for image in (args.web, args.motor):
        assert pod("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image) == "linux/arm64"
    assert pod("volume", "inspect", "--format", "{{.Name}}", args.graph) == args.graph
    pod("run", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=all",
        "--security-opt=no-new-privileges", "--memory=128m", "--memory-swap=128m",
        "-v", args.graph + ":/data:ro", "--entrypoint=sh", args.motor, "-ec",
        'test "$(id -u)" = 1001; cd /data; echo "$1  graph.sha256" | sha256sum -c -; sha256sum -c graph.sha256',
        "sh", GRAPH_SHA256)
    trial = "trippanel-retirada-" + uuid4().hex
    peaks = {}
    with ExitStack() as cleanup:
        network = pod("network", "create", trial)
        cleanup.callback(pod, "network", "rm", network)
        volume = pod("volume", "create", trial)
        cleanup.callback(pod, "volume", "rm", volume)
        engine = pod("run", "-d", "--pull=never", "--network", network, "--network-alias", "motor",
                     "--read-only", "--cap-drop=all", "--security-opt=no-new-privileges", "--pids-limit=64",
                     "--memory=128m", "--memory-swap=128m", "--cpus=1", "-v", args.graph + ":/data:ro",
                     args.motor, "osrm-routed", "/data/region.osrm", "--algorithm", "mld", "--mmap=1",
                     "-t", "1", "--disable-feature-dataset", "ROUTE_STEPS", "--disable-feature-dataset",
                     "ROUTE_GEOMETRY", "--verbosity", "WARNING")
        cleanup.callback(pod, "rm", "-fv", engine)
        with web(args.web, network, volume, motor=True) as (app, port):
            # An empty query returns 400 once OSRM is listening inside the test network.
            for _ in range(60):
                try:
                    pod("exec", app, "python3", "-c",
                        "import http.client; c=http.client.HTTPConnection('motor',5000,timeout=1); "
                        "c.request('GET','/'); assert c.getresponse().status == 400")
                    break
                except subprocess.CalledProcessError:
                    if pod("inspect", "--format", "{{.State.Running}}", engine) != "true":
                        raise RuntimeError("El motor terminó al abrir el grafo.")
                    time.sleep(0.25)
            else:
                raise RuntimeError("El motor no estuvo listo a tiempo.")
            owner, route, computed = trip_connection(port)
            assert computed["minutes"] == 33 and computed["remaining_minutes"] == -8
            trip = route.split("/connections/")[0]
            reader = Browser(port)
            invite = owner.post(trip + "/invite", {"member": "noa"})["token"]
            reader.post("/api/join", {"token": invite})
            ticket = owner.get(trip + "/documents/flight-a")
            shared = "/s/" + owner.post(trip + "/share")["share"] + "/calendar.ics"
            calendar = owner.get(shared)
            peaks["motor"] = counters(engine, 128)
            pod("stop", engine)
            started = time.monotonic()
            failure = owner.get(route, 503)
            unavailable_ms = round((time.monotonic() - started) * 1000)
            assert "introducir tu estimación" in failure["error"]
            assert owner.get("/healthz") == {"status": "ok"}
            saved = owner.get(trip)["connections"][0]
            assert saved["source"] == "osrm" and saved["margin"] == computed["display"]
            assert saved["margin"].encode() in owner.get(trip + "/offline")
            manual = {"arriving": "ferry-a", "departing": "flight-a", "minimum": 40, "maximum": 55,
                      "source": "personal", "version": saved["version"]}
            reader.post(trip + "/connection-estimate", manual, 403)
            owner.post(trip + "/connection-estimate", manual)
            peaks["web_durante_retirada"] = counters(app, 384)

        for restored in (False, True):
            with web(args.web, network, volume, restored=restored) as (app, port):
                owner.port = reader.port = port
                state = owner.get(trip)
                assert state["routingAvailable"] is False and state["streetMap"]["host"] == "tile.openstreetmap.org"
                link = state["connections"][0]
                assert (link["minimum"], link["maximum"], link["source"], link["margin"]) == (
                    40, 55, "personal", "Margen estimado de -30 a -15 min")
                assert link["margin"].encode() in owner.get(trip + "/offline")
                assert owner.get(trip + "/documents/flight-a") == ticket
                reader.get(trip + "/documents/flight-a", 404)
                if restored:
                    owner.get(shared, 404)
                    shared = "/s/" + owner.post(trip + "/share")["share"] + "/calendar.ics"
                assert owner.get(shared) == calendar
                if not restored:
                    pod("exec", app, "python3", "recovery.py", "backup", "--db", "/data/trippanel.sqlite3",
                        "--output", "/data/ensayo.db")
                    pod("exec", app, "python3", "recovery.py", "restore", "--backup", "/data/ensayo.db",
                        "--db", "/data/restored.db")
                peaks["web_restaurada" if restored else "web_sin_motor_y_copia"] = counters(app, 384)
    print(json.dumps({"ruta_min": computed["minutes"], "respuesta_sin_motor_ms": unavailable_ms,
                      "margen_manual": link["margin"],
                      "picos_bytes": peaks}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", required=True, help="imagen ARM64 de TripPanel disponible por digest")
    parser.add_argument("--motor", required=True, help="imagen ARM64 de OSRM disponible por digest")
    parser.add_argument("--graph", required=True, help="volumen de laboratorio con el grafo verificado de Filipinas")
    rehearse(parser.parse_args())
