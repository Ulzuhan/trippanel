"""Genera en stdout la ficha manual, comprobándola con el checkout de infraestructura."""

import argparse
import importlib.util
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile


def render(infra, tag, digest, port, env_file, *, no_swap=True):
    if no_swap is not True:
        raise ValueError("el perfil de TripPanel en KaiCorp requiere 384 MiB de RAM con swap desactivada")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise ValueError("se requiere el digest sha256 completo de la imagen base")
    cd = infra / "deploy"
    spec = importlib.util.spec_from_file_location("kaicorp_ficha", cd / "cd/ficha.py")
    schema = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(schema)
    services = cd / "services"
    if not services.is_dir():
        raise ValueError("falta el catálogo deploy/services del checkout")
    image = "ghcr.io/ulzuhan/trippanel"
    name = "kaicorp-trippanel-member-origin"
    volume = name + "-data"
    host = "trippanel.kaicorplabs.com"
    candidate = {
        "schema": 1,
        "service": "trippanel",
        "repository": "Ulzuhan/trippanel",
        "image": image,
        "publish_workflow": ".github/workflows/docker.yml",
        "ci_workflow": ".github/workflows/ci.yml",
        "policy": "manual",
        "baseline": {"tag": tag, "image": f"{image}@{digest}"},
        "rollback_label": "io.kaicorp.trippanel.rollback-image",
        "container": {
            "name": name,
            "networks": ["kaicorp-recovery-private"],
            "publish": f"127.0.0.1:{port}:8765",
            "memory": "384m",
            "no_swap": True,
            "pids_limit": 120,
            "tmpfs": ["/tmp:rw,noexec,nosuid,nodev,size=96m,mode=1777"],
            "volumes": [f"{volume}:/data:rw,nosuid,nodev"],
            "env_file": env_file,
            "env": {"HOME": "/data"},
            "stop_timeout_s": 10,
        },
        "data": {"paths": [volume]},
        "probes": {
            "local": {"path": "/healthz", "host": host, "status": 200},
            "public": {"url": f"https://{host}/healthz", "status": 200},
        },
    }
    with tempfile.TemporaryDirectory() as temp:
        catalog = Path(temp) / "services"
        shutil.copytree(services, catalog, symlinks=True, ignore=shutil.ignore_patterns("trippanel.json"))
        (catalog / "trippanel.json").write_text(json.dumps(candidate), encoding="utf-8")
        return schema.load_all(catalog)["trippanel"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--infra", type=Path, required=True, help="checkout de confianza de kaicorplabs-infra")
    parser.add_argument("--tag", required=True, help="versión instalada y comprobada en el alta")
    parser.add_argument("--digest", required=True, help="digest de la imagen instalada, incluido sha256:")
    parser.add_argument("--port", required=True, type=int, help="puerto de loopback asignado")
    parser.add_argument("--env-file", required=True, help="ruta en el host, bajo /srv/kaicorp")
    parser.add_argument("--no-swap", action="store_true", help="opción de v0.1.0; la ficha siempre desactiva la swap")
    args = parser.parse_args()
    try:
        record = render(args.infra, args.tag, args.digest, args.port, args.env_file)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    json.dump(record, sys.stdout, indent=2)
    print()


if __name__ == "__main__":
    main()
