# Built by Hari - MIT License
"""Repo-wide rules: config.example.json is valid and local-only, nothing binds beyond 127.0.0.1 (except the one
documented phone-server), every source file carries the Built by Hari header."""
import json
import re
import subprocess
import unittest
from pathlib import Path

from _common import REPO

HEADER = "Built by Hari - MIT License"
SOURCE_EXT = {".ps1", ".py", ".js", ".html", ".cmd", ".vbs", ".toml"}
LOCAL = {"127.0.0.1", "localhost"}


def tracked():
    try:
        out = subprocess.run(["git", "-C", str(REPO), "ls-files", "-z"], capture_output=True, check=True).stdout
        return [REPO / p for p in out.decode("utf-8").split("\0") if p]
    except (OSError, subprocess.CalledProcessError):
        return [p for p in REPO.rglob("*") if p.is_file() and ".git" not in p.parts]


def strings(node):
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for v in node.values():
            yield from strings(v)
    elif isinstance(node, list):
        for v in node:
            yield from strings(v)


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.cfg = json.loads((REPO / "config.example.json").read_text(encoding="utf-8"))

    def test_valid_json_with_expected_sections(self):
        for key in ("ownerName", "aiName", "ollama", "models", "comfyui", "voice"):
            self.assertIn(key, self.cfg)

    def test_every_address_is_local(self):
        found = 0
        for s in strings(self.cfg):
            for m in re.finditer(r"(https?)://([^\s:/<>]+)", s):
                found += 1
                self.assertEqual(m.group(1), "http", s)
                self.assertIn(m.group(2), LOCAL, s)
            for ip in re.findall(r"\d{1,3}(?:\.\d{1,3}){3}", s):
                self.assertEqual(ip, "127.0.0.1", s)
        self.assertGreaterEqual(found, 2)

    def test_no_secrets_slots(self):
        text = json.dumps(self.cfg).lower()
        for word in ("password", "apikey", "api_key", "token", "secret"):
            self.assertNotIn(word, text)


class BindRules(unittest.TestCase):
    ANY = re.compile(r"0\.0\.0\.0|INADDR_ANY|Prefixes\.Add\(\"http://\+|Prefixes\.Add\('http://\+|host\s*=\s*[\"']::[\"']|--listen\s+0")
    ALLOWED = {"health-shortcut/app/phone/phone-server.ps1"}  # the phone companion: LAN only, private network, paired phones

    def test_nothing_binds_all_interfaces(self):
        bad = []
        for p in tracked():
            rel = p.relative_to(REPO).as_posix()
            if p.suffix.lower() not in SOURCE_EXT or rel.startswith("tests/") or rel in self.ALLOWED:
                continue
            if self.ANY.search(p.read_text(encoding="utf-8", errors="replace")):
                bad.append(rel)
        self.assertEqual(bad, [])

    def test_phone_server_is_the_only_lan_listener_and_gates_on_lan(self):
        text = (REPO / "health-shortcut/app/phone/phone-server.ps1").read_text(encoding="utf-8-sig")
        self.assertIn("Test-LanAddress", text)
        self.assertIn("privateOk", text)


class HeaderTests(unittest.TestCase):
    def test_every_source_file_has_the_header(self):
        missing = []
        for p in tracked():
            if p.suffix.lower() in SOURCE_EXT and HEADER not in p.read_text(encoding="utf-8-sig", errors="replace")[:400]:
                missing.append(p.relative_to(REPO).as_posix())
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
