import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import routing
import store


class RouteResponse(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.paths.append(self.path)
        status, response = self.server.reply
        data = json.dumps(response).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class Routing(unittest.TestCase):
    def test_directional_table_keeps_missing_roads_and_rejects_invalid_dimensions(self):
        client = routing.Router("127.0.0.1", 1, False, "Cebú")
        points = [{"lat": 10, "lon": i} for i in range(3)]
        matrix = [[0, None, 32], [42, 0, 0], [63, 7.2, 0]]
        with patch.object(routing.Router, "request", return_value={"durations": matrix}) as request:
            self.assertEqual(client.duration_table(points), {"seconds": matrix, "dataset": "Cebú", "openStreetMap": True})
            request.assert_called_once_with("table", points, "annotations=duration")
            for invalid in ({"durations": matrix[:1]}, {"durations": [row[:2] for row in matrix]},
                            {"durations": [[True] * 3] * 3}, {"durations": [[float("nan")] * 3] * 3},
                            {"durations": matrix, "fallback_speed_cells": [[1, 0]]}):
                request.return_value = invalid
                with self.assertRaises(store.Problem) as error:
                    client.duration_table(points)
                self.assertEqual(error.exception.status, 503)

    def test_operator_chooses_a_private_origin_and_labels_coverage(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(routing.Router.environment())
            os.environ["TRIPPANEL_OSRM_URL"] = "http://kaicorp-trippanel-routing:5000"
            with self.assertRaises(ValueError):
                routing.Router.environment()
            os.environ["TRIPPANEL_OSRM_DATASET"] = "Mapa de prueba, 2026-12"
            self.assertEqual(routing.Router.environment().port, 5000)
            for url in ("https://router.project-osrm.org", "http://8.8.8.8", "http://localhost:0",
                        "http://user@localhost", "http://localhost/route", "http://169.254.169.254"):
                os.environ["TRIPPANEL_OSRM_URL"] = url
                with self.subTest(url=url), self.assertRaises(ValueError):
                    routing.Router.environment()

    def test_two_points_only_rounding_and_provider_failures(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), RouteResponse) as http:
            http.paths = []
            thread = threading.Thread(target=http.serve_forever, daemon=True)
            thread.start()
            try:
                client = routing.Router("127.0.0.1", http.server_port, False, "Mapa de ensayo")
                points = ({"lat": 10.29, "lon": 123.91}, {"lat": 10.31, "lon": 123.98})
                http.reply = 200, {"code": "Ok", "routes": [{"duration": 610, "distance": 8965.5}]}
                self.assertEqual(client.driving(*points), {"minutes": 11, "metres": 8966,
                                 "dataset": "Mapa de ensayo", "openStreetMap": True})
                self.assertEqual(http.paths, ["/route/v1/driving/123.910000,10.290000;123.980000,10.310000"
                                              "?overview=false&steps=false&alternatives=false"
                                              "&skip_waypoints=true&generate_hints=false&radiuses=250;250"])
                for status, response, expected in (
                    (400, {"code": "NoSegment"}, 422), (200, {"code": "NoRoute"}, 422),
                    (302, {}, 503), (200, {"code": "Ok", "routes": []}, 503),
                    (200, {"code": "Ok", "routes": [{"duration": -1, "distance": 0}]}, 503),
                    (200, {"code": "Ok", "routes": [{"duration": 86401, "distance": 0}]}, 422),
                ):
                    http.reply = status, response
                    with self.subTest(response=response), self.assertRaises(store.Problem) as ctx:
                        client.driving(*points)
                    self.assertEqual(ctx.exception.status, expected)
            finally:
                http.shutdown()
                thread.join()
