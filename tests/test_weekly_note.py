# Built by Hari - MIT License
"""Dry-run of Write-WeeklyNote.ps1 on a fake PC Manager + vault layout (Windows PowerShell only; no model, no network)."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from _common import REPO


@unittest.skipUnless(os.name == "nt" and shutil.which("powershell"), "needs Windows PowerShell 5.1")
class WeeklyNoteDryRun(unittest.TestCase):
    def test_prompt_contains_only_the_fake_facts(self):
        with tempfile.TemporaryDirectory() as td:
            dev = Path(td) / "Developer"
            weekly = dev / "AI" / "Life-Importers" / "weekly"
            weekly.mkdir(parents=True)
            shutil.copy(REPO / "app/AILife/Life-Importers/weekly/Write-WeeklyNote.ps1", weekly)
            gm = dev / "Developer - Hari" / "Tools" / "gift-modules"
            gm.mkdir(parents=True)
            shutil.copy(REPO / "health-shortcut/gift-modules/life-server-snippet.ps1", gm)
            (dev / "Start Here" / "app").mkdir(parents=True)
            vault = dev / "{{AI_NAME}}"  # the installer fills this token; the repo copy keeps it
            daily = vault / "05 Daily"
            daily.mkdir(parents=True)
            (daily / "2026-11-25.md").write_text("---\ndate: 2026-11-25\nsteps: 4321\nsleep_hours: 7.5\n---\n# fake\n", encoding="utf-8")
            r = subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(weekly / "Write-WeeklyNote.ps1"),
                 "-DryRun", "-Force", "-Week", "2026-W48"],
                capture_output=True, text=True, timeout=180)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            self.assertIn("=== week 2026-W48", r.stdout)
            self.assertIn("4321", r.stdout)
            self.assertFalse((daily / "Weekly").exists(), "a dry run must not write the note")


if __name__ == "__main__":
    unittest.main()
