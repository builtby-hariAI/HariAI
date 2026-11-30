# Built by Hari - MIT License
"""Phone health pushes (offline, standard library only).

The iPhone Shortcut posts daily numbers to the phone server, which writes one small file per push:
  {"kind":"hg-health-push","v":1,"date":"2026-11-30","steps":8421,"sleep_hours":7.4,"weight_lb":180.2,"receivedAt":"..."}
steps, sleep_hours and weight_lb are each optional.
"""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path


def _num(v, lo, hi, name):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v:
        raise ValueError(f"{name} is not a number")
    if not lo <= v <= hi:
        raise ValueError(f"{name} {v} is out of range")
    return v


def parse(path: Path) -> dict:
    """Return {date: {steps?, sleep_hours?, weight_lb?}}. Raises ValueError for anything unexpected."""
    try:
        d = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise ValueError(f"Cannot read health push: {e}")
    if not isinstance(d, dict) or d.get("kind") != "hg-health-push":
        raise ValueError("Not a health push file")
    if d.get("v") != 1 or isinstance(d.get("v"), bool):
        raise ValueError("Unsupported health push version")
    try:
        date = dt.date.fromisoformat(str(d.get("date")))
    except ValueError:
        raise ValueError("Bad date in health push")
    if len(str(d["date"])) != 10:
        raise ValueError("Bad date in health push")
    vals = {}
    if d.get("steps") is not None:
        s = _num(d["steps"], 0, 200000, "steps")
        if int(s) != s:
            raise ValueError("steps must be a whole number")
        vals["steps"] = int(s)
    if d.get("sleep_hours") is not None:
        vals["sleep_hours"] = float(_num(d["sleep_hours"], 0, 24, "sleep_hours"))
    if d.get("weight_lb") is not None:
        vals["weight_lb"] = float(_num(d["weight_lb"], 50, 700, "weight_lb"))
    if not vals:
        raise ValueError("Health push has no values")
    return {date.isoformat(): vals}
