# Built by Hari - MIT License
import datetime as dt
import tempfile
import unittest
from pathlib import Path

import _common
from life_importers import notes

NOTE = "---\ndate: 2026-11-10\ntags: [daily]\nmood: 4\nsteps:\n---\n# Tuesday\n\nMy own words stay put.\n"


class FrontMatterTests(unittest.TestCase):
    def test_read_props(self):
        p = notes.read_props(NOTE)
        self.assertEqual(p["mood"], 4)
        self.assertEqual(p["tags"], ["daily"])
        self.assertIsNone(p["steps"])

    def test_set_props_keeps_every_other_byte(self):
        out = notes.set_props(NOTE, {"steps": 8421, "sleep_hours": 7.5, "workout": "run, strength"})
        self.assertTrue(out.endswith("---\n# Tuesday\n\nMy own words stay put.\n"))
        self.assertIn("mood: 4\n", out)
        p = notes.read_props(out)
        self.assertEqual((p["steps"], p["sleep_hours"], p["workout"]), (8421, 7.5, "run, strength"))

    def test_crlf_is_kept(self):
        out = notes.set_props(NOTE.replace("\n", "\r\n"), {"steps": 1})
        self.assertNotIn("\n", out.replace("\r\n", ""))

    def test_note_without_front_matter_gets_one(self):
        out = notes.set_props("# Just text\n", {"steps": 5})
        self.assertTrue(out.startswith("---\nsteps: 5\n---\n# Just text"))

    def test_odd_strings_are_quoted(self):
        self.assertEqual(notes.fmt_str("true"), '"true"')
        self.assertEqual(notes.fmt_str('say "hi"'), '"say \\"hi\\""')
        self.assertEqual(notes.fmt_str("plain words"), "plain words")


class WeeklyNaming(unittest.TestCase):
    """The weekly note is named by ISO week (05 Daily/Weekly/YYYY-Www.md); these helpers drive the template names."""

    def test_iso_week_around_new_year(self):
        self.assertEqual(notes.iso_week(dt.date(2026, 11, 30)), (2026, 49))
        self.assertEqual(notes.iso_week(dt.date(2027, 1, 1)), (2026, 53))
        self.assertEqual(notes.iso_week(dt.date(2024, 12, 30)), (2025, 1))

    def test_moment_formats(self):
        d = dt.datetime(2026, 11, 30, 9, 5)
        self.assertEqual(notes.moment("GGGG-[W]WW", d), "2026-W49")
        self.assertEqual(notes.moment("dddd, MMMM Do", d), "Monday, November 30th")
        self.assertEqual(notes.moment("HH:mm", d), "09:05")


class FillPropsTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.vault = _common.make_vault(Path(self._td.name))

    def tearDown(self):
        self._td.cleanup()

    def path(self):
        return self.vault / "05 Daily" / "2026-11-10.md"

    def test_creates_note_from_default_template(self):
        owned = {}
        w = notes.fill_props(self.vault, "2026-11-10", {"steps": 100}, owned)
        self.assertEqual(w, {"steps": 100})
        self.assertEqual(notes.read_props(self.path().read_text(encoding="utf-8"))["steps"], 100)

    def test_never_overwrites_what_the_user_typed(self):
        self.path().write_text(NOTE.replace("steps:\n", "steps: 5000\n"), encoding="utf-8")
        w = notes.fill_props(self.vault, "2026-11-10", {"steps": 9000, "mood": 1, "sleep_hours": 7.0}, {})
        self.assertEqual(w, {"sleep_hours": 7.0})
        p = notes.read_props(self.path().read_text(encoding="utf-8"))
        self.assertEqual((p["steps"], p["mood"]), (5000, 4))

    def test_may_update_its_own_earlier_value(self):
        owned = {}
        notes.fill_props(self.vault, "2026-11-10", {"steps": 100}, owned)
        w = notes.fill_props(self.vault, "2026-11-10", {"steps": 200}, owned)
        self.assertEqual(w, {"steps": 200})

    def test_dry_run_writes_nothing(self):
        w = notes.fill_props(self.vault, "2026-11-10", {"steps": 100}, {}, dry_run=True)
        self.assertEqual(w, {"steps": 100})
        self.assertFalse(self.path().exists())

    def test_backup_goes_to_the_sandbox(self):
        self.path().write_text(NOTE, encoding="utf-8")
        notes.fill_props(self.vault, "2026-11-10", {"sleep_hours": 7.0}, {})
        self.assertTrue(any(notes.BACKUP_ROOT.rglob("*.md")))


if __name__ == "__main__":
    unittest.main()
