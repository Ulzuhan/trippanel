import hashlib
import json
import unittest
from unittest.mock import patch

from scripts import release_sources as sources
from scripts.release_gate import last_published
from scripts.release_auto import publication_state


class PublicationSources(unittest.TestCase):
    def setUp(self):
        self.tag = "v1.2.3"
        self.revision = "1" * 40
        self.original = "2" * 40
        self.run = dict(id=123, head_sha=self.original, head_branch=self.tag,
                        event="push", status="completed", conclusion="success",
                        path=".github/workflows/docker.yml",
                        head_repository={"full_name": "Ulzuhan/trippanel"})
        expected = hashlib.sha256(self.original.encode()).hexdigest()
        pins = patch.dict(sources.PUBLISHED, {(self.tag, self.revision): (123, expected)})
        pins.start()
        self.addCleanup(pins.stop)

    @patch("scripts.release_sources.subprocess.check_output")
    def test_tag_and_revision_must_both_match(self, output):
        for tag, rev in [(self.tag, "4" * 40), ("v1.2.4", self.revision)]:
            self.assertEqual(rev, sources.publication_commit(tag, rev))
        output.assert_not_called()

    @patch("scripts.release_sources.subprocess.check_output")
    def test_mismatched_or_failed_run_cannot_be_used(self, output):
        for key, value in dict(id=456, head_sha="3" * 40, head_branch="v1.2.2",
                               event="pull_request", status="in_progress", conclusion="failure",
                               path="other.yml", head_repository=None).items():
            with self.subTest(field=key), self.assertRaises(ValueError):
                output.return_value = json.dumps({**self.run, key: value}).encode()
                sources.publication_commit(self.tag, self.revision)

    @patch("scripts.release_sources.subprocess.check_output")
    def test_gate_and_release_job_verify_original_source(self, output):
        run = json.dumps(self.run).encode()
        page = {"workflow_runs": [self.run]}
        output.side_effect = [run, json.dumps([page]).encode(), run]
        self.assertEqual((self.tag, self.original),
                         last_published([self.tag], lambda *_: self.revision))
        self.assertIn("head_sha=" + self.original, output.call_args_list[1].args[0][-1])
        def api(path):
            self.assertIn("head_sha=" + self.original, path)
            return page
        self.assertEqual("success", publication_state(api, self.tag, self.revision))
