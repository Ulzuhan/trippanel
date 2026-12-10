import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.promote_images import promote
from scripts.release_gate import last_published, release_version
from scripts.verify_oci import verify

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


class Release(unittest.TestCase):
    def test_kaicorp_manifest_disables_swap_without_cli_flags(self):
        with tempfile.TemporaryDirectory() as folder:
            infra = Path(folder)
            cd = infra / "deploy/cd"
            cd.mkdir(parents=True)
            (infra / "deploy/services").mkdir()
            # This test reads the generated CLI output. The private rehearsal runs the real validator.
            (cd / "ficha.py").write_text(
                'import json\ndef load_all(catalog):\n'
                '    return {"trippanel": json.loads((catalog / "trippanel.json").read_text())}\n'
            )
            command = [sys.executable, str(SCRIPTS / "kaicorp_service.py"), "--infra", str(infra),
                       "--tag", "v0.1.0", "--digest", "sha256:" + "1" * 64,
                       "--port", "13476", "--env-file", "/srv/kaicorp/ensayo/trippanel.env"]
            default = subprocess.check_output(command)
            self.assertEqual(subprocess.check_output([*command, "--no-swap"]), default)
            container = json.loads(default)["container"]
            self.assertEqual(container["memory"], "384m")
            self.assertIs(container["no_swap"], True)

    def test_baseline_skips_failed_publications_and_waits_for_unresolved_tags(self):
        commit = "a" * 40
        def run(tag, status, conclusion):
            return {"head_sha": commit, "path": ".github/workflows/docker.yml", "head_branch": tag,
                    "event": "push", "head_repository": {"full_name": "Ulzuhan/trippanel"},
                    "status": status, "conclusion": conclusion}

        tags = ["v0.1.2", "v0.1.3"]
        prior = run(tags[0], "completed", "success")
        failed = run(tags[1], "completed", "failure")
        def check(*rows):
            with patch("scripts.release_gate.subprocess.check_output",
                       return_value=json.dumps([{"workflow_runs": list(rows)}]).encode()):
                return last_published(tags, lambda *_: commit)

        self.assertEqual(check(prior, failed), (tags[0], commit))
        self.assertIsNone(check(failed, {**prior, "conclusion": "cancelled"}))
        for unresolved in ([], [{**failed, "status": "in_progress", "conclusion": None}],
                           [{**failed, "head_repository": {"full_name": "other/trippanel"}}]):
            with self.assertRaisesRegex(ValueError, "pendiente"):
                check(prior, *unresolved)
        self.assertEqual(check(prior, failed, run(tags[1], "completed", "success")), (tags[1], commit))

    def test_two_package_promotion_retries_and_preflights_a_conflicting_tag(self):
        def digest(raw):
            return "sha256:" + hashlib.sha256(raw).hexdigest()

        engine, app = "host/trippanel-routing", "host/trippanel"
        refs = [engine + "@" + digest(b"engine"), app + "@" + digest(b"app")]
        manifests = dict(zip(refs, (b"engine", b"app")))
        copied = []

        def read(cmd):
            ref = cmd[-1].removeprefix("docker://")
            if cmd[1] == "list-tags":
                return json.dumps({"Tags": [k[len(ref) + 1:] for k in manifests if k.startswith(ref + ":")]}).encode()
            self.assertEqual(cmd[:3], ["skopeo", "inspect", "--raw"])
            return manifests[ref]

        def copy(cmd, check):
            self.assertTrue(check)
            self.assertEqual(cmd[:4], ["skopeo", "copy", "--all", "--preserve-digests"])
            src, dst = [arg.removeprefix("docker://") for arg in cmd[-2:]]
            manifests[dst] = manifests[src]
            copied.append(dst)

        with patch("scripts.promote_images.subprocess.check_output", side_effect=read), \
             patch("scripts.promote_images.subprocess.run", side_effect=copy):
            manifests[app + ":1.0.0"] = b"different"
            with self.assertRaises(ValueError):
                promote("v1.0.0", *refs)
            self.assertEqual(copied, [])
            del manifests[app + ":1.0.0"]
            promote("v1.0.0", *refs)
            self.assertEqual(copied, [engine + ":1.0.0", app + ":1.0.0"])
            copied.clear()
            promote("v1.0.0", *refs)
            self.assertEqual(copied, [])
            del manifests[app + ":1.0.0"]
            promote("v1.0.0", *refs)
            self.assertEqual(copied, [app + ":1.0.0"])
        self.assertEqual(release_version("v9999.0.0"), (9999, 0, 0))
        with self.assertRaises(ValueError):
            release_version("v10000.0.0")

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
            declared = repo / "VERSION"
            declared.write_text("0.1.0\n")
            git("add", "release", "VERSION")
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
            for invalid in ({"deploy": "auto"}, {"deploy": "manual", "reason": 17},
                            {"deploy": "manual", "reason": "x" * 301},
                            {"deploy": "manual", "reason": "Alta", "mode": "otra"}):
                policy.write_text(json.dumps(invalid))
                self.assertNotEqual(subprocess.run(args, cwd=repo, capture_output=True).returncode, 0, invalid)
            policy.write_text('{"deploy":"manual","reason":"Primera instalación"}')
            subprocess.run(args, cwd=repo, check=True, capture_output=True)
            for stale in ("0.1.1\n", "0.1.0", "v0.1.0\n", "0.1.0\n0.1.1\n"):
                declared.write_text(stale)
                self.assertNotEqual(subprocess.run(args, cwd=repo, capture_output=True).returncode, 0, stale)
            declared.unlink()
            self.assertNotEqual(subprocess.run(args, cwd=repo, capture_output=True).returncode, 0)

    def test_version_and_changelog_name_the_same_release_outside_the_image(self):
        root = SCRIPTS.parent
        version = (root / "VERSION").read_text()
        self.assertRegex(version, r"\A(0|[1-9][0-9]{0,3})(\.(0|[1-9][0-9]{0,3})){2}\n\Z")
        changelog = (root / "CHANGELOG.md").read_text(encoding="utf-8")
        headings = re.findall(r"^## (.+)$", changelog, re.M)
        entries = [re.fullmatch(r"(\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}", heading) for heading in headings]
        self.assertTrue(entries and all(entries), headings)
        versions = [tuple(map(int, entry[1].split("."))) for entry in entries]
        self.assertEqual(version.strip(), entries[0][1])
        self.assertEqual(sorted(set(versions), reverse=True), versions)
        patterns = (root / ".dockerignore").read_text().split()
        self.assertEqual("**", patterns[0])
        for name in ("VERSION", "CHANGELOG.md"):
            self.assertFalse([p for p in patterns if p.startswith("!") and fnmatch.fnmatch(name, p[1:])], name)
