# Built by Hari - MIT License
import datetime as dt
import tempfile
import unittest
import zipfile
from pathlib import Path

import _common  # noqa: F401
from life_importers import health

STEP = "HKQuantityTypeIdentifierStepCount"
SLEEP = "HKCategoryTypeIdentifierSleepAnalysis"
MASS = "HKQuantityTypeIdentifierBodyMass"
ASLEEP = "HKCategoryValueSleepAnalysisAsleepCore"


def rec(typ, start, end, value, source="Fake Phone", unit=""):
    return (f'<Record type="{typ}" sourceName="{source}" unit="{unit}" startDate="{start}" endDate="{end}" value="{value}">'
            '<MetadataEntry key="x" value="y"/></Record>')


EXPORT = "\n".join([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<HealthData locale="en_US">',
    # steps: the phone and the watch both count; the larger single source wins (no double counting)
    rec(STEP, "2026-11-01 08:00:00 -0600", "2026-11-01 08:10:00 -0600", 1000),
    rec(STEP, "2026-11-01 09:00:00 -0600", "2026-11-01 09:10:00 -0600", 2500),
    rec(STEP, "2026-11-01 08:00:00 -0600", "2026-11-01 08:10:00 -0600", 3000, source="Fake Watch"),
    # sleep: two overlapping blocks (22:00-02:00 and 01:00-06:00) merge to 8 h, counted on the wake-up day
    rec(SLEEP, "2026-11-01 22:00:00 -0600", "2026-11-02 02:00:00 -0600", ASLEEP),
    rec(SLEEP, "2026-11-02 01:00:00 -0600", "2026-11-02 06:00:00 -0600", ASLEEP),
    rec(SLEEP, "2026-11-02 03:00:00 -0600", "2026-11-02 04:00:00 -0600", "HKCategoryValueSleepAnalysisInBed"),
    # weight: kg converted, last reading of the day wins
    rec(MASS, "2026-11-03 07:00:00 -0600", "2026-11-03 07:00:00 -0600", 80, unit="kg"),
    rec(MASS, "2026-11-03 20:00:00 -0600", "2026-11-03 20:00:00 -0600", 81, unit="kg"),
    # before the cut-off: ignored
    rec(STEP, "2026-09-01 08:00:00 -0600", "2026-09-01 08:10:00 -0600", 9999),
    '<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" startDate="2026-11-04 07:00:00 -0600" endDate="2026-11-04 07:30:00 -0600"/>',
    '<Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="0.5" durationUnit="hr" startDate="2026-11-04 18:00:00 -0600" endDate="2026-11-04 18:30:00 -0600"/>',
    "</HealthData>",
])
SINCE = dt.date(2026, 10, 1)


class HealthTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.dir = Path(self._td.name)

    def tearDown(self):
        self._td.cleanup()

    def check(self, out):
        self.assertEqual(out["2026-11-01"]["steps"], 3500)  # phone 1000+2500 beats watch 3000
        self.assertEqual(out["2026-11-02"]["sleep_hours"], 8.0)  # merged overlap, in-bed ignored
        self.assertNotIn("sleep_hours", out["2026-11-01"])
        self.assertAlmostEqual(out["2026-11-03"]["weight_lb"], round(81 * 2.2046226218, 1))
        self.assertEqual(out["2026-11-04"]["workout_minutes"], 60)
        self.assertEqual(out["2026-11-04"]["workout"], "run, strength")
        self.assertNotIn("2026-09-01", out)

    def test_xml(self):
        p = self.dir / "export.xml"
        p.write_text(EXPORT, encoding="utf-8")
        self.check(health.parse(p, SINCE))

    def test_zip(self):
        p = self.dir / "export.zip"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("apple_health_export/export.xml", EXPORT)
        self.check(health.parse(p, SINCE))

    def test_zip_without_export_xml(self):
        p = self.dir / "export.zip"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("readme.txt", "nothing here")
        with self.assertRaises(ValueError):
            health.parse(p, SINCE)

    def test_workout_names(self):
        self.assertEqual(health._workout_name("HKWorkoutActivityTypeRunning"), "run")
        self.assertEqual(health._workout_name("HKWorkoutActivityTypeTableTennis"), "table tennis")
        self.assertEqual(health._workout_name(""), "workout")


if __name__ == "__main__":
    unittest.main()
