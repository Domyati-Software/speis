import unittest
from unittest.mock import patch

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
            "frontend/scripts/food-icons-drawn.json": {"frontend", "generated"},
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


if __name__ == "__main__":
    unittest.main()
