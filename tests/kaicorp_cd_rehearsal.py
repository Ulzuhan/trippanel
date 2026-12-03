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


def check_automatic_updates(lab, record, installed_tag):
    service, name = record["service"], record["container"]["name"]
    # Start where an operator has completed the supervised installation.
    lab.engine.corte(service, installed_tag)
    previous = lab.host.by_name(name)
    record["policy"] = "auto"
    patch_tag, next_tag = "v0.1.2", "v0.1.3"
    lab.releases[service].update({patch_tag: "a" * 40, next_tag: "b" * 40})
    lab.tested_pair[patch_tag] = record["baseline"]["image"]
    copies = list(lab.host.copied)
    lab.assertIn("otro par", lab.engine.cycle(apply=False)["services"][service])
    lab.tested_pair[patch_tag] = previous["ImageName"]
    lab.policy[patch_tag] = {"deploy": "manual", "reason": "Migración supervisada"}
    lab.assertIn("manual (deploy.json)", lab.engine.cycle(apply=False)["services"][service])
    lab.assertEqual(lab.host.copied, copies)
    lab.assertEqual(lab.read_pins()[name], previous["Id"])

    lab.policy[patch_tag] = {"deploy": "auto"}
    image = lab.candidate_ref(service, patch_tag)
    lab.host.healthy.add(image)
    lab.assertEqual(lab.engine.cycle(apply=True)["services"][service], "desplegada " + patch_tag)
    active = lab.host.by_name(name)
    lab.assertEqual(active["ImageName"], image)
    lab.assertEqual(active["HostConfig"]["MemorySwap"], 384 * 1024**2)
    lab.assertEqual(lab.read_pins()[name], active["Id"])
    lab.assertEqual(lab.engine.writers(record), [active["Id"]])
    lab.assertEqual(len(lab.host.copied), len(copies) + 1)

    lab.tested_pair[next_tag] = image
    candidate = lab.candidate_ref(service, next_tag)
    lab.host.healthy.add(candidate)
    http = lab.host.http
    public = record["probes"]["public"]["url"]
    requests = []

    def probe(url, **kwargs):
        status, body = http(url, **kwargs)
        if lab.host.by_name(name)["ImageName"] == candidate:
            if url.split("?", 1)[0] == public:
                status, body = 503, b""
            requests.append(status)
        return status, body

    with patch.object(lab.host, "http", side_effect=probe):
        result = lab.engine.cycle(apply=True)["services"][service]
    lab.assertIn("vuelta atrás", result)
    lab.assertIn(200, requests)
    lab.assertIn(503, requests)
    lab.assertTrue(lab.state(service)["blocked"])
    lab.assertIn(next_tag, lab.state(service)["failed_tags"])
    lab.assertEqual(lab.host.by_name(name)["Id"], active["Id"])
    lab.assertEqual(lab.read_pins()[name], active["Id"])
    lab.assertEqual(lab.engine.writers(record), [active["Id"]])
    lab.assertIn("bloqueado", lab.engine.cycle(apply=True)["services"][service])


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
        inputs = (infra, tag, digest("ensayo"), port, "/srv/kaicorp/stage/trippanel/test.env")
        record = render(*inputs)
        lab.assertIs(record["container"]["no_swap"], True)
        lab.assertEqual(render(*inputs, no_swap=True), record)
        with lab.assertRaisesRegex(ValueError, "swap desactivada"):
            render(*inputs, no_swap=False)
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
        lab.engine.set_enabled("docdrop", False)
        lab.engine.set_enabled(service, True)

        preview = lab.engine.cycle(apply=False)["services"][service]
        lab.assertIn("servicio manual", preview)
        lab.assertEqual(lab.host.by_name(name)["Id"], original)
        lab.assertFalse(lab.host.copied)
        lab.host.healthy.add(lab.candidate_ref(service, update))
        lab.engine.corte(service, update)
        active = lab.host.by_name(name)
        lab.assertEqual(active["ImageName"], lab.candidate_ref(service, update))
        for container in (lab.host.c[original], active):
            lab.assertEqual(container["HostConfig"]["Memory"], 384 * 1024**2)
            lab.assertEqual(container["HostConfig"]["MemorySwap"], 384 * 1024**2)
        lab.assertEqual(lab.read_pins()[name], active["Id"])
        lab.assertEqual(lab.host.copied[0][0], ("/vol/" + record["data"]["paths"][0],))
        lab.engine.manual_rollback(service)
        lab.assertEqual(lab.host.by_name(name)["Id"], original)
        lab.assertTrue(lab.host.by_name(name)["State"]["Running"])
        check_routing_release(github, lab)
        lab.assertEqual(lab.read_pins()[name], original)
        check_automatic_updates(lab, record, update)
        print("CD v2 simulado · alta manual, admisión del motor, parche automático, copia y retorno tras fallo público verificados.")
    finally:
        lab.tearDown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--infra", required=True, type=Path)
    parser.add_argument("--no-swap", action="store_true", help="opción de v0.1.0; el ensayo siempre comprueba la swap")
    args = parser.parse_args()
    exercise(args.infra.resolve())
