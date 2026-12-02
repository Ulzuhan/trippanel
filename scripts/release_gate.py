"""Comprueba el tag de publicación y la pareja declarada de actualización y retorno."""

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

VERSION = re.compile(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
IMAGE = "ghcr.io/ulzuhan/trippanel"


def release_version(tag):
    match = VERSION.fullmatch(tag)
    if not match:
        raise ValueError("Se requiere un tag estable vX.Y.Z.")
    return tuple(map(int, match.groups()))


def check(tag, sha):
    current = release_version(tag)

    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()

    if (
        not re.fullmatch(r"[a-f0-9]{40}", sha)
        or git("rev-parse", tag + "^{commit}") != sha
    ):
        raise ValueError("El tag no corresponde al commit de la ejecución.")
    git("merge-base", "--is-ancestor", sha, "origin/main")
    policy = json.loads(Path("release/deploy.json").read_text())
    if policy.get("deploy") not in ("manual", "auto") or (
        policy["deploy"] == "manual" and not policy.get("reason")
    ):
        raise ValueError("Política de promoción inválida.")
    earlier = sorted(
        (release_version(t), t)
        for t in git("tag", "--list", "v*").splitlines()
        if VERSION.fullmatch(t) and release_version(t) < current
    )
    baseline = Path("release/rollback-image")
    previous = baseline.read_text().strip() if baseline.is_file() else ""
    if not earlier:
        if previous or policy["deploy"] != "manual":
            raise ValueError(
                "La primera release requiere alta manual y carece de una imagen anterior."
            )
        return
    if not re.fullmatch(re.escape(IMAGE) + r"@sha256:[0-9a-f]{64}", previous):
        raise ValueError("Falta la release anterior por digest.")
    prior_tag = earlier[-1][1][1:]
    raw = subprocess.check_output(
        ["skopeo", "inspect", "--raw", "docker://" + IMAGE + ":" + prior_tag]
    )
    if previous != IMAGE + "@sha256:" + hashlib.sha256(raw).hexdigest():
        raise ValueError("La pareja de retorno no coincide con la release anterior.")
    prior_ref = earlier[-1][1]
    prior_commit = git("rev-parse", prior_ref + "^{commit}")
    repo = "Ulzuhan/trippanel"
    runs = json.loads(
        subprocess.check_output(
            [
                "gh",
                "run",
                "list",
                "--repo",
                repo,
                "--workflow",
                "docker.yml",
                "--event",
                "push",
                "--branch",
                prior_ref,
                "--status",
                "success",
                "--json",
                "headSha",
            ]
        )
    )
    if not any(run.get("headSha") == prior_commit for run in runs):
        raise ValueError(
            "La imagen anterior debe proceder de una publicación completada."
        )
    subprocess.run(
        [
            "gh",
            "attestation",
            "verify",
            "oci://" + previous,
            "--repo",
            repo,
            "--signer-workflow",
            repo + "/.github/workflows/docker.yml",
            "--source-digest",
            prior_commit,
            "--source-ref",
            "refs/tags/" + prior_ref,
            "--deny-self-hosted-runners",
        ],
        check=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    check(args.tag, args.commit)
