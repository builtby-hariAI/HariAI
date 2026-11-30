# Built by Hari - MIT License
"""Apple Health export (iPhone: Health > profile picture > Export All Health Data -> export.zip).

Stream-parses export.xml with iterparse (exports can be several GB) and returns per-day values:
steps (largest single-source total, so iPhone + Watch are not double counted), sleep_hours (asleep time, overlapping
samples merged, counted on the day you woke up), weight_lb (last reading of the day, kg converted), workout and
workout_minutes (Workout elements). Nothing else from the export is read or copied.
"""
from __future__ import annotations

import datetime as dt
import re
import zipfile
from collections import defaultdict
from pathlib import Path
from xml.etree.ElementTree import iterparse

ASLEEP = {
    "HKCategoryValueSleepAnalysisAsleep",
    "HKCategoryValueSleepAnalysisAsleepUnspecified",
    "HKCategoryValueSleepAnalysisAsleepCore",
    "HKCategoryValueSleepAnalysisAsleepDeep",
    "HKCategoryValueSleepAnalysisAsleepREM",
}
WORKOUT_NAMES = {
    "TraditionalStrengthTraining": "strength", "FunctionalStrengthTraining": "strength", "CoreTraining": "core",
    "Running": "run", "Walking": "walk", "Cycling": "bike", "Swimming": "swim", "Hiking": "hike",
    "HighIntensityIntervalTraining": "hiit", "Yoga": "yoga", "Elliptical": "elliptical", "Rowing": "rowing",
    "StairClimbing": "stairs", "Basketball": "basketball", "Soccer": "soccer", "Tennis": "tennis",
    "MixedCardio": "cardio", "Flexibility": "stretching", "Cooldown": "cooldown", "Boxing": "boxing",
}


def _ts(s: str) -> dt.datetime | None:
    # "2026-11-01 07:12:03 -0600" (local wall time of the phone + offset)
    try:
        return dt.datetime.strptime(s, "%Y-%m-%d %H:%M:%S %z")
    except (TypeError, ValueError):
        return None


def _workout_name(t: str) -> str:
    t = (t or "").replace("HKWorkoutActivityType", "")
    if t in WORKOUT_NAMES:
        return WORKOUT_NAMES[t]
    return re.sub(r"(?<!^)(?=[A-Z])", " ", t).lower() or "workout"


def _open_xml(path: Path):
    if path.suffix.lower() == ".zip":
        z = zipfile.ZipFile(path)
        names = [n for n in z.namelist() if n.lower().endswith("/export.xml") or n.lower() == "export.xml"]
        if not names:
            z.close()
            raise ValueError("no export.xml inside the zip (is this an Apple Health export?)")
        return z, z.open(sorted(names, key=len)[0])
    return None, open(path, "rb")


def parse(path: Path, since: dt.date) -> dict[str, dict]:
    steps = defaultdict(lambda: defaultdict(float))  # day -> source -> steps
    sleep = defaultdict(list)  # wake day -> [(start, end)]
    weight = {}  # day -> (time, lb)
    wmins = defaultdict(float)
    wnames = defaultdict(list)
    z, f = _open_xml(path)
    try:
        depth = 0
        root = None
        for ev, el in iterparse(f, events=("start", "end")):
            if ev == "start":
                if root is None:
                    root = el
                depth += 1
                continue
            depth -= 1
            if depth != 1:  # only direct children of <HealthData>
                continue
            tag = el.tag
            if tag == "Record":
                typ = el.get("type", "")
                if typ in ("HKQuantityTypeIdentifierStepCount", "HKCategoryTypeIdentifierSleepAnalysis", "HKQuantityTypeIdentifierBodyMass"):
                    s, e = _ts(el.get("startDate")), _ts(el.get("endDate"))
                    if s and e:
                        if typ == "HKQuantityTypeIdentifierStepCount":
                            if s.date() >= since:
                                try:
                                    steps[s.date().isoformat()][el.get("sourceName", "?")] += float(el.get("value", "0"))
                                except ValueError:
                                    pass
                        elif typ == "HKCategoryTypeIdentifierSleepAnalysis":
                            if el.get("value") in ASLEEP and e.date() >= since and e > s:
                                sleep[e.date().isoformat()].append((s, e))
                        else:
                            if s.date() >= since:
                                try:
                                    v = float(el.get("value", ""))
                                except ValueError:
                                    v = None
                                if v:
                                    unit = (el.get("unit") or "lb").lower()
                                    lb = v * 2.2046226218 if unit == "kg" else (v / 453.59237 if unit == "g" else v)
                                    k = s.date().isoformat()
                                    if k not in weight or s >= weight[k][0]:
                                        weight[k] = (s, lb)
            elif tag == "Workout":
                s = _ts(el.get("startDate"))
                if s and s.date() >= since:
                    try:
                        d = float(el.get("duration", "0"))
                    except ValueError:
                        d = 0.0
                    u = (el.get("durationUnit") or "min").lower()
                    mins = d / 60 if u.startswith("s") else (d * 60 if u.startswith("h") else d)
                    k = s.date().isoformat()
                    wmins[k] += mins
                    n = _workout_name(el.get("workoutActivityType", ""))
                    if n not in wnames[k]:
                        wnames[k].append(n)
            if root is not None:
                root.clear()
    finally:
        f.close()
        if z:
            z.close()

    out: dict[str, dict] = defaultdict(dict)
    for day, by_src in steps.items():
        out[day]["steps"] = int(round(max(by_src.values())))
    for day, iv in sleep.items():
        iv.sort()
        total, cs, ce = 0.0, None, None
        for s, e in iv:
            if cs is None:
                cs, ce = s, e
            elif s <= ce:
                ce = max(ce, e)
            else:
                total += (ce - cs).total_seconds()
                cs, ce = s, e
        if cs is not None:
            total += (ce - cs).total_seconds()
        h = round(total / 3600, 1)
        if 0 < h <= 24:
            out[day]["sleep_hours"] = h
    for day, (_, lb) in weight.items():
        out[day]["weight_lb"] = round(lb, 1)
    for day, m in wmins.items():
        if m >= 1:
            out[day]["workout_minutes"] = min(1440, int(round(m)))
            out[day]["workout"] = ", ".join(wnames[day])[:80]
    return dict(out)
