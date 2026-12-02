"""Ensayo sin red con el motor y el simulador de Podman del checkout de infraestructura."""

import argparse
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.kaicorp_service import render
from scripts.kaicorp_routing_image import RELEASE, verified_reference


def check_routing_release(github, lab):
    tag, commit = "v0.1.0", "7" * 40
    image = RELEASE["image"]
    index, arm = "sha256:" + "8" * 64, "sha256:" + "9" * 64
    install = {"gh": "/ensayo/gh", "trusted_root": "/ensayo/root.jsonl"}
    labels = {"org.opencontainers.image.revision": commit, "io.kaicorp.trippanel.component": "trippanel-routing"}
    with patch.object(github, "list_tags", return_value={tag: commit}), \
         patch.object(github, "on_main", return_value=True), \
         patch.object(github, "workflow_succeeded", return_value=True), \
         patch.object(github, "ghcr_index", return_value={"index_digest": index, "arm64_digest": arm, "raw": b"OCI"}), \
         patch.object(github, "verify_attestation") as attest, \
         patch.object(github, "deploy_policy", return_value={"deploy": "manual"}), \
         patch.object(github, "ghcr_labels", return_value=labels) as read_labels:
        lab.assertEqual(verified_reference(tag, github, install), image + "@" + index)
        read_labels.assert_called_once_with(image, arm)
        attest.assert_called_once_with(install["gh"], install["trusted_root"], repository=RELEASE["repository"],
                                      workflow=RELEASE["publish_workflow"], tag=tag, commit=commit,
                                      index_digest=index, index_raw=b"OCI")
        for field in labels:
            with patch.dict(labels, {field: "otro"}), lab.assertRaises(ValueError):
                verified_reference(tag, github, install)
        attest.side_effect = github.GitHubError("firma rechazada por el ensayo")
        with lab.assertRaises(github.GitHubError):
            verified_reference(tag, github, install)
        with lab.assertRaises(ValueError):
            verified_reference("v0.1.1", github, install)


def exercise(infra):
    sys.path.insert(0, str(infra / "deploy/cd"))
    from test_engine import EngineCase, digest
    import ficha
    import github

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
        check_routing_release(github, lab)
        lab.assertEqual(lab.read_pins()[name], original)
        print("CD v2 simulado · política manual, copia, promoción, retorno y admisión del motor verificados.")
    finally:
        lab.tearDown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--infra", required=True, type=Path)
    exercise(parser.parse_args().infra.resolve())
