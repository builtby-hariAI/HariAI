# Built by Hari - MIT License
import datetime as dt
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

import _common  # noqa: F401
from life_importers import spotify


def local_day(iso):
    return dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone().date().isoformat()


EXTENDED = [
    {"ts": "2026-11-10T12:00:00Z", "ms_played": 180000, "master_metadata_track_name": "Fake Song A"},
    {"ts": "2026-11-10T12:10:00Z", "ms_played": 120000, "master_metadata_track_name": "Fake Song B"},
    {"ts": "2026-11-10T13:00:00Z", "ms_played": 90000, "master_metadata_track_name": None, "episode_name": "Fake Episode"},
    {"ts": "2026-11-11T12:00:00Z", "ms_played": 30000, "master_metadata_track_name": "Fake Song C"},  # under a minute: dropped
    {"ts": "garbage", "ms_played": 100000, "master_metadata_track_name": "Fake Song D"},
]
OLD = [
    {"endTime": "2026-11-12 12:00", "artistName": "Fake Artist", "trackName": "Fake Song", "msPlayed": 600000},
    {"endTime": "2026-11-12 12:30", "artistName": "Fake Artist", "trackName": "Fake Song", "msPlayed": 0},
]
SINCE = dt.date(2026, 11, 1)


class SpotifyTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.dir = Path(self._td.name)

    def tearDown(self):
        self._td.cleanup()

    def test_extended_history(self):
        p = self.dir / "Streaming_History_Audio_2026_0.json"
        p.write_text(json.dumps(EXTENDED), encoding="utf-8")
        out = spotify.parse(p, SINCE)
        self.assertEqual(out, {local_day("2026-11-10T12:00:00Z"): {"music_minutes": 5}})

    def test_old_account_format(self):
        p = self.dir / "StreamingHistory_music_0.json"
        p.write_text(json.dumps(OLD), encoding="utf-8")
        out = spotify.parse(p, SINCE)
        self.assertEqual(list(out.values()), [{"music_minutes": 10}])

    def test_zip_skips_video_files(self):
        p = self.dir / "my_spotify_data.zip"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("Spotify Extended Streaming History/Streaming_History_Audio_2026_0.json", json.dumps(EXTENDED))
            z.writestr("Spotify Extended Streaming History/Streaming_History_Video_2026.json", json.dumps(EXTENDED))
        out = spotify.parse(p, SINCE)
        self.assertEqual(sum(v["music_minutes"] for v in out.values()), 5)

    def test_since_filters_old_days(self):
        p = self.dir / "Streaming_History_Audio_2026_0.json"
        p.write_text(json.dumps(EXTENDED), encoding="utf-8")
        self.assertEqual(spotify.parse(p, dt.date(2026, 12, 1)), {})

    def test_not_a_spotify_file(self):
        p = self.dir / "streaming.json"
        p.write_text(json.dumps({"hello": "world"}), encoding="utf-8")
        with self.assertRaises(ValueError):
            spotify.parse(p, SINCE)


if __name__ == "__main__":
    unittest.main()
