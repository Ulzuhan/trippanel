#!/usr/bin/env python3
"""Release semanal de parche con lo que Renovate mezcló solo.

`decide` dice si hay release. La hay solo si se cumple todo esto:

- cada commit de `main` desde el último tag viene de un PR que `renovate[bot]` abrió y mezcló
  él mismo (auto-merge tras la CI obligatoria), o de un PR que solo toca OUTSIDE_IMAGE
  (ficheros que no pueden cambiar la imagen: documentación y la propia release automática);
- alguno toca algo fuera de `.github/` y de OUTSIDE_IMAGE, porque si no la imagen sería la
  misma;
- ninguno de esos toca `release/` ni los ficheros de persistencia (PERSISTENCE);
- `release/deploy.json` dice `auto`, la CI de `main` está en verde y el último tag se publicó;
- no hay otro PR de release abierto.

Cualquier otro PR cuenta como humano, también uno de Renovate mezclado a mano: quien lo mezcló
decide la release. La versión es siempre el parche siguiente.

Tres resultados: «release»; «skip», que es lo normal (el trabajo queda en verde y dice por
qué); y «red», que pide a una persona (el trabajo falla y GitHub avisa).

`prepare` escribe en el árbol de trabajo la versión (VERSION), la entrada del CHANGELOG y la
imagen de retorno (`release/rollback-image`): el digest de la release que se deja atrás, como
lo comprobará el control del tag. `open-pr` usa el token de la App kaicorp-release: rama
`release/vX.Y.Z` desde la cabeza decidida, un commit con createCommitOnBranch (GitHub lo firma
y lo atribuye a la App), el PR con la etiqueta `release-automatica` y auto-merge. `check-tag`
corre cuando la CI de `main` pasa sobre un commit: admite el tag solo para ese PR de release
ya mezclado, con las mismas reglas sobre todo lo que entró desde el último tag.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

if __package__:
    from .release_sources import publication_commit
else:
    from release_sources import publication_commit

ROOT = Path(__file__).resolve().parents[1]
REPO = "Ulzuhan/trippanel"
IMAGE = "ghcr.io/ulzuhan/trippanel"
# Todo el esquema y su migración viven aquí. Un cambio en ellos nunca sale en una release
# automática. Una entrada acabada en / sería un directorio entero.
PERSISTENCE = ("store.py", "migration.py", "recovery.py")

RENOVATE = "renovate[bot]"
APP = "kaicorp-release[bot]"
LABEL = "release-automatica"
CI_WORKFLOW = ".github/workflows/ci.yml"
PUBLISHER = ".github/workflows/docker.yml"
BRANCH = "main"
NAME = "TripPanel"
VERSION_FILE = "VERSION"
BASELINE_FILE = "release/rollback-image"
RELEASE_FILES = (VERSION_FILE, "CHANGELOG.md", BASELINE_FILE)
HEADING = "## {version} — {day}"
# Ficheros que no pueden cambiar los bytes ni las etiquetas de la imagen publicada. Un PR humano
# que solo toca estos no frena la release automática, porque no cambia lo que se despliega. Dos
# pruebas lo sostienen: ninguno entra en un contexto de construcción (`.dockerignore` es una
# lista cerrada y el motor de rutas se construye desde `deploy/osrm`), y nada de lo que nombran
# la CI y la publicación está en esta lista. Patrones: `*` no sale de un directorio y `**/` es
# cualquier número de ellos.
OUTSIDE_IMAGE = (
    # La configuración de Renovate y la propia release automática.
    "renovate.json", ".github/workflows/release-auto.yml",
    "scripts/release_auto.py", "tests/test_release_auto.py",
    # Documentación.
    "README.md", "docs/**",
)
TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
HEADLINE = re.compile(r"Preparar v(\d+\.\d+\.\d+)(?: \(#\d+\))?")
SHA = re.compile(r"[0-9a-f]{40}")
BASELINE = re.compile(re.escape(IMAGE) + r"@sha256:[0-9a-f]{64}")
CI_WAIT_S = 30 * 60
CI_POLL_S = 30


class Refused(RuntimeError):
    pass


# ------------------------------------------------------------------ git, GitHub y el registro

class Git:
    def __init__(self, root=ROOT):
        self.root = root

    def run(self, *args):
        result = subprocess.run(["git", "-C", str(self.root), *args], capture_output=True, text=True, timeout=120)
        if result.returncode:
            raise Refused("git " + args[0] + " falló")
        return result.stdout

    def head(self):
        return self.run("rev-parse", "HEAD").strip()

    def tags(self):
        """{tag: commit} de los tags vX.Y.Z; los anotados, resueltos a su commit."""
        out = self.run("for-each-ref", "refs/tags/v*", "--format=%(refname:short) %(objectname) %(*objectname)")
        tags = {}
        for line in out.splitlines():
            name, obj, peeled = (line.split(" ") + [""])[:3]
            if TAG.fullmatch(name):
                tags[name] = peeled or obj
        return tags

    def is_ancestor(self, ancestor, commit):
        result = subprocess.run(["git", "-C", str(self.root), "merge-base", "--is-ancestor", ancestor, commit],
                                capture_output=True, timeout=60)
        if result.returncode not in (0, 1):
            raise Refused("git merge-base falló")
        return result.returncode == 0

    def commits(self, base, head):
        """Los commits de `main` entre los dos, uno por PR: un squash o el commit de mezcla."""
        return self.run("rev-list", "--first-parent", "--reverse", f"{base}..{head}").split()

    def changed(self, base, head):
        return self.run("diff", "--name-only", base, head).splitlines()

    def show(self, commit, path):
        return self.run("show", f"{commit}:{path}")

    def subject(self, commit):
        return self.run("log", "-1", "--format=%s", commit).strip()


def gh_api(path, method="GET", body=None):
    """La API de GitHub con gh y el token de GH_TOKEN. Los cuerpos van por stdin, nunca en la orden."""
    args = ["gh", "api", "-X", method, path]
    if body is not None:
        args += ["--input", "-"]
    result = subprocess.run(args, input=None if body is None else json.dumps(body), capture_output=True,
                            text=True, timeout=120)
    if result.returncode:
        raise Refused(f"gh api {method} {path.split('?')[0]} falló: {result.stderr.strip()[:300]}")
    return json.loads(result.stdout) if result.stdout.strip() else None


def published_digest(tag):
    """El índice publicado con este tag, por digest, igual que lo calcula scripts/release_gate.py."""
    try:
        result = subprocess.run(["skopeo", "inspect", "--raw", f"docker://{IMAGE}:{tag[1:]}"],
                                capture_output=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        raise Refused(f"no se pudo leer del registro la imagen de {tag}") from None
    if result.returncode or not result.stdout:
        raise Refused(f"no se pudo leer del registro la imagen de {tag}")
    return IMAGE + "@sha256:" + hashlib.sha256(result.stdout).hexdigest()


# ------------------------------------------------------------------ reglas

def version(tag):
    match = TAG.fullmatch(tag)
    if not match:
        raise Refused("no es un tag de release: " + tag)
    return tuple(int(part) for part in match.groups())


def next_patch(tag):
    major, minor, patch = version(tag)
    return f"{major}.{minor}.{patch + 1}"


def last_tag(git, head):
    """El tag vX.Y.Z más alto que es ancestro de head, y su commit."""
    for name, commit in sorted(git.tags().items(), key=lambda item: version(item[0]), reverse=True):
        if git.is_ancestor(commit, head):
            return name, commit
    return None, None


def merged_pull(api, commit):
    """El PR cuya mezcla produjo este commit en main, con merged_by, o None."""
    pulls = [p for p in api(f"repos/{REPO}/commits/{commit}/pulls") or []
             if p.get("merge_commit_sha") == commit and p.get("merged_at") and p.get("base", {}).get("ref") == BRANCH]
    if len(pulls) != 1:
        return None
    return api(f"repos/{REPO}/pulls/{pulls[0]['number']}")


def login(user):
    return (user or {}).get("login")


def title(pull):
    return " ".join(str(pull.get("title", "")).split())[:200]


def _pattern(glob):
    """Un glob como expresión anclada: `**/` son cero o más directorios, `**` cualquier cosa, `*`
    cualquier cosa menos `/` y `?` un carácter menos `/`. A diferencia de fnmatch, `*` nunca
    cruza un directorio."""
    out, i = [], 0
    while i < len(glob):
        if glob.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif glob.startswith("**", i):
            out.append(".*")
            i += 2
        elif glob[i] == "*":
            out.append("[^/]*")
            i += 1
        elif glob[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(glob[i]))
            i += 1
    return re.compile("".join(out) + r"\Z")


_OUTSIDE = tuple(_pattern(g) for g in OUTSIDE_IMAGE)


def outside_image(path):
    """Si esta ruta está en OUTSIDE_IMAGE."""
    return any(r.match(path) for r in _OUTSIDE)


def classify(git, api, commits):
    """Reparte los commits en automerges de Renovate (sus PR), otros PR que solo tocan
    OUTSIDE_IMAGE y todo lo demás (los dos últimos, descritos). Un commit sin PR cae siempre en
    el último grupo, toque lo que toque. Devuelve además los ficheros que tocan los dos primeros
    grupos: lo que saldría en la release sin que nadie lo haya mirado."""
    renovate, outside, others, files = [], [], [], []
    for commit in commits:
        pull = merged_pull(api, commit)
        if pull is None:
            others.append(commit[:7] + " (sin PR)")
            continue
        touched = git.changed(commit + "^", commit)
        if login(pull.get("user")) == RENOVATE and login(pull.get("merged_by")) == RENOVATE:
            renovate.append({"number": pull["number"], "title": title(pull)})
            files += [f for f in touched if f not in files]
            continue
        who = f"(de {login(pull.get('user'))}, mezclado por {login(pull.get('merged_by'))})"
        if touched and all(outside_image(f) for f in touched):
            outside.append(f"#{pull['number']} {title(pull)} {who}")
            files += [f for f in touched if f not in files]
        else:
            others.append(f"#{pull['number']} {who}")
    return renovate, outside, others, files


def guarded(files):
    def persistent(path):
        return any(path == p or (p.endswith("/") and path.startswith(p)) for p in PERSISTENCE)
    return [f for f in files if persistent(f) or f.startswith("release/")]


def read_version(git, commit):
    return git.show(commit, VERSION_FILE).strip()


def same_image(path):
    return path.startswith(".github/") or outside_image(path)


def _runs(api, workflow, commit):
    data = api(f"repos/{REPO}/actions/workflows/{workflow.rsplit('/', 1)[1]}/runs"
               f"?head_sha={commit}&event=push&per_page=100") or {}
    return [r for r in data.get("workflow_runs", []) if r.get("head_sha") == commit and r.get("path") == workflow]


def ci_state(api, commit):
    """success, failure o pending: la ejecución por push de ci.yml sobre este commit (el último intento)."""
    runs = _runs(api, CI_WORKFLOW, commit)
    if not runs:
        return "pending"
    run = max(runs, key=lambda r: r.get("id", 0))
    if run.get("status") != "completed":
        return "pending"
    return "success" if run.get("conclusion") == "success" else "failure"


def publication_state(api, tag, commit):
    """success, failure o pending: si docker.yml publicó este tag. El control del tag toma como
    vuelta atrás la última release publicada, así que un tag sin publicar no sirve de base."""
    commit = publication_commit(tag, commit)
    runs = [r for r in _runs(api, PUBLISHER, commit) if r.get("head_branch") == tag]
    if any(r.get("conclusion") == "success" for r in runs):
        return "success"
    if not runs or any(r.get("status") != "completed" for r in runs):
        return "pending"
    return "failure"


def decide(git, api, *, wait_s=CI_WAIT_S, poll_s=CI_POLL_S, sleep=time.sleep, clock=time.monotonic):
    head = git.head()
    red, skip = [], []
    decision = {"head": head, "red": red, "skip": skip, "pulls": [], "outside": []}

    tag, tag_commit = last_tag(git, head)
    if tag is None:
        red.append("no hay ningún tag vX.Y.Z en main")
        return finish(decision)
    decision.update(last_tag=tag, last_commit=tag_commit)

    prepared = read_version(git, head)
    if prepared != tag[1:]:
        red.append(f"{VERSION_FILE} dice {prepared} y el último tag es {tag}: hay una versión preparada sin tag")

    commits = git.commits(tag_commit, head)
    if not commits:
        skip.append(f"no ha entrado nada desde {tag}")
        return finish(decision)
    renovate, outside, others, unattended = classify(git, api, commits)
    decision["pulls"], decision["outside"] = renovate, outside
    if others:
        skip.append(f"desde {tag} hay commits que no son automerges de Renovate: " + ", ".join(others))

    if all(same_image(f) for f in git.changed(tag_commit, head)):
        skip.append("solo cambian .github/ o ficheros que no llegan a la imagen (documentación,"
                    " renovate.json, la release automática): la imagen sería la misma")
    touched = guarded(unattended)
    if touched:
        red.append("un automerge toca ficheros que exigen una release a mano: " + ", ".join(touched))
    if json.loads(git.show(head, "release/deploy.json")).get("deploy") != "auto":
        red.append("release/deploy.json no dice auto")
    published = publication_state(api, tag, tag_commit)
    if published != "success":
        red.append(f"la publicación de {tag} no ha terminado bien ({published}): su imagen no puede ser la vuelta atrás")

    stuck = [p for p in api(f"repos/{REPO}/pulls?state=open&base={BRANCH}&per_page=100") or []
             if LABEL in [label.get("name") for label in p.get("labels", [])]]
    if stuck:
        red.append("sigue abierto el PR de release " + ", ".join(f"#{p['number']}" for p in stuck))

    state = ci_state(api, head)
    if state == "pending" and not red and not skip:
        deadline = clock() + wait_s
        while state == "pending" and clock() < deadline:
            sleep(poll_s)
            state = ci_state(api, head)
        if state == "pending":
            red.append(f"la CI de main no terminó en {wait_s // 60} minutos en {head[:7]}")
    if state == "failure":
        red.append(f"la CI de main está en rojo en {head[:7]}")
    decision["ci"] = state

    if not red and not skip:
        decision["version"] = next_patch(tag)
    return finish(decision)


def finish(decision):
    decision["result"] = "red" if decision["red"] else "skip" if decision["skip"] else "release"
    return decision


def check_tag(git, api, commit, digest=published_digest):
    """Lo que debe cumplirse antes de que la App etiquete un commit. Devuelve la versión."""
    if not SHA.fullmatch(commit or ""):
        raise Refused("hace falta el commit exacto")
    match = HEADLINE.fullmatch(git.subject(commit))
    if not match:
        raise Refused("no es un commit de release")
    wanted = match.group(1)
    if not git.is_ancestor(commit, git.head()):
        raise Refused("el commit de release no está en main")
    pull = merged_pull(api, commit)
    if (pull is None or login(pull.get("user")) != APP or login(pull.get("merged_by")) != APP
            or LABEL not in [label.get("name") for label in pull.get("labels", [])]
            or title(pull) != "Preparar v" + wanted):
        raise Refused("el commit no viene de un PR de release que la App abrió y mezcló")
    if read_version(git, commit) != wanted:
        raise Refused(VERSION_FILE + " no dice " + wanted)
    if "v" + wanted in git.tags():
        raise Refused(f"v{wanted} ya existe")
    tag, tag_commit = last_tag(git, commit)
    if tag is None or next_patch(tag) != wanted:
        raise Refused(f"v{wanted} no es el parche siguiente al último tag ({tag})")
    if [f for f in git.changed(commit + "^", commit) if f not in RELEASE_FILES]:
        raise Refused("el commit de release cambia algo más que la versión, el CHANGELOG y la imagen de retorno")
    _, _, others, unattended = classify(git, api, git.commits(tag_commit, commit + "^"))
    if others:
        raise Refused(f"desde {tag} hay commits que no son automerges de Renovate: " + ", ".join(others))
    touched = guarded(unattended)
    if touched:
        raise Refused("cambian ficheros que exigen una release a mano: " + ", ".join(touched))
    if git.show(commit, BASELINE_FILE) != digest(tag) + "\n":
        raise Refused(f"{BASELINE_FILE} no nombra la imagen publicada de {tag}")
    return wanted


# ------------------------------------------------------------------ los ficheros de la release

def changelog_entry(wanted, day, pulls, previous):
    lines = [HEADING.format(version=wanted, day=day), "",
             "Actualizaciones de dependencias que Renovate mezcló tras pasar la CI. No cambia",
             f"el código de {NAME}, su esquema de datos, su API ni su configuración. La vuelta",
             f"atrás declarada es la {previous}, y `release/deploy.json` dice `auto`.", ""]
    lines += [f"- {p['title']} (#{p['number']})" for p in pulls]
    return "\n".join(lines) + "\n\n"


def add_changelog(path, entry):
    """La entrada va encima de la release más reciente."""
    text = path.read_text(encoding="utf-8")
    at = text.find("\n## ")
    text = text.rstrip("\n") + "\n\n" + entry if at < 0 else text[:at + 1] + entry + text[at + 1:]
    path.write_text(text.rstrip("\n") + "\n", encoding="utf-8")


def prepare(root, decision, day, digest=published_digest):
    if decision.get("result") != "release":
        raise Refused("la decisión no es una release")
    wanted, previous = decision["version"], decision["last_tag"]
    path = root / VERSION_FILE
    if path.read_text(encoding="utf-8") != previous[1:] + "\n":
        raise Refused(f"{VERSION_FILE} no es la línea {previous[1:]}; no se reescribe")
    baseline = digest(previous)
    if not BASELINE.fullmatch(baseline):
        raise Refused("el registro no dio un digest de " + IMAGE)
    path.write_text(wanted + "\n", encoding="utf-8")
    add_changelog(root / "CHANGELOG.md", changelog_entry(wanted, day, decision["pulls"], previous))
    (root / BASELINE_FILE).write_text(baseline + "\n", encoding="utf-8")


def pull_list(decision):
    return "\n".join(f"- #{p['number']} {p['title']}" for p in decision["pulls"])


def outside_note(decision):
    outside = decision.get("outside") or []
    if not outside:
        return ""
    return ("\nTambién han entrado PR que solo tocan ficheros que no llegan a la imagen (documentación,"
            " `renovate.json` o la propia release automática), así que no cambian lo que se"
            " despliega:\n\n"
            + "\n".join("- " + d for d in outside) + "\n")


def commit_body(decision):
    return f"Actualizaciones que Renovate mezcló solo desde {decision['last_tag']}:\n\n" + pull_list(decision)


def pr_body(decision):
    wanted, tag = decision["version"], decision["last_tag"]
    return f"""Release automática semanal.

