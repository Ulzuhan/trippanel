"""Genera el fondo local desde ne_50m_land.geojson de Natural Earth v5.1.2."""

import argparse
import hashlib
import json
from pathlib import Path

SOURCE_SHA256 = "e874b27a51d146452be360cafb3cc50c86001074a67d534113e6534682f9826b"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    raw = args.source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SOURCE_SHA256:
        parser.error("La fuente no corresponde a la versión registrada.")
    polygons = []
    for feature in json.loads(raw)["features"]:
        geo = feature["geometry"]
        parts = (
            geo["coordinates"]
            if geo["type"] == "MultiPolygon"
            else [geo["coordinates"]]
        )
        for polygon in parts:
            rings = []
            for ring in polygon:
                coords = []
                for x, y in ring:
                    point = [round(x * 1000), round(y * 1000)]
                    if coords[-2:] != point:
                        coords.extend(point)
                if len(coords) >= 8:
                    rings.append(coords)
            if rings:
                polygons.append(rings)
    args.output.write_text(json.dumps(polygons, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
