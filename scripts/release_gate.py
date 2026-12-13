"""Comprueba el tag de publicación, la versión declarada y la pareja de actualización y retorno."""

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

if __package__:
    from .release_sources import publication_commit
else:
    from release_sources import publication_commit

VERSION = re.compile(r"v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})")
IMAGE = "ghcr.io/ulzuhan/trippanel"
REPOSITORY = "Ulzuhan/trippanel"
WORKFLOW = ".github/workflows/docker.yml"


def release_version(tag):
    match = VERSION.fullmatch(tag)
    if not match:
        raise ValueError("Se requiere un tag estable vX.Y.Z.")
    return tuple(map(int, match.groups()))


def last_published(earlier, git):
    for tag in sorted(earlier, key=release_version, reverse=True):
        commit = publication_commit(tag, git("rev-parse", tag + "^{commit}"))
        endpoint = f"repos/{REPOSITORY}/actions/workflows/docker.yml/runs?head_sha={commit}&event=push&per_page=100"
        pages = json.loads(subprocess.check_output(["gh", "api", "--paginate", "--slurp", endpoint]))
        runs = [run for page in pages for run in page["workflow_runs"]
                if run["head_sha"] == commit and run["path"] == WORKFLOW and run["head_branch"] == tag
                and run["event"] == "push" and (run["head_repository"] or {}).get("full_name") == REPOSITORY]
        if any(run["conclusion"] == "success" for run in runs):
            return tag, commit
        if not runs or any(run["status"] != "completed" for run in runs):
            raise ValueError(f"La publicación de {tag} está pendiente. Reintenta cuando termine.")
    return None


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
    declared = Path("VERSION")
    if not declared.is_file() or declared.read_text() != tag[1:] + "\n":
        raise ValueError("VERSION no nombra la versión del tag.")
    policy = json.loads(Path("release/deploy.json").read_text())
    if (not isinstance(policy, dict) or set(policy) - {"deploy", "reason"}
            or policy.get("deploy") not in ("manual", "auto")):
        raise ValueError("Política de promoción inválida.")
    if policy["deploy"] == "manual" and not (
        isinstance(policy.get("reason"), str) and 0 < len(policy["reason"]) <= 300
    ):
        raise ValueError("La promoción manual necesita un motivo de hasta 300 caracteres.")
    earlier = [t for t in git("tag", "--list", "v*").splitlines()
               if VERSION.fullmatch(t) and release_version(t) < current]
    prior = last_published(earlier, git)
    baseline = Path("release/rollback-image")
    previous = baseline.read_text().strip() if baseline.is_file() else ""
    if prior is None:
        if previous or policy["deploy"] != "manual":
            raise ValueError(
                "La primera release requiere alta manual y carece de una imagen anterior."
            )
        return
    if not re.fullmatch(re.escape(IMAGE) + r"@sha256:[0-9a-f]{64}", previous):
        raise ValueError("Falta la release anterior por digest.")
    prior_ref, prior_commit = prior
    raw = subprocess.check_output(
        ["skopeo", "inspect", "--raw", "docker://" + IMAGE + ":" + prior_ref[1:]]
    )
    if previous != IMAGE + "@sha256:" + hashlib.sha256(raw).hexdigest():
        raise ValueError("La pareja de retorno no coincide con la release anterior.")
    subprocess.run(
        [
            "gh",
            "attestation",
            "verify",
            "oci://" + previous,
            "--repo",
            REPOSITORY,
            "--signer-workflow",
            REPOSITORY + "/" + WORKFLOW,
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
