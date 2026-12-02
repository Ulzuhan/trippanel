"""Verifica el contenido OCI y devuelve el ID de la imagen nativa que se debe ensayar."""

import argparse
import hashlib
import json
import re
from pathlib import Path


def verify(layout, digest, arch, revision, previous, component=None):
    def blob(descriptor):
        key = descriptor["digest"]
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", key):
            raise ValueError("Digest OCI no válido")
        file = layout / "blobs" / "sha256" / key[7:]
        with file.open("rb") as stream:
            checksum = hashlib.file_digest(stream, "sha256").hexdigest()
        if checksum != key[7:] or file.stat().st_size != descriptor["size"]:
            raise ValueError("Tamaño o digest incorrecto: " + key)
        return file

    raw = (layout / "index.json").read_bytes()
    root = json.loads(raw)
    if "sha256:" + hashlib.sha256(raw).hexdigest() != digest:
        references = root["manifests"]
        if len(references) != 1 or references[0]["digest"] != digest:
            raise ValueError("El índice local no coincide con el resultado del build.")
        root = json.loads(blob(references[0]).read_bytes())
    if root.get("mediaType") != "application/vnd.oci.image.index.v1+json":
        raise ValueError("Se requiere un índice OCI con procedencia y SBOM.")
    runtime = None
    predicates = {}
    for item in root["manifests"]:
        manifest = json.loads(blob(item).read_bytes())
        config = json.loads(blob(manifest["config"]).read_bytes())
        layers = [blob(layer) for layer in manifest["layers"]]
        annotations = item.get("annotations", {})
        if annotations.get("vnd.docker.reference.type") == "attestation-manifest":
            ref = annotations.get("vnd.docker.reference.digest")
            for layer in layers:
                statement = json.loads(layer.read_bytes())
                subjects = {
                    s.get("digest", {}).get("sha256")
                    for s in statement.get("subject", [])
                }
                if not ref or ref[7:] not in subjects:
                    raise ValueError("La atestación corresponde a otra imagen.")
                predicates.setdefault(ref, set()).add(
                    statement.get("predicateType", "")
                )
            continue
        platform = item.get("platform", {})
        if (
            runtime
            or (platform.get("os"), platform.get("architecture")) != ("linux", arch)
            or (config.get("os"), config.get("architecture")) != ("linux", arch)
        ):
            raise ValueError("Plataforma incorrecta o duplicada.")
        labels = config.get("config", {}).get("Labels", {})
        if component is not None and labels.get("io.kaicorp.trippanel.component") != component:
            raise ValueError("La imagen OCI pertenece a otro componente.")
        if (
            labels.get("org.opencontainers.image.revision") != revision
            or labels.get("io.kaicorp.trippanel.rollback-image", "") != previous
        ):
            raise ValueError(
                "Las etiquetas OCI no corresponden al commit o a la imagen de retorno."
            )
        runtime = (item["digest"], manifest["config"]["digest"])
    if not runtime or set(predicates) != {runtime[0]}:
        raise ValueError("Se requiere una imagen de ejecución con sus atestaciones.")
    types = predicates[runtime[0]]
    if "https://spdx.dev/Document" not in types or not any(
        t.startswith("https://slsa.dev/provenance/") for t in types
    ):
        raise ValueError("Falta la procedencia o el inventario de software.")
    return runtime[1]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--layout", type=Path, required=True)
    parser.add_argument("--digest", required=True)
    parser.add_argument("--arch", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--previous", default="")
    parser.add_argument("--component", choices=("trippanel", "trippanel-routing"))
    args = parser.parse_args()
    print(verify(args.layout, args.digest, args.arch, args.revision, args.previous, args.component))
