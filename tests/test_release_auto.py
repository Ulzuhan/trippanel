"""Historia sintética y respuestas simuladas de GitHub para la release automática; sin red ni credenciales."""
import base64
import fnmatch
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from scripts import release_auto as release
from scripts import release_gate

ROOT = Path(__file__).resolve().parents[1]
REPO = release.REPO
AUTO = '{"deploy":"auto"}'
OLD = release.IMAGE + "@sha256:" + "a" * 64
NEW = release.IMAGE + "@sha256:" + "b" * 64


def sha(n):
    return f"{n:040x}"


def digest(tag):
    return {"v0.9.0": OLD, "v0.9.1": NEW}[tag]


class FakeGit:
    """Un main lineal: el commit i cambia files[i] y fija el contenido que se le pasa."""

    def __init__(self):
        self.history, self.files, self.subjects, self.contents = [], {}, {}, {}
        self.tag_map = {}

    def commit(self, files, subject="cambio", contents=None):
        commit = sha(len(self.history) + 1)
        self.history.append(commit)
        self.files[commit] = list(files)
        self.subjects[commit] = subject
        for path, text in (contents or {}).items():
            self.contents[(commit, path)] = text
        return commit

    def tag(self, name, commit):
        self.tag_map[name] = commit

    def head(self):
        return self.history[-1]

    def tags(self):
        return dict(self.tag_map)

    def is_ancestor(self, ancestor, commit):
        return self.history.index(ancestor) <= self.history.index(commit)

    def commits(self, base, head):
        if head.endswith("^"):
            head = self.history[self.history.index(head[:-1]) - 1]
        return self.history[self.history.index(base) + 1:self.history.index(head) + 1]

    def changed(self, base, head):
        if base.endswith("^"):
            return list(self.files[head])
        seen = []
        for commit in self.commits(base, head):
            seen += [f for f in self.files[commit] if f not in seen]
        return seen

    def show(self, commit, path):
        for c in reversed(self.history[:self.history.index(commit) + 1]):
            if (c, path) in self.contents:
                return self.contents[(c, path)]
        raise release.Refused("falta " + path)

    def subject(self, commit):
        return self.subjects[commit]


class FakeAPI:
    def __init__(self):
        self.pulls = {}          # commit -> PR completo, con merged_by
        self.open = []
        self.ci = {}             # commit -> estados, uno por llamada
        self.published = {}      # tag -> conclusiones de docker.yml
        self.calls = []

    def merged(self, commit, number, author, merger, title="Update dependency x to v1.2.3", labels=()):
        self.pulls[commit] = {"number": number, "title": title, "user": {"login": author},
                              "merged_by": {"login": merger}, "merge_commit_sha": commit,
                              "merged_at": "2026-12-14T05:00:00Z", "base": {"ref": "main"},
                              "labels": [{"name": n} for n in labels]}

    def __call__(self, path, method="GET", body=None):
        self.calls.append((method, path))
        if path.startswith(f"repos/{REPO}/commits/"):
            pull = self.pulls.get(path.split("/")[4])
            return [] if pull is None else [{k: v for k, v in pull.items() if k != "merged_by"}]
        if path.startswith(f"repos/{REPO}/pulls/"):
            number = int(path.rsplit("/", 1)[1])
            return next(p for p in self.pulls.values() if p["number"] == number)
        if path.startswith(f"repos/{REPO}/pulls?state=open"):
            return self.open
        commit = path.split("head_sha=")[1].split("&")[0] if "head_sha=" in path else None
        if "/actions/workflows/ci.yml/runs" in path:
            states = self.ci.get(commit, [])
            state = states.pop(0) if len(states) > 1 else (states[0] if states else None)
            if state is None:
                return {"workflow_runs": []}
            status, conclusion = ("in_progress", None) if state == "pending" else ("completed", state)
            return {"workflow_runs": [{"id": 1, "head_sha": commit, "path": release.CI_WORKFLOW,
                                       "status": status, "conclusion": conclusion}]}
        if "/actions/workflows/docker.yml/runs" in path:
            return {"workflow_runs": [
                {"id": i, "head_sha": commit, "path": release.PUBLISHER, "head_branch": tag,
                 "status": "in_progress" if conclusion == "pending" else "completed",
                 "conclusion": None if conclusion == "pending" else conclusion}
                for tag, conclusions in self.published.items() for i, conclusion in enumerate(conclusions)]}
        raise AssertionError("llamada inesperada " + path)


