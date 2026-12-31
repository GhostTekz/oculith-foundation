"""python3 -m unittest scripts/quality/test_check_repo.py"""

import datetime
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import check_repo  # noqa: E402


class CheckRepo(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def write(self, name, text):
        (self.root / name).write_text(text, encoding="utf-8")
        return name

    def test_only_a_missing_file_is_a_dead_link(self):
        there = self.write("there.md", "x")
        page = self.write(
            "page.md",
            "[a](there.md#part) [b](https://example.com/x) [c](#here) `[d](code.md)` [e](gone.md) [f](gone2.md \"t\")",
        )
        bad = check_repo.dead_links(self.root, [there, page], [])
        self.assertEqual([line.split()[3] for line in bad], ["gone.md", "gone2.md"])
        self.assertEqual(check_repo.dead_links(self.root, [page], ["page"]), [])

    def test_a_file_may_not_pass_the_limit_or_its_cap(self):
        sizes = {"new.rs": 11, "old.rs": 19, "older.rs": 21, "small.rs": 10}
        bad = check_repo.oversized(sizes, 10, {"old.rs": 20, "older.rs": 20, "gone.rs": 30})
        self.assertEqual([line.split(":")[0] for line in bad], ["new.rs", "older.rs", "gone.rs"])

    def test_a_drawing_is_refused_unless_allowed(self):
        bad = check_repo.stray_data(["a/Job.PDF", "tests/made-up.pdf", "a.rs"], [".pdf"], ["tests/"])
        self.assertEqual([line.split(":")[0] for line in bad], ["a/Job.PDF"])

    def test_a_dated_document_expires(self):
        today = datetime.date(2026, 6, 30)
        self.write("fresh.md", "Last checked: 2026-06-01")
        self.write("old.md", "Last checked: 2026-01-01")
        self.write("undated.md", "No date")
        bad = check_repo.out_of_date(self.root, {"fresh.md": 90, "old.md": 90, "undated.md": 90, "gone.md": 90}, today)
        self.assertEqual([line.split(":")[0] for line in bad], ["gone.md", "old.md", "undated.md"])

    def test_an_exception_ends(self):
        text = '# reason\n{ id = "A", reason = "a, until 2026-06-30. x" }\n{ id = "B", reason = "until 2026-07-01" }\n{ id = "C", reason = "x" }'
        bad = check_repo.expired_exceptions(text, datetime.date(2026, 7, 1))
        self.assertEqual([line.split('id = "')[1][0] for line in bad], ["A", "C"])
        self.assertEqual(len(check_repo.expired_exceptions(text, datetime.date(2026, 6, 30))), 1)

    def test_a_licence_nobody_agreed_to_is_refused(self):
        packages = {
            "": {},
            "node_modules/a": {"license": "MIT OR GPL-3.0"},
            "node_modules/b": {"license": "(MIT AND GPL-3.0)"},
            "node_modules/@x/c": {},
            "node_modules/a/node_modules/d": {},
            "node_modules/tool": {"license": "GPL-3.0", "dev": True},
        }
        bad = check_repo.refused_licences({"packages": packages}, ["MIT"], {"@x/c": "MIT"})
        self.assertEqual([line.split(":")[0] for line in bad], ["b", "d"])

    def test_dutch_comments_are_counted(self):
        text = "// Dit is niet voor iedereen\nconst een = 'niet voor het';\n// For a die, zijn is fine\n * wordt ook gelezen\n"
        self.assertEqual(check_repo.dutch_comments(text), 2)

    def test_settings_are_read_together(self):
        self.write("quality.json", '{"data": [".pdf"], "size_caps": {"a": 1}, "size_limit": 5}')
        self.write("quality.more.json", '{"data": [".dwg"], "size_caps": {"b": 2}}')
        self.assertEqual(
            check_repo.read_settings(self.root),
            {"data": [".pdf", ".dwg"], "size_caps": {"a": 1, "b": 2}, "size_limit": 5},
        )


if __name__ == "__main__":
    unittest.main()
