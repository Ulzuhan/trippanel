"""Proyecta los edificios de pasajeros del extracto Overpass en un plano con norte arriba."""

import argparse
import json
import math
from pathlib import Path


# Los números son los rótulos del plano. Busuanga tiene un edificio sin número.
TERMINALS = {
    "CEB": {"T1": (336157549, 309031206), "T2": (565082418,)},
    "USU": {"T": (152008500,)},
    "MNL": {"T1": (303140568,), "T2": (303149554, 303140565, 303140566), "T3": (303142869,)},
}


def inside(lon, lat, ring):
    crossings = 0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > lat) != (y2 > lat) and lon < x1 + (x2 - x1) * (lat - y1) / (y2 - y1):
            crossings += 1
    return crossings % 2 == 1


def project(terminals, ways, services=()):
    rings = {}
    for ids in terminals.values():
        for way_id in ids:
            way = ways[way_id]
            ring = [(p["lon"], p["lat"]) for p in way["geometry"]]
            if way["tags"].get("aeroway") != "terminal" or len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError(f"Revisa el edificio OSM {way_id} antes de actualizar el plano.")
            rings[way_id] = ring
    lons, lats = zip(*(point for ring in rings.values() for point in ring))
    west, east, south, north = min(lons), max(lons), min(lats), max(lats)
    metres_lon = 111_200 * math.cos(math.radians((south + north) / 2))
    width, height = (east - west) * metres_lon, (north - south) * 111_200
    scale = min(292 / width, 170 / height)

    def pixel(lon, lat):
        return (round(180 + ((lon - west) * metres_lon - width / 2) * scale),
                round(102 + ((north - lat) * 111_200 - height / 2) * scale))

    outlines = {}
    for label, ids in terminals.items():
        polygons = []
        for way_id in ids:
            points = []
            for coord in rings[way_id][:-1]:
                point = pixel(*coord)
                if not points or points[-1] != point:
                    points.append(point)
            polygons.append(" ".join(f"{x},{y}" for x, y in points))
        # El primer edificio es el cuerpo principal de esta terminal.
        xs, ys = zip(*(pixel(*coord) for coord in rings[ids[0]]))
        outlines[label] = {"anchor": [round((min(xs) + max(xs)) / 2), round((min(ys) + max(ys)) / 2)],
                           "polygons": polygons}
    metres = max(m for m in (1, 5, 10, 20, 50, 100, 200, 500, 1000) if m * scale <= 62)
    result = {"terminals": outlines, "metres": metres, "bar": round(metres * scale)}
    levels = {}
    for service in services:
        tags = service["tags"]
        if not any(inside(service["lon"], service["lat"], ring) for ring in rings.values()):
            continue
        if tags.get("amenity") == "toilets":
            symbol = "A" if tags.get("wheelchair") in ("yes", "designated") else "WC"
        elif tags.get("information") == "office":
            symbol = "i"
        else:
            continue
        x, y = pixel(service["lon"], service["lat"])
        levels.setdefault(tags["level"], []).append([x, y, symbol])
    if levels:
        result["levels"] = levels
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extract", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    raw = json.loads(args.extract.read_text())
    ways = {way["id"]: way for way in raw["elements"] if way["type"] == "way"}
    services = [item for item in raw["elements"] if item["type"] == "node" and
                item["tags"].get("level", "").lstrip("-").isdigit() and
                item["tags"].get("access") in (None, "yes", "permissive")]
    airports = {}
    for code, terminals in TERMINALS.items():
        airports[code] = project(terminals, ways)
        floors = {}
        for label, ids in terminals.items():
            detail = project({label: ids}, ways, services)
            if "levels" in detail:
                floors[label] = detail
        if floors:
            airports[code]["floors"] = floors
    data = {"edition": raw["osm3s"]["timestamp_osm_base"][:10], "airports": airports}
    args.output.write_text("// © OpenStreetMap contributors · ODbL 1.0 · scripts/build_terminal_maps.py\n"
                           + "const TerminalGeometry = " + json.dumps(data, ensure_ascii=False, indent=2) + ";\n")


if __name__ == "__main__":
    main()
