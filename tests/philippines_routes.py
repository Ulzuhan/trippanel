"""Prueba la cobertura del grafo regional servido en un puerto de loopback."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import routing
import server
import store
from test_trip import Browser
from image_smoke import concurrent_itineraries


def trip_connection(port):
    owner = Browser(port)
    trip = "/api/trips/" + owner.post("/api/demo")["id"]
    route = trip + "/connections/ferry-a/flight-a/driving"
    # Las coordenadas redondeadas del lote caen fuera de la tolerancia en esta edición.
    owner.get(route, 422)
    # Dos puntos de carretera del extracto cerca del puerto y del aeropuerto.
    # Son ubicaciones de ensayo, no instrucciones de recogida o embarque.
    for booking, slot, lat, lon in (
        ("ferry-a", "to", 10.293131, 123.905269),
        ("flight-a", "from", 10.318667, 123.978469),
    ):
        owner.post(trip + "/bookings/" + booking + "/place", {
            "slot": slot, "lat": lat, "lon": lon, "version": 0,
        })
    reply = owner.get(route)
    assert reply["minutes"] > 0 and reply["metres"] > 0
    for msg in ("m01", "m02", "m03"):
        owner.post(trip + "/replay/" + msg)
    owner.post(trip + "/changes/m03/approve")
    owner.post(trip + "/connection-estimate", {"arriving": "ferry-a", "departing": "flight-a",
               "minimum": reply["minutes"], "maximum": reply["minutes"], "source": "osrm", "version": 0})
    link = owner.get(trip)["connections"][0]
    assert link["gross"] == 25 and link["minimum"] == link["maximum"] == reply["minutes"]
    remaining = link["gross"] - reply["minutes"]
    assert link["margin"] == f"Margen estimado de {remaining} min" and link["source"] == "osrm"
    report = {**reply, "original_stops_http": 422, "gross_minutes": 25,
              "remaining_minutes": remaining, "display": link["margin"]}
    return owner, route, report


def mixed_load(app_port):
    """Solo para una instalación de ensayo. Crea dos viajes con datos sintéticos."""
    owner, route, expected = trip_connection(app_port)
    times = []
    with ThreadPoolExecutor(1) as worker:
        pdfs = worker.submit(concurrent_itineraries, f"http://127.0.0.1:{app_port}", owner.cookie)
        while not pdfs.done():
            start = time.monotonic()
            result = owner.get(route)
            assert (result["minutes"], result["metres"]) == (expected["minutes"], expected["metres"])
            times.append(round(1000 * (time.monotonic() - start), 2))
            time.sleep(0.2)
        files = pdfs.result()
        assert len(files) == 2 and all(f.startswith(b"%PDF-") for f in files)
    assert times
    print(json.dumps({"route": expected, "pdf": len(files), "route_requests": len(times),
                      "slowest_route_ms": max(times)}, ensure_ascii=False))


def check(port, dataset):
    router = routing.Router("127.0.0.1", port, False, dataset)
    samples = {}
    # Puntos de consulta de carretera, sin identidades ni reservas reales.
    for city, points in {
        "Manila": [(14.5995, 120.9842), (14.5867, 120.9820)],
        "Dávao": [(7.0731, 125.6125), (7.1050, 125.6300)],
    }.items():
        a, b = (dict(lat=lat, lon=lon) for lat, lon in points)
        started = time.monotonic()
        reply = router.driving(a, b)
        assert reply["minutes"] > 0 and reply["metres"] > 0 and reply["openStreetMap"]
        samples[city] = {**reply, "elapsed_ms": round(1000 * (time.monotonic() - started))}
    with TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as app:
        app.db_path, app.router = Path(tmp) / "trip.db", router
        with closing(store.connect(app.db_path)) as db:
            store.initialize(db)
        threading.Thread(target=app.serve_forever, daemon=True).start()
        try:
            _, _, samples["Cebú · viaje de aceptación"] = trip_connection(app.server_port)
        finally:
            app.shutdown()
    print(json.dumps(samples, indent=2, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--port", type=int, help="puerto del OSRM regional en loopback")
    mode.add_argument("--test-app-port", type=int, help="puerto de TripPanel con OSRM, crea viajes de prueba y exporta dos PDF")
    parser.add_argument("--dataset")
    args = parser.parse_args()
    if args.test_app_port:
        mixed_load(args.test_app_port)
    elif args.dataset:
        check(args.port, args.dataset)
    else:
        parser.error("--port necesita --dataset")
