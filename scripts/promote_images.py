"""Promueve las dos imágenes atestadas de una release, conservando sus digests."""

import argparse
import hashlib
import json
import re
import subprocess

from .release_gate import release_version


def verify_remote(reference, digest):
    raw = subprocess.check_output(["skopeo", "inspect", "--raw", "docker://" + reference])
    if "sha256:" + hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("El registro sirve otro manifiesto para " + reference)


def promote(tag, routing, application):
    release_version(tag)
    version = tag[1:]
    pending = []
    for reference, package in ((routing, "trippanel-routing"), (application, "trippanel")):
        image, _, digest = reference.partition("@")
        if image.rsplit("/", 1)[-1] != package or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError(f"Se necesita la referencia por digest de {package}.")
        verify_remote(reference, digest)
        tags = json.loads(subprocess.check_output(["skopeo", "list-tags", "docker://" + image]))["Tags"]
        target = f"{image}:{version}"
        if version in tags:
            verify_remote(target, digest)
        else:
            pending.append((reference, target, digest))

    # The CD timer watches the application tag. Make it visible last.
    for reference, target, digest in pending:
        subprocess.run(["skopeo", "copy", "--all", "--preserve-digests",
                        "docker://" + reference, "docker://" + target], check=True)
        verify_remote(target, digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--routing", required=True)
    parser.add_argument("--application", required=True)
    args = parser.parse_args()
    promote(args.tag, args.routing, args.application)
