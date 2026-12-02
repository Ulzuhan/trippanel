"""Ensayo sin red con el motor y el simulador de Podman del checkout de infraestructura."""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.kaicorp_service import render


def exercise(infra):
    sys.path.insert(0, str(infra / "deploy/cd"))
    from test_engine import EngineCase, digest
    import ficha

    lab = EngineCase()
    lab.setUp()
    try:
        service = "trippanel"
        tag, update = "v0.1.0", "v0.1.1"
        catalog = ficha.load_all(infra / "deploy/services")
        used = {ficha.local_port(f) for f in catalog.values() if f["service"] != service}
        port = next(p for p in range(13476, 20000) if p not in used)
        record = render(infra, tag, digest("ensayo"), port, "/srv/kaicorp/stage/trippanel/test.env")
        for port in (ficha.local_port(catalog["docdrop"]), 80):
            with lab.assertRaises(ValueError):
                render(infra, tag, digest("ensayo"), port, record["container"]["env_file"])
        name = record["container"]["name"]
        baseline = record["baseline"]["image"]
        lab.fichas[service] = record
        lab.host.healthy.add(baseline)
        original = lab.host.add_running(record, baseline)
        lab.pins[name] = original
        lab.write_pins()
        lab.releases[service] = {tag: "5" * 40, update: "6" * 40}
        lab.engine.set_enabled(service, True)

        preview = lab.engine.cycle(apply=False)["services"][service]
        lab.assertIn("servicio manual", preview)
        lab.assertEqual(lab.host.by_name(name)["Id"], original)
        lab.assertFalse(lab.host.copied)
        lab.host.healthy.add(lab.candidate_ref(service, update))
        lab.engine.corte(service, update)
        active = lab.host.by_name(name)
        lab.assertEqual(active["ImageName"], lab.candidate_ref(service, update))
        lab.assertEqual(lab.read_pins()[name], active["Id"])
        lab.assertEqual(lab.host.copied[0][0], ("/vol/" + record["data"]["paths"][0],))
        lab.engine.manual_rollback(service)
        lab.assertEqual(lab.host.by_name(name)["Id"], original)
        lab.assertTrue(lab.host.by_name(name)["State"]["Running"])
        lab.assertEqual(lab.read_pins()[name], original)
        print("CD v2 simulado: política manual, copia del volumen, promoción y retorno verificados.")
    finally:
        lab.tearDown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--infra", required=True, type=Path)
    exercise(parser.parse_args().infra.resolve())
