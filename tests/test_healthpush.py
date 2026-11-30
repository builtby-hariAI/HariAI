# Built by Hari - MIT License
import json
import tempfile
import unittest
from pathlib import Path

import _common  # noqa: F401  (must come first)
from life_importers import healthpush


def push(**kw):
    d = {"kind": "hg-health-push", "v": 1, "date": "2026-11-30", "steps": 8421, "sleep_hours": 7.4, "weight_lb": 180.2}
    d.update(kw)
    return {k: v for k, v in d.items() if v is not None}


class HealthPushTests(unittest.TestCase):
    def parse(self, data):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "health-push-20261130-210000.json"
            p.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")
            return healthpush.parse(p)

    def test_full_push(self):
        self.assertEqual(self.parse(push()), {"2026-11-30": {"steps": 8421, "sleep_hours": 7.4, "weight_lb": 180.2}})

    def test_every_field_is_optional_but_one_is_needed(self):
        self.assertEqual(self.parse(push(sleep_hours=None, weight_lb=None)), {"2026-11-30": {"steps": 8421}})
        with self.assertRaises(ValueError):
            self.parse(push(steps=None, sleep_hours=None, weight_lb=None))

    def test_bom_is_accepted(self):
        self.assertIn("2026-11-30", self.parse("﻿" + json.dumps(push())))

    def test_rejects_wrong_kind_version_and_junk(self):
        for bad in (push(kind="something-else"), push(v=2), push(v=True), "not json", "[]"):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.parse(bad)

    def test_rejects_bad_dates(self):
        for d in ("2026-13-40", "20261130", "2026-11-30T10:00", "", 5):
            with self.assertRaises(ValueError, msg=str(d)):
                self.parse(push(date=d))

    def test_rejects_out_of_range_and_non_numbers(self):
        for kw in ({"steps": -1}, {"steps": 200001}, {"steps": 12.5}, {"steps": "8421"}, {"steps": True},
                   {"sleep_hours": 25}, {"weight_lb": 10}, {"weight_lb": 701}):
            with self.assertRaises(ValueError, msg=str(kw)):
                self.parse(push(**kw))

    def test_missing_file(self):
        with self.assertRaises(ValueError):
            healthpush.parse(Path(tempfile.gettempdir()) / "definitely-not-here-hariai.json")


if __name__ == "__main__":
    unittest.main()
