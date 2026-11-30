# Built by Hari - MIT License
import datetime as dt
import json
import contextlib
import io
import os
import tempfile
import unittest
from pathlib import Path

import _common
from life_importers import cli, notes


class CliTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.vault = _common.make_vault(Path(self._td.name))
        self.drop = self.vault / "00 Inbox" / "Imports"
        self.day = (dt.date.today() - dt.timedelta(days=2)).isoformat()

    def tearDown(self):
        self._td.cleanup()

    def put(self, name, text):
        p = self.drop / name
        p.write_text(text, encoding="utf-8")
        old = p.stat().st_mtime - 60  # "finished copying"
        os.utime(p, (old, old))
        return p

    def push(self, name, **vals):
        d = {"kind": "hg-health-push", "v": 1, "date": self.day}
        d.update(vals)
        return self.put(name, json.dumps(d))

    def test_kind_detection(self):
        for name, kind in (("health-push-1.json", "health-push"), ("export.zip", "apple-health"),
                           ("card.csv", "bank-csv"), ("Streaming_History_Audio_1.json", "spotify"),
                           ("notes.txt", "unknown")):
            self.assertEqual(cli.kind_of(self.put(name, "x")), kind, name)

    def test_run_imports_and_moves_to_done(self):
        self.push("health-push-20260101-010101.json", steps=4000)
        self.push("health-push-20260101-020202.json", sleep_hours=6.5)
        self.put("notes.txt", "nobody knows what this is")
        with contextlib.redirect_stdout(io.StringIO()):
            out = cli.main(["run", "--vault", str(self.vault), "--json"])
        self.assertEqual(out, 0)
        props = notes.read_props((self.vault / "05 Daily" / f"{self.day}.md").read_text(encoding="utf-8"))
        self.assertEqual((props["steps"], props["sleep_hours"]), (4000, 6.5))
        self.assertEqual(len(list((self.drop / "Done").iterdir())), 2)
        self.assertTrue((self.drop / "notes.txt").exists())  # unknown files stay put

    def test_dry_run_changes_nothing(self):
        self.push("health-push-1.json", steps=1234)
        res = cli.process(self.vault, 90, "dry")["results"]
        self.assertEqual(res[0]["status"], "planned")
        self.assertFalse((self.vault / "05 Daily" / f"{self.day}.md").exists())
        self.assertTrue((self.drop / "health-push-1.json").exists())

    def test_bad_file_does_not_stop_the_others(self):
        self.put("health-push-1.json", "{ broken")
        self.push("health-push-2.json", steps=50)
        res = {r["name"]: r["status"] for r in cli.process(self.vault, 90, "apply")["results"]}
        self.assertEqual(res, {"health-push-1.json": "error", "health-push-2.json": "done"})

    def test_file_still_being_copied_waits(self):
        p = self.drop / "health-push-1.json"
        p.write_text(json.dumps({"kind": "hg-health-push", "v": 1, "date": self.day, "steps": 5}), encoding="utf-8")
        res = cli.process(self.vault, 90, "apply")["results"]
        self.assertEqual(res[0]["status"], "waiting")

    def test_plan_ids_are_plain_alphanumerics(self):
        out = cli.cmd_apply(type("A", (), {"plan": "../evil", "vault": self.vault, "days": 90}))
        self.assertFalse(out["ok"])


if __name__ == "__main__":
    unittest.main()
