"""Obtiene la referencia inmutable del motor con el verificador de la instalación CD v2 de KaiCorp."""

import argparse
from pathlib import Path
import sys


RELEASE = {
    "repository": "Ulzuhan/trippanel",
    "image": "ghcr.io/ulzuhan/trippanel-routing",
    "publish_workflow": ".github/workflows/docker.yml",
    "ci_workflow": ".github/workflows/ci.yml",
}


def verified_reference(tag, github, install):
    github.version(tag)
    if not install:
        raise ValueError("Falta la instalación verificada de CD v2.")
    commit = github.list_tags(RELEASE["repository"]).get(tag)
    if not commit:
        raise ValueError("El repositorio de TripPanel carece de ese tag.")
    facts = github.verify_release(RELEASE, tag, commit, gh=install["gh"], trusted_root=install["trusted_root"])
    labels = github.ghcr_labels(RELEASE["image"], facts["arm64_digest"])
    if labels.get("org.opencontainers.image.revision") != commit or labels.get("io.kaicorp.trippanel.component") != "trippanel-routing":
        raise ValueError("El manifiesto ARM64 no corresponde al motor y al commit solicitados.")
    return RELEASE["image"] + "@" + facts["index_digest"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cd-package", required=True, type=Path, help="directorio del paquete de CD v2 instalado")
    parser.add_argument("--tag", required=True)
    args = parser.parse_args()
    sys.path.insert(0, str(args.cd_package.resolve(strict=True) / "deploy/cd"))
    import kaicorp_cd
    import github

    installed = kaicorp_cd.load_install(kaicorp_cd.E.Paths())
    print(verified_reference(args.tag, github, installed))
