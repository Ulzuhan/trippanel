"""Mide un OSRM MLD de Filipinas con cgroup v2, sin swap y con un volumen Linux en frío."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import http.client
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from routing import Router


ROUTES = {
    "Manila": ((14.5995, 120.9842), (14.5867, 120.9820)),
    "Dávao": ((7.0731, 125.6125), (7.1050, 125.6300)),
    "Cebú": ((10.293131, 123.905269), (10.318667, 123.978469)),
    "Luzón": ((14.5995, 120.9842), (16.4111, 120.5981)),
    "Mindanao": ((7.0731, 125.6125), (6.1154, 125.1716)),
}


def cebu_tables(router):
    # Ten distinct street locations in Cebu on the acceptance extract. Query in one batch.
    cebu = [(10.293131, 123.905269), (10.2947, 123.9016), (10.2963, 123.9023),
            (10.2994, 123.9003), (10.3032, 123.8985), (10.3098, 123.8930),
            (10.3103, 123.8910), (10.3170, 123.9065), (10.3280, 123.9170), (10.318667, 123.978469)]
    points = [{"lat": lat, "lon": lon} for lat, lon in cebu]

    def query(_):
        start = time.monotonic()
        matrix = router.duration_table(points)["seconds"]
        return matrix, round((time.monotonic() - start) * 1000, 2)

    expected, cold_ms = query(0)
    assert all(n is not None and n > 0 for i, row in enumerate(expected) for j, n in enumerate(row) if i != j)
    with ThreadPoolExecutor(max_workers=4) as clients:
        readings = list(clients.map(query, range(24)))
    assert all(matrix == expected for matrix, _ in readings)
    return {"cebu_table": {"stops": len(points), "cold_ms": cold_ms}}, sorted(ms for _, ms in readings)


def benchmark(args):
    cli = ["podman"] + (["--connection", args.connection] if args.connection else [])

    def pod(*command):
        return subprocess.check_output([*cli, *command], text=True).strip()

    # Refuse an absent volume before Podman could create an empty one automatically.
    pod("volume", "inspect", "--format", "{{.Name}}", args.volume)
    image = pod("image", "inspect", "--format", "{{.Id}}", args.image)
    limit = str(args.memory_mib) + "m"
    name = "trippanel-memory-" + uuid.uuid4().hex[:12]
    started = time.monotonic()
    pod("run", "-d", "--name", name, "--pull=never", "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges", "--memory", limit, "--memory-swap", limit, "--cpus", "1",
        "--pids-limit", "64", "-p", "127.0.0.1::5000", "-v", args.volume + ":/data:ro",
        image, "osrm-routed", "/data/region.osrm", "--algorithm", "mld", "--mmap=1", "-t", "1",
        "--verbosity", "INFO", "--disable-feature-dataset", "ROUTE_STEPS",
        "--disable-feature-dataset", "ROUTE_GEOMETRY")
    try:
        published = pod("port", name, "5000/tcp").splitlines()
        if not published:
            raise RuntimeError("El motor terminó antes de publicar su puerto")
        port = int(published[0].rsplit(":", 1)[1])
        router = Router("127.0.0.1", port, False, "Filipinas")

        def drive(city):
            a, b = (dict(lat=lat, lon=lon) for lat, lon in ROUTES[city])
            start = time.monotonic()
            result = router.driving(a, b)
            return (result["minutes"], result["metres"]), round((time.monotonic() - start) * 1000, 2)

        while True:
            try:
                with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=1)) as connection:
                    connection.request("GET", "/")
                    connection.getresponse().read()
                break
            except (OSError, http.client.HTTPException):
                if pod("inspect", "--format", "{{.State.Running}}", name) != "true" or time.monotonic() - started > 60:
                    raise
                time.sleep(0.2)
        if args.day_route:
            report, times = cebu_tables(router)
        else:
            first = {city: drive(city) for city in ROUTES}
            baseline = {city: result for city, (result, _) in first.items()}
            for city in ("Luzón", "Mindanao"):
                assert baseline[city][1] > 100_000, (city, baseline[city])
            subprocess.run([sys.executable, Path(__file__).with_name("philippines_routes.py"),
                            "--port", str(port), "--dataset", "Filipinas"], check=True, stdout=subprocess.DEVNULL)

            names = list(ROUTES) * 24
            with ThreadPoolExecutor(max_workers=4) as clients:
                readings = list(clients.map(drive, names))
            assert all(result == baseline[city] for city, (result, _) in zip(names, readings))
            times = sorted(elapsed for _, elapsed in readings)
            report = {"first_ms": {city: ms for city, (_, ms) in first.items()}, "routes_minutes_metres": baseline}

        def counter(filename):
            return pod("exec", name, "cat", "/sys/fs/cgroup/" + filename)

        events = {k: int(v) for k, v in (line.split() for line in counter("memory.events").splitlines())}
        stats = {k: int(v) for k, v in (line.split() for line in counter("memory.stat").splitlines())}
        peak = int(counter("memory.peak"))
        assert int(counter("memory.max")) == args.memory_mib * 1024**2
        assert int(counter("memory.swap.max")) == int(counter("memory.swap.current")) == 0
        assert events["oom"] == events["oom_kill"] == 0
        print(json.dumps({
            "image": image, "memory_limit_mib": args.memory_mib,
            **report,
            "peak_bytes": peak, "resident_anon_bytes": stats["anon"], "resident_file_bytes": stats["file"],
            "swap_bytes": 0, "events": events, "requests": len(times),
            "concurrency": 4, "p50_ms": statistics.median(times),
            "p95_ms": times[math.ceil(0.95 * len(times)) - 1], "max_ms": max(times)
        }, indent=2, ensure_ascii=False))
    except Exception:
        print(pod("inspect", "--format", "{{json .State}}", name), file=sys.stderr)
        print(pod("logs", "--tail", "12", name), file=sys.stderr)
        raise
    finally:
        pod("rm", "--force", name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--connection")
    parser.add_argument("--volume", required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--memory-mib", type=int, default=128)
    parser.add_argument("--day-route", action="store_true", help="mide tablas de diez paradas en Cebú")
    benchmark(parser.parse_args())
