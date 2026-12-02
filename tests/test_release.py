import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from scripts.verify_oci import verify

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


class Release(unittest.TestCase):
    def test_merge_preserves_both_native_layers_and_subjects(self):
        with tempfile.TemporaryDirectory() as td:
            temp = Path(td)

            def native(arch):
                source = temp / arch
                layout = source / "oci"
                blobs = layout / "blobs" / "sha256"
                blobs.mkdir(parents=True)

                def put(raw):
                    data = json.dumps(raw).encode()
                    sha = hashlib.sha256(data).hexdigest()
                    (blobs / sha).write_bytes(data)
                    return {"digest": "sha256:" + sha, "size": len(data)}

                config = put(
                    {
                        "os": "linux",
                        "architecture": arch,
                        "config": {
                            "Labels": {"org.opencontainers.image.revision": "c" * 40}
                        },
                    }
                )
                manifest = put({"config": config, "layers": [put(arch)]})
                manifest["platform"] = {"os": "linux", "architecture": arch}
                attest = put(
                    {
                        "config": put({}),
                        "layers": [
                            put(
                                {
                                    "subject": [
                                        {"digest": {"sha256": manifest["digest"][7:]}}
                                    ],
                                    "predicateType": p,
                                }
                            )
                            for p in (
                                "https://slsa.dev/provenance/v1",
                                "https://spdx.dev/Document",
                            )
                        ],
                    }
                )
                attest["annotations"] = {
                    "vnd.docker.reference.type": "attestation-manifest",
                    "vnd.docker.reference.digest": manifest["digest"],
                }
                root = put(
                    {
                        "mediaType": "application/vnd.oci.image.index.v1+json",
                        "manifests": [manifest, attest],
                    }
                )
                (layout / "index.json").write_text(json.dumps({"manifests": [root]}))
                (source / "digest.txt").write_text(root["digest"])
                self.assertEqual(
                    verify(layout, root["digest"], arch, "c" * 40, ""), config["digest"]
                )
                return manifest, attest

            expected = [*native("amd64"), *native("arm64")]
            out = temp / "multi"
            digest = subprocess.check_output(
                [
                    sys.executable,
                    str(SCRIPTS / "merge_oci.py"),
                    "--amd64",
                    str(temp / "amd64"),
                    "--arm64",
                    str(temp / "arm64"),
                    "--output",
                    str(out),
                    "--revision",
                    "c" * 40,
                ],
                text=True,
            ).strip()
            data = (out / "blobs" / "sha256" / digest[7:]).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), digest[7:])
            self.assertEqual(json.loads(data)["manifests"], expected)
            for item in expected:
                blob = (out / "blobs" / "sha256" / item["digest"][7:]).read_bytes()
                self.assertEqual(len(blob), item["size"])
                self.assertEqual(hashlib.sha256(blob).hexdigest(), item["digest"][7:])

    def test_initial_release_requires_tag_on_main_and_manual_policy(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)

            def git(*args):
                return subprocess.check_output(
                    ["git", *args],
                    cwd=repo,
                    text=True,
                    env={
                        **os.environ,
                        "GIT_CONFIG_NOSYSTEM": "1",
                        "GIT_CONFIG_GLOBAL": os.devnull,
                    },
                ).strip()

            git("init", "--quiet", "-b", "main")
            (repo / "release").mkdir()
            policy = repo / "release" / "deploy.json"
            policy.write_text('{"deploy":"manual","reason":"Primera instalación"}')
            git("add", "release")
            git(
                "-c",
                "user.name=TripPanel QA",
                "-c",
                "user.email=qa@trippanel.example",
                "commit",
                "--quiet",
                "-m",
                "Base",
            )
            sha = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", sha)
            git("tag", "v0.1.0")
            args = [
                sys.executable,
                str(SCRIPTS / "release_gate.py"),
                "--tag",
                "v0.1.0",
                "--commit",
                sha,
            ]
            subprocess.run(args, cwd=repo, check=True, capture_output=True)
            policy.write_text('{"deploy":"auto"}')
            self.assertNotEqual(
                subprocess.run(
                    args, cwd=repo, check=False, capture_output=True
                ).returncode,
                0,
            )
