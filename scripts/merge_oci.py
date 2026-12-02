"""Une los manifiestos ya ensayados en cada arquitectura en un único índice OCI."""

import argparse
import hashlib
import json
import os
from pathlib import Path

from verify_oci import verify


def merge(inputs, output, revision, previous, component=None):
    merged = []
    out_blobs = output / "blobs" / "sha256"
    out_blobs.mkdir(parents=True, exist_ok=False)
    for arch, source in inputs:
        layout = source / "oci"
        digest = (source / "digest.txt").read_text().strip()
        verify(layout, digest, arch, revision, previous, component)
        outer = (layout / "index.json").read_bytes()
        root = json.loads(
            outer
            if hashlib.sha256(outer).hexdigest() == digest[7:]
            else (layout / "blobs" / "sha256" / digest[7:]).read_bytes()
        )
        merged.extend(root["manifests"])
        for f in (layout / "blobs" / "sha256").iterdir():
            dest = out_blobs / f.name
            if not dest.exists():
                os.link(f, dest)
    index = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": merged,
    }
    data = json.dumps(index, separators=(",", ":")).encode()
    sha = hashlib.sha256(data).hexdigest()
    (out_blobs / sha).write_bytes(data)
    ref = {
        "mediaType": index["mediaType"],
        "digest": "sha256:" + sha,
        "size": len(data),
        "annotations": {"org.opencontainers.image.ref.name": "verified"},
    }
    (output / "index.json").write_text(
        json.dumps({"schemaVersion": 2, "manifests": [ref]})
    )
    (output / "oci-layout").write_text('{"imageLayoutVersion":"1.0.0"}')
    return ref["digest"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--amd64", type=Path, required=True)
    parser.add_argument("--arm64", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--previous", default="")
    parser.add_argument("--component", choices=("trippanel", "trippanel-routing"))
    args = parser.parse_args()
    print(
        merge(
            [("amd64", args.amd64), ("arm64", args.arm64)],
            args.output,
            args.revision,
            args.previous,
            args.component,
        )
    )
