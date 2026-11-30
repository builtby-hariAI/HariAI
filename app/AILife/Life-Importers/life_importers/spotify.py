# Built by Hari - MIT License
"""Spotify streaming history -> minutes of music per day.

Reads the Extended streaming history (Streaming_History_Audio_*.json, fields ts + ms_played) and the older account
data format (StreamingHistory_music_*.json, fields endTime + msPlayed), loose or inside the zip Spotify sends.
Only music tracks count (podcast episodes and audiobooks are skipped). Times are UTC and converted to this PC's
local day. Only the per-day total is kept; no track or artist names are written anywhere.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import zipfile
from collections import defaultdict
from pathlib import Path

NAME_RE = re.compile(r"(streaming_history_audio|streaminghistory_music|streaminghistory\d|streaming_history)[^/\\]*\.json$", re.I)


def _entries(path: Path):
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if NAME_RE.search(n) and "video" not in n.lower() and "podcast" not in n.lower()]
            if not names:
                raise ValueError("no streaming history JSON inside the zip")
            for n in names:
                with z.open(n) as f:
                    yield from json.load(f)
    else:
        with open(path, encoding="utf-8-sig") as f:
            data = json.load(f)
        if not isinstance(data, list):
            raise ValueError("not a Spotify streaming history file")
        yield from data


def parse(path: Path, since: dt.date) -> dict[str, dict]:
    ms = defaultdict(int)
    seen = 0
    for e in _entries(path):
        if not isinstance(e, dict):
            continue
        if "ts" in e:  # extended history
            if e.get("episode_name") or e.get("audiobook_title") or not e.get("master_metadata_track_name"):
                continue
            t, played = e.get("ts"), e.get("ms_played")
            try:
                when = dt.datetime.fromisoformat(str(t).replace("Z", "+00:00"))
            except ValueError:
                continue
        elif "endTime" in e:  # account data
            t, played = e.get("endTime"), e.get("msPlayed")
            try:
                when = dt.datetime.strptime(str(t), "%Y-%m-%d %H:%M").replace(tzinfo=dt.timezone.utc)
            except ValueError:
                continue
        else:
            continue
        seen += 1
        if not isinstance(played, (int, float)) or played <= 0:
            continue
        day = when.astimezone().date()
        if day >= since:
            ms[day.isoformat()] += int(played)
    if seen == 0:
        raise ValueError("no plays found (is this a Spotify streaming history file?)")
    return {d: {"music_minutes": min(1440, int(round(v / 60000)))} for d, v in ms.items() if v >= 60000}