Desde {tag} han entrado estas actualizaciones que Renovate mezcló solo, tras la CI obligatoria:

{pull_list(decision)}
{outside_note(decision)}
Comprobado al abrirlo, sobre `{decision['head'][:7]}`:

- cada commit desde {tag} viene de un PR de `renovate[bot]` mezclado por `renovate[bot]`, o de
  un PR que solo toca documentación, `renovate.json` o la propia release automática;
- ninguno toca `release/` ni los ficheros de persistencia;
- `release/deploy.json` dice `auto`;
- la CI de `main` está en verde y {tag} se publicó.

Este PR solo cambia `VERSION`, `CHANGELOG.md` y `release/rollback-image`, que pasa a nombrar la
imagen publicada de {tag}: la CI de este PR ensaya la vuelta atrás contra ella.
Se mezcla solo cuando pasa la CI obligatoria. Cuando la CI de `main` termine en verde sobre
ese commit, la App crea el tag v{wanted} y `docker.yml` lo publica como cualquier release.

Para parar esta release, cierra el PR.
"""


def open_pr(root, decision, api=gh_api):
    wanted, head = decision["version"], decision["head"]
    branch = f"release/v{wanted}"
    api(f"repos/{REPO}/git/refs", "POST", {"ref": "refs/heads/" + branch, "sha": head})
    additions = [{"path": name, "contents": base64.b64encode((root / name).read_bytes()).decode()}
                 for name in RELEASE_FILES]
    created = api("graphql", "POST", {
        "query": "mutation($input: CreateCommitOnBranchInput!) {"
                 " createCommitOnBranch(input: $input) { commit { oid } } }",
        "variables": {"input": {
            "branch": {"repositoryNameWithOwner": REPO, "branchName": branch},
            "message": {"headline": f"Preparar v{wanted}", "body": commit_body(decision)},
            "expectedHeadOid": head,
            "fileChanges": {"additions": additions}}}})
    errors = created.get("errors")
    if errors:
        raise Refused("createCommitOnBranch: " + "; ".join(e.get("message", "?") for e in errors)[:300])
    oid = created["data"]["createCommitOnBranch"]["commit"]["oid"]
    pull = api(f"repos/{REPO}/pulls", "POST", {"title": f"Preparar v{wanted}", "head": branch, "base": BRANCH,
                                               "body": pr_body(decision)})
    api(f"repos/{REPO}/issues/{pull['number']}/labels", "POST", {"labels": [LABEL]})
    enabled = api("graphql", "POST", {
        "query": "mutation($input: EnablePullRequestAutoMergeInput!) {"
                 " enablePullRequestAutoMerge(input: $input) { clientMutationId } }",
        "variables": {"input": {"pullRequestId": pull["node_id"], "mergeMethod": "SQUASH", "expectedHeadOid": oid,
                                "commitHeadline": f"Preparar v{wanted} (#{pull['number']})",
                                "commitBody": commit_body(decision)}}})
    errors = enabled.get("errors")
    if errors:
        raise Refused("enablePullRequestAutoMerge: " + "; ".join(e.get("message", "?") for e in errors)[:300])
    return pull["number"], pull["html_url"]


# ------------------------------------------------------------------ informe

def summary(decision, dry_run):
    names = {"release": "release", "skip": "sin release", "red": "rojo: hay que mirarlo"}
    lines = ["## Release automática" + (" (ensayo)" if dry_run else ""), "",
             f"**Resultado:** {names[decision['result']]}", ""]
    if decision.get("last_tag"):
        lines.append(f"- Último tag: {decision['last_tag']} (`{decision['last_commit'][:7]}`)")
    lines.append(f"- Cabeza de main: `{decision['head'][:7]}`, CI: {decision.get('ci', 'sin mirar')}")
    if decision.get("version"):
        lines.append(f"- Versión siguiente: {decision['version']}")
    for reason in decision["red"]:
        lines.append("- Rojo: " + reason)
    for reason in decision["skip"]:
        lines.append("- Sin release: " + reason)
    if decision["pulls"]:
        lines += ["", "Automerges de Renovate desde el último tag:", "", pull_list(decision)]
    if decision.get("outside"):
        lines += ["", "PR que solo tocan ficheros que no llegan a la imagen (no frenan la release):", "",
                  "\n".join("- " + d for d in decision["outside"])]
    return "\n".join(lines) + "\n"


def output(**values):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as handle:
            for key, value in values.items():
                handle.write(f"{key}={value}\n")


def step_summary(text):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(text)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="action", required=True)
    p = sub.add_parser("decide")
    p.add_argument("--out", type=Path)
    p.add_argument("--dry-run", action="store_true", help="solo informa: un resultado en rojo no falla")
    p = sub.add_parser("prepare")
    p.add_argument("--decision", type=Path, required=True)
    p = sub.add_parser("open-pr")
    p.add_argument("--decision", type=Path, required=True)
    p = sub.add_parser("check-tag")
    p.add_argument("commit")
    args = parser.parse_args()
    try:
        if args.action == "decide":
            decision = decide(Git(), gh_api)
            text = summary(decision, args.dry_run)
            print(text)
            step_summary(text)
            if args.out:
                args.out.write_text(json.dumps(decision, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            output(result=decision["result"], version=decision.get("version", ""))
            if decision["result"] == "red" and not args.dry_run:
                sys.exit(1)
        elif args.action == "prepare":
            prepare(ROOT, json.loads(args.decision.read_text(encoding="utf-8")),
                    time.strftime("%Y-%m-%d", time.gmtime()))
        elif args.action == "open-pr":
            number, url = open_pr(ROOT, json.loads(args.decision.read_text(encoding="utf-8")))
            step_summary(f"\nPR de release abierto: #{number} {url}\n")
            print(url)
        else:
            wanted = check_tag(Git(), gh_api, args.commit)
            output(version=wanted)
            print(wanted)
    except Refused as error:
        print("release-auto: " + str(error), file=sys.stderr)
        step_summary("\n**Parado:** " + str(error) + "\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