class Scenario(unittest.TestCase):
    def setUp(self):
        self.git, self.api = FakeGit(), FakeAPI()
        self.git.commit(["server.py"], "Base")
        self.tagged = self.git.commit(
            ["VERSION", "CHANGELOG.md", "release/rollback-image"], "Merge pull request #7",
            {"VERSION": "0.9.1\n", "release/deploy.json": AUTO, "release/rollback-image": OLD + "\n"})
        self.git.tag("v0.9.0", sha(1))
        self.git.tag("v0.9.1", self.tagged)
        self.api.published["v0.9.1"] = ["success"]

    def renovate(self, number, files=("Dockerfile",)):
        commit = self.git.commit(files)
        self.api.merged(commit, number, "renovate[bot]", "renovate[bot]", f"Update debian Docker digest to {number:07x}")
        return commit

    def human(self, number, files, author="Ulzuhan", title="Ajuste a mano"):
        commit = self.git.commit(files, f"Merge pull request #{number}")
        self.api.merged(commit, number, author, "Ulzuhan", title)
        return commit

    def decide(self, **kwargs):
        self.api.ci.setdefault(self.git.head(), ["success"])
        return release.decide(self.git, self.api, sleep=lambda s: None, **kwargs)


class DecideTests(Scenario):
    def test_renovate_automerges_since_the_tag_make_a_patch_release(self):
        self.renovate(11)
        self.renovate(12, [".github/workflows/ci.yml"])
        decision = self.decide()
        self.assertEqual("release", decision["result"], decision)
        self.assertEqual("0.9.2", decision["version"])
        self.assertEqual("v0.9.1", decision["last_tag"])
        self.assertEqual([11, 12], [p["number"] for p in decision["pulls"]])

    def test_a_renovate_pull_request_merged_by_hand_counts_as_human(self):
        commit = self.git.commit(["Dockerfile"])
        self.api.merged(commit, 13, "renovate[bot]", "Ulzuhan")
        decision = self.decide()
        self.assertEqual("skip", decision["result"])
        self.assertIn("#13 (de renovate[bot], mezclado por Ulzuhan)", decision["skip"][0])

    def test_human_work_is_a_quiet_skip_also_when_it_touches_persistence(self):
        self.renovate(11)
        self.human(14, ["store.py", "web/app.js"])
        self.git.commit(["server.py"], "directo")
        decision = self.decide()
        self.assertEqual("skip", decision["result"], decision)
        self.assertEqual([], decision["red"])
        self.assertIn("#14 (de Ulzuhan, mezclado por Ulzuhan)", decision["skip"][0])
        self.assertIn(sha(5)[:7] + " (sin PR)", decision["skip"][0])

    def test_human_pull_requests_outside_the_image_do_not_block(self):
        self.renovate(11)
        self.human(15, ["docs/despliegue-kaicorp.md", "README.md"], title="Explica la release")
        self.human(16, ["scripts/release_auto.py", "tests/test_release_auto.py",
                        ".github/workflows/release-auto.yml", "renovate.json"])
        decision = self.decide()
        self.assertEqual("release", decision["result"], decision)
        self.assertEqual(2, len(decision["outside"]))
        self.assertIn("#15 Explica la release (de Ulzuhan, mezclado por Ulzuhan)", decision["outside"])
        self.assertIn("#15 Explica la release", release.pr_body(decision))

    def test_a_human_change_beyond_those_files_still_blocks(self):
        for files in (["docs/guia.md", "server.py"], ["tests/test_trip.py"], ["scripts/release_gate.py"],
                      ["VERSION"], ["CHANGELOG.md"], [".github/workflows/ci.yml"], ["web/app.js"], []):
            with self.subTest(files=files):
                self.setUp()
                self.renovate(11)
                self.human(17, files)
                self.assertEqual("skip", self.decide()["result"])

    def test_a_commit_without_pull_request_blocks_even_outside_the_image(self):
        self.renovate(11)
        self.git.commit(["README.md"], "directo")
        self.assertEqual("skip", self.decide()["result"])

    def test_nothing_new_is_a_quiet_skip(self):
        decision = self.decide()
        self.assertEqual(("skip", ["no ha entrado nada desde v0.9.1"]), (decision["result"], decision["skip"]))

    def test_only_workflows_and_files_outside_the_image_do_not_release(self):
        self.renovate(11, [".github/workflows/ci.yml", "README.md"])
        self.human(18, ["docs/producto.md"])
        decision = self.decide()
        self.assertEqual("skip", decision["result"])
        self.assertIn("la imagen sería la misma", decision["skip"][0])

    def test_a_prepared_version_without_its_tag_is_red(self):
        self.human(19, ["VERSION", "CHANGELOG.md", "release/rollback-image"])
        self.git.contents[(self.git.head(), "VERSION")] = "0.10.0\n"
        decision = self.decide()
        self.assertEqual("red", decision["result"])
        self.assertIn("VERSION dice 0.10.0 y el último tag es v0.9.1", decision["red"][0])
        self.assertIn("#19", decision["skip"][0])

    def test_an_automerge_that_touches_persistence_or_the_release_folder_is_red(self):
        for path in (*release.PERSISTENCE, "release/deploy.json", "release/rollback-image"):
            with self.subTest(path=path):
                self.setUp()
                self.renovate(11, ["Dockerfile", path])
                decision = self.decide()
                self.assertEqual("red", decision["result"])
                self.assertIn(path, decision["red"][0])

    def test_a_manual_deploy_policy_is_red(self):
        self.renovate(11)
        self.git.contents[(self.git.head(), "release/deploy.json")] = '{"deploy":"manual","reason":"esquema"}'
        self.assertEqual(["release/deploy.json no dice auto"], self.decide()["red"])

    def test_a_last_tag_that_was_not_published_is_red(self):
        for runs, state in (([], "pending"), (["failure"], "failure"), (["failure", "pending"], "pending")):
            with self.subTest(runs=runs):
                self.setUp()
                self.renovate(11)
                self.api.published = {"v0.9.1": runs, "v0.9.0": ["success"]}
                decision = self.decide()
                self.assertEqual("red", decision["result"])
                self.assertIn(f"la publicación de v0.9.1 no ha terminado bien ({state})", decision["red"][0])
        self.setUp()
        self.renovate(11)
        self.api.published["v0.9.1"] = ["failure", "success"]
        self.assertEqual("release", self.decide()["result"])

    def test_an_open_release_pull_request_is_red(self):
        self.renovate(11)
        self.api.open = [{"number": 20, "labels": [{"name": release.LABEL}]}, {"number": 21, "labels": []}]
        self.assertEqual(["sigue abierto el PR de release #20"], self.decide()["red"])

    def test_red_ci_on_main_is_red(self):
        head = self.renovate(11)
        self.api.ci[head] = ["failure"]
        decision = self.decide()
        self.assertEqual("red", decision["result"])
        self.assertIn("la CI de main está en rojo", decision["red"][0])

    def test_running_ci_is_awaited_then_released(self):
        head = self.renovate(11)
        self.api.ci[head] = ["pending", "pending", "success"]
        self.assertEqual("release", self.decide()["result"])

    def test_ci_that_never_finishes_is_red(self):
        head = self.renovate(11)
        self.api.ci[head] = ["pending"]
        ticks = iter(range(0, 100000, 600))
        decision = self.decide(wait_s=1800, clock=lambda: next(ticks))
        self.assertEqual("red", decision["result"])
        self.assertIn("no terminó en 30 minutos", decision["red"][0])

    def test_running_ci_is_not_awaited_when_there_is_no_release_anyway(self):
        head = self.human(22, ["server.py"])
        self.api.ci[head] = ["pending"]
        slept = []
        decision = release.decide(self.git, self.api, sleep=slept.append)
        self.assertEqual(("skip", "pending", []), (decision["result"], decision["ci"], slept))

    def test_only_the_patch_moves(self):
        self.assertEqual("1.4.10", release.next_patch("v1.4.9"))
        with self.assertRaises(release.Refused):
            release.next_patch("v1.4")


