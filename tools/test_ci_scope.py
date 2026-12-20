import os
import subprocess
import unittest
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from changed_tests import changed_paths, tasks
from ci_scope import ALL, checks, scope


class ScopeTests(unittest.TestCase):
    def test_paths(self):
        for path, expected in {
            "README.md": set(),
            "docs/design.md": set(),
            "backend/tests/receipts/corpus/example/expected.json": {"backend"},
            "backend/src/speis/app.py": {"backend", "generated"},
            "backend/uv.lock": {"backend", "generated"},
            "frontend/src/page.tsx": {"frontend"},
            "frontend/src/add/ReceiptStores.tsx": {"backend", "frontend"},
            "frontend/scripts/food-icons/foods.json": {"frontend", "generated"},
            "frontend/src/ui/foodIcons.gen.ts": {"frontend", "generated"},
            "frontend/src/api/schema.d.ts": {"frontend", "generated"},
            "frontend/pnpm-lock.yaml": {"frontend", "generated"},
            "shared/stock-cases.json": ALL,
            ".github/workflows/ci.yml": ALL,
            "mise.toml": ALL,
            "unknown": ALL,
        }.items():
            with self.subTest(path=path):
                self.assertEqual(checks([path]), expected)

    def test_mixed_changes(self):
        self.assertEqual(checks(["frontend/a", "docs/b", "backend/src/c"]), ALL)

    def test_no_pr_base(self):
        self.assertEqual(scope(""), ALL)

    @patch("ci_scope.subprocess.check_output")
    def test_merge_diff(self, git):
        git.side_effect = [b"base\nhead\n", b"frontend/name\nwith newline.tsx\0"]
        self.assertEqual(scope("base"), {"frontend"})
        git.side_effect = [b"base\nhead\n", b"backend/src/file.py\0docs/file.py\0"]
        self.assertEqual(scope("base"), {"backend", "generated"})

    @patch("ci_scope.subprocess.check_output")
    def test_unverified_or_empty_diff(self, git):
        git.side_effect = [b"other\nhead\n", b"base\nhead\n", b""]
        self.assertEqual(scope("base"), ALL)
        self.assertEqual(scope("base"), ALL)

    @patch("ci_scope.subprocess.check_output")
    @patch("ci_scope.subprocess.check_call")
    def test_merge_group_diff(self, check_call, check_output):
        check_output.return_value = b"frontend/src/a.tsx\0docs/b.md\0"
        self.assertEqual(scope("", "mg-base"), {"frontend"})
        check_call.assert_called_once_with(
            ["git", "merge-base", "--is-ancestor", "mg-base", "HEAD"]
        )

    @patch("ci_scope.subprocess.check_call")
    def test_merge_group_unverified_ancestor(self, check_call):
        check_call.side_effect = subprocess.CalledProcessError(1, ["git"])
        self.assertEqual(scope("", "mg-base"), ALL)


class LocalTestSelection(unittest.TestCase):
    @patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": os.devnull}, clear=True)
    def test_working_tree_and_branch(self):
        def git(*args):
            subprocess.run(["git", *args], check=True)

        with TemporaryDirectory() as root, chdir(root):
            git("init", "-q")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.org")
            Path(".gitignore").write_text("ignored\n")
            Path("old.ts").touch()
            git("add", ".")
            git("commit", "-qm", "base")
            Path("committed.py").touch()
            git("add", ".")
            git("commit", "-qm", "branch")
            self.assertEqual(changed_paths(None), [])
            git("mv", "old.ts", "new name.ts")
            Path("committed.py").write_text("changed")
            Path("untracked\nfile.py").touch()
            Path("ignored").touch()
            expected = ["committed.py", "new name.ts", "old.ts", "untracked\nfile.py"]
            self.assertEqual(changed_paths(None), expected)
            Path("committed.py").write_text("")
            self.assertEqual(changed_paths(None), expected[1:])
            self.assertEqual(changed_paths("HEAD~1"), expected)

    @patch("changed_tests.Path.is_file", return_value=True)
    def test_selection(self, exists):
        full = ["test:testmon", "--testmon-noselect"]
        for paths, expected in [
            (["docs/notes.md"], []),
            (["backend/tests/test_health.py"], [["test:testmon"]]),
            (["backend/tests/conftest.py"], [full]),
            (["backend/tests/expected.json", "backend/src/a.py"], [full]),
            (["backend/migrations/env.py"], [full]),
            (["frontend/src/api/schema.d.ts"], [["test:frontend"]]),
            (["shared/stock-cases.json"], [["test:frontend"], full]),
            (
                ["frontend/src/add/ReceiptStores.tsx"],
                [["test:related", "src/add/ReceiptStores.tsx"], full],
            ),
            (
                ["frontend/src/a.ts", "frontend/src/b.tsx", "backend/src/a.py"],
                [["test:related", "src/a.ts", "src/b.tsx"], ["test:testmon"]],
            ),
        ]:
            with self.subTest(paths=paths):
                self.assertEqual(tasks(paths), expected)
        exists.return_value = False
        self.assertEqual(
            tasks(["frontend/src/a.ts", "backend/src/a.py"]), [["test:frontend"], full]
        )


if __name__ == "__main__":
    unittest.main()
