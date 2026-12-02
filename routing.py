"""Cliente para un OSRM administrado por el operador con el perfil de coche."""

import http.client
import ipaddress
import json
import math
import os
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

import store


@dataclass(frozen=True)
class Router:
    host: str
    port: int
    secure: bool
    dataset: str
    osm_data: bool = True

    @classmethod
    def environment(cls):
        raw = os.getenv("TRIPPANEL_OSRM_URL", "").strip()
        dataset = os.getenv("TRIPPANEL_OSRM_DATASET", "").strip()
        if not raw and not dataset:
            return None
        url = urlsplit(raw)
        host = url.hostname or ""
        try:
            addr = ipaddress.ip_address(host)
            private = (addr.is_loopback or addr.is_private) and not (addr.is_link_local or addr.is_unspecified or addr.is_multicast)
        except ValueError:
            private = bool(re.fullmatch(r"[a-z][a-z0-9-]{0,62}(?:\.internal)?", host))
        if (url.scheme not in ("http", "https") or not private or url.username is not None
                or url.password is not None or url.query or url.fragment or url.path not in ("", "/") or url.port == 0
                or not dataset or len(dataset) > 100 or not dataset.isprintable()):
            raise ValueError("Configura el origen privado de OSRM y la región o versión del mapa.")
        secure = url.scheme == "https"
        return cls(host, url.port or (443 if secure else 80), secure, dataset)

    def request(self, service, points, options):
        coords = ";".join(f"{p['lon']:.6f},{p['lat']:.6f}" for p in points)
        radiuses = ";".join("250" for _ in points)
        path = f"/{service}/v1/driving/{coords}?{options}&skip_waypoints=true&generate_hints=false&radiuses={radiuses}"
        connection = (http.client.HTTPSConnection if self.secure else http.client.HTTPConnection)(
            self.host, self.port, timeout=4
        )
        try:
            connection.request("GET", path, headers={"Accept": "application/json"})
            response = connection.getresponse()
            raw = response.read(32769)
            if len(raw) > 32768 or response.status not in (200, 400):
                raise ValueError
            data = json.loads(raw)
            if data["code"] in ("NoRoute", "NoSegment", "NoTable"):
                raise store.Problem(422, "El mapa disponible no tiene una ruta en coche entre estas paradas.")
            if response.status != 200 or data["code"] != "Ok":
                raise ValueError
            return data
        except (OSError, http.client.HTTPException, ValueError, TypeError, KeyError):
            raise store.Problem(503, "El motor de rutas no está disponible. Puedes introducir tu estimación.") from None
        finally:
            connection.close()

    def driving(self, origin, destination):
        data = self.request("route", [origin, destination], "overview=false&steps=false&alternatives=false")
        try:
            route = data["routes"][0]
            seconds, metres = route["duration"], route["distance"]
            if not all(type(n) in (float, int) and n >= 0 and math.isfinite(n) for n in (seconds, metres)):
                raise ValueError
            minutes = math.ceil(seconds / 60)
            if minutes > 1440:
                raise store.Problem(422, "El trayecto calculado supera las 24 horas de esta conexión.")
            return {"minutes": minutes, "metres": round(metres), "dataset": self.dataset,
                    "openStreetMap": self.osm_data}
        except (ValueError, TypeError, IndexError, KeyError, OverflowError):
            raise store.Problem(503, "El motor de rutas no está disponible. Puedes introducir tu estimación.") from None

    def duration_table(self, points):
        size = len(points)
        if not 2 <= size <= 10:
            raise store.Problem(400, "Elige de dos a diez paradas.")
        data = self.request("table", points, "annotations=duration")
        matrix = data.get("durations")
        if (not isinstance(matrix, list) or len(matrix) != size or data.get("fallback_speed_cells")
                or any(not isinstance(row, list) or len(row) != size for row in matrix)
                or any(n is not None and (type(n) not in (int, float) or not 0 <= n <= 1e12)
                       for row in matrix for n in row)):
            raise store.Problem(503, "El motor devolvió una tabla de tiempos no válida.")
        return {"seconds": matrix, "dataset": self.dataset, "openStreetMap": self.osm_data}