class CheckTagTests(Scenario):
    def release_commit(self, *, author=release.APP, merger=release.APP, labels=(release.LABEL,),
                       files=release.RELEASE_FILES, subject="Preparar v0.9.2 (#30)", title="Preparar v0.9.2",
                       version="0.9.2\n", baseline=NEW + "\n"):
        commit = self.git.commit(files, subject, {"VERSION": version, "release/rollback-image": baseline})
        self.api.merged(commit, 30, author, merger, title, labels)
        return commit

    def check(self, commit):
        return release.check_tag(self.git, self.api, commit, digest)

    def test_the_merged_release_pull_request_is_tagged(self):
        self.renovate(11)
        self.human(15, ["docs/producto.md"])
        self.assertEqual("0.9.2", self.check(self.release_commit()))

    def test_refusals(self):
        cases = {
            "no viene de un PR de release": [
                dict(author="Ulzuhan"), dict(merger="Ulzuhan"), dict(labels=()), dict(title="Preparar v0.9.3")],
            "VERSION no dice 0.9.2": [dict(version="0.9.1\n")],
            "cambia algo más": [dict(files=("VERSION", "CHANGELOG.md", "Dockerfile")),
                                dict(files=(*release.RELEASE_FILES, "release/deploy.json"))],
            "no nombra la imagen publicada de v0.9.1": [dict(baseline=OLD + "\n"), dict(baseline=NEW)],
            "no es el parche siguiente": [
                dict(subject="Preparar v0.9.3 (#30)", title="Preparar v0.9.3", version="0.9.3\n")],
            "no es un commit de release": [dict(subject="Prepara la v0.9.2")],
        }
        for message, variants in cases.items():
            for variant in variants:
                with self.subTest(variant=variant):
                    self.setUp()
                    self.renovate(11)
                    with self.assertRaises(release.Refused) as raised:
                        self.check(self.release_commit(**variant))
                    self.assertIn(message, str(raised.exception))

    def test_a_human_commit_that_slipped_in_before_the_merge_stops_the_tag(self):
        self.renovate(11)
        self.human(23, ["server.py"])
        with self.assertRaises(release.Refused) as raised:
            self.check(self.release_commit())
        self.assertIn("#23", str(raised.exception))

    def test_an_automerge_on_persistence_stops_the_tag(self):
        self.renovate(11, ["store.py"])
        with self.assertRaises(release.Refused) as raised:
            self.check(self.release_commit())
        self.assertIn("store.py", str(raised.exception))

    def test_an_existing_tag_an_inexact_commit_and_a_commit_off_main_are_refused(self):
        self.renovate(11)
        commit = self.release_commit()
        self.git.tag("v0.9.2", commit)
        with self.assertRaises(release.Refused) as raised:
            self.check(commit)
        self.assertIn("v0.9.2 ya existe", str(raised.exception))
        for bad in ("", commit[:12], "main"):
            with self.assertRaises(release.Refused):
                self.check(bad)


class FilesTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        (self.root / "release").mkdir()
        for name in release.RELEASE_FILES:
            shutil.copy(ROOT / name, self.root / name)
        self.current = (ROOT / "VERSION").read_text().strip()
        self.wanted = release.next_patch("v" + self.current)
        self.decision = {"result": "release", "version": self.wanted, "last_tag": "v" + self.current,
                         "pulls": [{"number": 41, "title": "Update debian Docker digest to 1234567"}]}

    def test_prepare_writes_the_version_the_entry_and_the_rollback_image_of_the_real_files(self):
        before = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        release.prepare(self.root, self.decision, "2026-12-14", lambda tag: NEW)
        self.assertEqual(self.wanted + "\n", (self.root / "VERSION").read_text())
        self.assertEqual(NEW + "\n", (self.root / "release/rollback-image").read_text())
        after = (self.root / "CHANGELOG.md").read_text(encoding="utf-8")
        at = before.index("\n## ") + 1
        self.assertEqual(before[:at], after[:at])
        self.assertTrue(after.endswith(before[at:]))
        entry = after[at:len(after) - len(before[at:])]
        self.assertTrue(entry.startswith(f"## {self.wanted} — 2026-12-14\n\n"), entry)
        self.assertIn(f"La vuelta\natrás declarada es la v{self.current}", entry)
        self.assertTrue(entry.endswith("- Update debian Docker digest to 1234567 (#41)\n\n"), entry)
        headings = re.findall(r"^## (\S+) — \d{4}-\d{2}-\d{2}$", after, re.M)
        self.assertEqual(self.wanted, headings[0])
        self.assertEqual(len(re.findall(r"^## ", before, re.M)) + 1, len(headings))

    def test_prepare_refuses_without_touching_anything(self):
        def unreachable(tag):
            raise release.Refused("sin registro")

        untouched = {name: (self.root / name).read_bytes() for name in release.RELEASE_FILES}
        for decision, lookup in (({**self.decision, "result": "skip"}, lambda tag: NEW),
                                 ({**self.decision, "last_tag": "v0.0.1"}, lambda tag: NEW),
                                 (self.decision, lambda tag: "ghcr.io/otro/paquete@sha256:" + "b" * 64),
                                 (self.decision, unreachable)):
            with self.subTest(decision=decision["result"], last=decision["last_tag"]):
                with self.assertRaises(release.Refused):
                    release.prepare(self.root, decision, "2026-12-14", lookup)
                self.assertEqual(untouched, {name: (self.root / name).read_bytes() for name in release.RELEASE_FILES})

    def test_the_digest_is_computed_like_the_tag_gate_does(self):
        self.assertEqual((release_gate.IMAGE, release_gate.REPOSITORY, ".github/workflows/docker.yml"),
                         (release.IMAGE, release.REPO, release.PUBLISHER))
        self.assertEqual(release_gate.WORKFLOW, release.PUBLISHER)
        seen = []

        def skopeo(args, **kwargs):
            seen.append(args)
            return subprocess.CompletedProcess(args, 0, stdout=b'{"manifests":[]}')

        original, release.subprocess.run = release.subprocess.run, skopeo
        try:
            reference = release.published_digest("v0.7.0")
        finally:
            release.subprocess.run = original
        self.assertEqual([["skopeo", "inspect", "--raw", "docker://ghcr.io/ulzuhan/trippanel:0.7.0"]], seen)
        self.assertEqual(release.IMAGE + "@sha256:" + hashlib.sha256(b'{"manifests":[]}').hexdigest(), reference)
        self.assertRegex(reference, release.BASELINE)


