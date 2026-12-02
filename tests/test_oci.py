import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from scripts.verify_oci import verify


class OCIArtifact(unittest.TestCase):
    def test_native_image_matches_its_layers_revision_and_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = Path(tmp)
            blobs = layout / "blobs" / "sha256"
            blobs.mkdir(parents=True)

            def write(value):
                data = json.dumps(value).encode()
                sha = hashlib.sha256(data).hexdigest()
                (blobs / sha).write_bytes(data)
                return {"digest": "sha256:" + sha, "size": len(data)}

            config = write(
                {
                    "os": "linux",
                    "architecture": "arm64",
                    "config": {
                        "Labels": {"org.opencontainers.image.revision": "a" * 40,
                                   "io.kaicorp.trippanel.component": "trippanel-routing"}
                    },
                }
            )
            layer = write("synthetic test layer")
            runtime = write({"config": config, "layers": [layer]})
            runtime["platform"] = {"os": "linux", "architecture": "arm64"}
            payloads = [
                write(
                    {
                        "subject": [{"digest": {"sha256": runtime["digest"][7:]}}],
                        "predicateType": predicate,
                    }
                )
                for predicate in (
                    "https://slsa.dev/provenance/v1",
                    "https://spdx.dev/Document",
                )
            ]
            attest = write({"config": write({}), "layers": payloads})
            attest["annotations"] = {
                "vnd.docker.reference.type": "attestation-manifest",
                "vnd.docker.reference.digest": runtime["digest"],
            }
            root = {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "manifests": [runtime, attest],
            }

            def index(data):
                desc = write(data)
                (layout / "index.json").write_text(json.dumps({"manifests": [desc]}))
                return desc["digest"]

            digest = index(root)

            def check(arch="arm64", revision="a" * 40, previous=""):
                return verify(layout, digest, arch, revision, previous)

            self.assertEqual(check(), config["digest"])
            self.assertEqual(verify(layout, digest, "arm64", "a" * 40, "", "trippanel-routing"), config["digest"])
            with self.assertRaisesRegex(ValueError, "otro componente"):
                verify(layout, digest, "arm64", "a" * 40, "", "trippanel")
            for args in (
                ("amd64",),
                ("arm64", "b" * 40),
                ("arm64", "a" * 40, "missing"),
            ):
                with self.assertRaises(ValueError):
                    check(*args)
            digest = index({**root, "manifests": [runtime]})
            with self.assertRaises(ValueError):
                check()
            digest = index(root)
            (blobs / layer["digest"][7:]).write_bytes(b"edited")
            with self.assertRaises(ValueError):
                check()