class OpenPullRequestTests(unittest.TestCase):
    def test_branch_commit_pull_request_label_and_auto_merge_in_that_order(self):
        calls = []

        def api(path, method="GET", body=None):
            calls.append((method, path, body))
            if path == "graphql" and "createCommitOnBranch" in body["query"]:
                return {"data": {"createCommitOnBranch": {"commit": {"oid": sha(99)}}}}
            if path == "graphql":
                return {"data": {"enablePullRequestAutoMerge": {"clientMutationId": None}}}
            if path == f"repos/{REPO}/pulls":
                return {"number": 31, "node_id": "PR_x", "html_url": "https://example.invalid/31"}
            return {}

        decision = {"result": "release", "version": "0.9.2", "head": sha(3), "last_tag": "v0.9.1",
                    "pulls": [{"number": 11, "title": "Update debian Docker digest"}], "outside": []}
        self.assertEqual((31, "https://example.invalid/31"), release.open_pr(ROOT, decision, api))
        self.assertEqual([("POST", f"repos/{REPO}/git/refs"), ("POST", "graphql"), ("POST", f"repos/{REPO}/pulls"),
                          ("POST", f"repos/{REPO}/issues/31/labels"), ("POST", "graphql")],
                         [(method, path) for method, path, _ in calls])
        self.assertEqual({"ref": "refs/heads/release/v0.9.2", "sha": sha(3)}, calls[0][2])
        commit = calls[1][2]["variables"]["input"]
        self.assertEqual(sha(3), commit["expectedHeadOid"])
        self.assertEqual("Preparar v0.9.2", commit["message"]["headline"])
        self.assertEqual(list(release.RELEASE_FILES), [a["path"] for a in commit["fileChanges"]["additions"]])
        self.assertEqual((ROOT / "VERSION").read_bytes(),
                         base64.b64decode(commit["fileChanges"]["additions"][0]["contents"]))
        self.assertEqual("Preparar v0.9.2", calls[2][2]["title"])
        self.assertEqual({"labels": [release.LABEL]}, calls[3][2])
        merge = calls[4][2]["variables"]["input"]
        self.assertEqual(("SQUASH", sha(99), "Preparar v0.9.2 (#31)"),
                         (merge["mergeMethod"], merge["expectedHeadOid"], merge["commitHeadline"]))
        self.assertTrue(release.HEADLINE.fullmatch(merge["commitHeadline"]))

    def test_an_api_error_stops_before_the_pull_request(self):
        calls = []

        def api(path, method="GET", body=None):
            calls.append(path)
            return {"errors": [{"message": "branch moved"}]} if path == "graphql" else {}

        decision = {"result": "release", "version": "0.9.2", "head": sha(3), "last_tag": "v0.9.1", "pulls": []}
        with self.assertRaises(release.Refused):
            release.open_pr(ROOT, decision, api)
        self.assertEqual([f"repos/{REPO}/git/refs", "graphql"], calls)


class GitTests(unittest.TestCase):
    """Con git de verdad: main recibe PR por commit de mezcla y por squash, y un tag anotado."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.run_git("init", "--quiet", "-b", "main")
        self.base = self.write("server.py", "Base")
        self.run_git("tag", "v0.9.1")
        self.run_git("checkout", "--quiet", "-b", "rama")
        self.write("store.py", "Primer commit de la rama")
        self.write("web.js", "Segundo commit de la rama")
        self.run_git("checkout", "--quiet", "main")
        self.run_git("merge", "--quiet", "--no-ff", "-m", "Merge pull request #1", "rama")
        self.merge = self.run_git("rev-parse", "HEAD")
        self.squash = self.write("Dockerfile", "Update debian (#2)")
        self.run_git("tag", "-a", "v0.9.2", "-m", "anotado")
        self.git = release.Git(self.root)

    def run_git(self, *args):
        env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_AUTHOR_NAME": "QA", "GIT_AUTHOR_EMAIL": "qa@trippanel.example",
               "GIT_COMMITTER_NAME": "QA", "GIT_COMMITTER_EMAIL": "qa@trippanel.example"}
        return subprocess.check_output(["git", "-C", str(self.root), *args], text=True, env=env).strip()

    def write(self, name, subject):
        (self.root / name).write_text(subject + "\n")
        self.run_git("add", name)
        self.run_git("commit", "--quiet", "-m", subject)
        return self.run_git("rev-parse", "HEAD")

    def test_one_commit_per_pull_request_whatever_the_merge_method(self):
        self.assertEqual([self.merge, self.squash], self.git.commits(self.base, self.squash))
        self.assertEqual(["store.py", "web.js"], self.git.changed(self.merge + "^", self.merge))
        self.assertEqual(["Dockerfile"], self.git.changed(self.squash + "^", self.squash))
        self.assertEqual([self.merge], self.git.commits(self.base, self.squash + "^"))
        self.assertEqual("Update debian (#2)", self.git.subject(self.squash))
        self.assertEqual("Base\n", self.git.show(self.merge, "server.py"))

    def test_tags_are_peeled_and_the_last_one_is_found(self):
        self.assertEqual({"v0.9.1": self.base, "v0.9.2": self.squash}, self.git.tags())
        self.assertEqual(("v0.9.2", self.squash), release.last_tag(self.git, self.git.head()))
        self.assertEqual(("v0.9.1", self.base), release.last_tag(self.git, self.merge))
        self.assertTrue(self.git.is_ancestor(self.base, self.merge))
        self.assertFalse(self.git.is_ancestor(self.squash, self.merge))
        with self.assertRaises(release.Refused):
            self.git.show(self.base, "no-existe")


def tracked():
    """Los ficheros que git sigue en este árbol: lo que un PR puede tocar."""
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    return [p for p in out.decode().split("\0") if p]


class OutsideImageTests(unittest.TestCase):
    def test_globs(self):
        cases = {"docs/**": (["docs/a.md", "docs/visuals/b.png"], ["docs", "xdocs/a.md", "web/docs/a.md"]),
                 "*.md": (["README.md"], ["docs/a.md"]),
                 "**/*.py": (["a.py", "scripts/a.py", "a/b/c.py"], ["a.pyc"]),
                 "tests/test_?.py": (["tests/test_a.py"], ["tests/test_ab.py", "tests/test_/.py"])}
        for glob, (yes, no) in cases.items():
            pattern = release._pattern(glob)
            for path in yes:
                self.assertTrue(pattern.match(path), (glob, path))
            for path in no:
                self.assertFalse(pattern.match(path), (glob, path))

    def test_every_entry_names_something_that_exists(self):
        files = tracked()
        for glob in release.OUTSIDE_IMAGE:
            self.assertTrue([f for f in files if release._pattern(glob).match(f)], glob)

    def test_what_decides_or_feeds_the_image_is_not_outside(self):
        for path in ("Dockerfile", ".dockerignore", "deploy/osrm/Dockerfile", "server.py", "store.py", "web/app.js",
                     "fixtures/replay-viaje.json", "release/rollback-image", "release/deploy.json", "VERSION",
                     "CHANGELOG.md", "scripts/release_gate.py", "scripts/verify_oci.py", "tests/image_smoke.py",
                     "tests/test_release.py", ".github/workflows/ci.yml", ".github/workflows/docker.yml"):
            self.assertFalse(release.outside_image(path), path)
        self.assertEqual(set(), set(release.RELEASE_FILES) & {f for f in tracked() if release.outside_image(f)})

    def test_none_of_them_enters_a_build_context(self):
        """`.dockerignore` es una lista cerrada (todo fuera, y `!` readmite), y el motor de rutas se
        construye desde su propio directorio. Las dos cosas las fija ci.yml."""
        patterns = (ROOT / ".dockerignore").read_text().split()
        self.assertEqual("**", patterns[0])
        allowed = [p[1:] for p in patterns[1:]]
        self.assertTrue(all(p.startswith("!") for p in patterns[1:]), patterns)
        ci = (ROOT / release.CI_WORKFLOW).read_text(encoding="utf-8")
        contexts = set(re.findall(r"context: '?([^'}\s]+)'?\}", ci))
        self.assertEqual({".", "deploy/osrm"}, contexts)
        outside = [f for f in tracked() if release.outside_image(f)]
        self.assertGreater(len(outside), 5)
        for path in outside:
            self.assertFalse(path.startswith("deploy/osrm/"), path)
            readmitted = [p for p in allowed if (path.startswith(p) if p.endswith("/") else fnmatch.fnmatch(path, p))]
            self.assertEqual([], readmitted, path)

    def test_nothing_the_ci_and_the_publisher_name_is_outside(self):
        """Lo que ci.yml y docker.yml ejecutan o leen puede decidir si hay imagen, o cuál. Nada de
        eso está en la lista, y ellos tampoco."""
        files = set(tracked())
        for workflow in (release.CI_WORKFLOW, release.PUBLISHER):
            self.assertFalse(release.outside_image(workflow))
            text = (ROOT / workflow).read_text(encoding="utf-8")
            named = {token.rstrip(".,:;)'\"") for token in re.findall(r"[A-Za-z0-9_.][A-Za-z0-9_./-]*", text)}
            named = {token for token in named if token in files}
            known = "scripts/verify_oci.py" if workflow == release.CI_WORKFLOW else "scripts/release_gate.py"
            self.assertIn(known, named)
            self.assertEqual([], sorted(f for f in named if release.outside_image(f)), workflow)

    def test_the_test_job_hands_nothing_to_the_jobs_that_build(self):
        """tests/test_release_auto.py corre en el trabajo `test`, que solo decide si se construye."""
        ci = (ROOT / release.CI_WORKFLOW).read_text(encoding="utf-8")
        start, end = ci.index("\n  test:\n"), ci.index("\n  account:\n")
        job = ci[start:end]
        self.assertIn("unittest discover -s tests", job)
        for handoff in ("upload-artifact", "outputs:", "GITHUB_OUTPUT", "actions/cache"):
            self.assertNotIn(handoff, job)


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.text = (ROOT / ".github/workflows/release-auto.yml").read_text(encoding="utf-8")

    def test_it_follows_the_ci_and_runs_the_script_that_exists(self):
        ci = (ROOT / release.CI_WORKFLOW).read_text(encoding="utf-8")
        self.assertTrue(ci.startswith("name: CI\n"))
        self.assertIn("    workflows: [CI]\n", self.text)
        self.assertIn("    branches: [main]\n", self.text)
        for action in ("decide", "prepare", "open-pr", "check-tag"):
            self.assertIn("python3 scripts/release_auto.py " + action, self.text)
        self.assertEqual(2, self.text.count("environment: release\n"))
        self.assertEqual(2, self.text.count("group: release-auto\n"))

    def test_untrusted_text_and_tokens_stay_out_of_the_shell(self):
        runs = re.findall(r"\n        run: (\|\n(?:          .*\n|\n)+|.*\n)", self.text)
        self.assertGreaterEqual(len(runs), 6)
        for block in runs:
            self.assertNotIn("${{", block, block)
        self.assertEqual(self.text.count("uses: actions/checkout@"), self.text.count("persist-credentials: false"))
        for line in self.text.splitlines():
            if line.strip().startswith("uses:"):
                self.assertRegex(line, r"@[0-9a-f]{40} # v\d", line)

    def test_only_a_merged_release_commit_reaches_the_tag_job(self):
        for condition in ("github.event_name == 'workflow_run'", "github.event.workflow_run.conclusion == 'success'",
                          "github.event.workflow_run.event == 'push'", "github.event.workflow_run.head_branch == 'main'",
                          "github.event.workflow_run.head_repository.full_name == github.repository",
                          "startsWith(github.event.workflow_run.head_commit.message, 'Preparar v')"):
            self.assertIn(condition, self.text)


if __name__ == "__main__":
    unittest.main()
