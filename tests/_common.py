# Built by Hari - MIT License
"""Shared test setup: puts the importers on sys.path and keeps every write inside a throw-away folder.

The importers read LIFE_STATE_DIR and LIFE_BACKUP_ROOT when they are imported, so this module must be imported first.
All data in the tests is made up (no real notes, bank lines or health numbers).
"""
import atexit
import os
import shutil
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
IMPORTERS = REPO / "app" / "AILife" / "Life-Importers"

_SANDBOX = Path(tempfile.mkdtemp(prefix="hariai-tests-"))
atexit.register(shutil.rmtree, _SANDBOX, ignore_errors=True)
os.environ["LIFE_STATE_DIR"] = str(_SANDBOX / "state")
os.environ["LIFE_BACKUP_ROOT"] = str(_SANDBOX / "backups")

if str(IMPORTERS) not in sys.path:
    sys.path.insert(0, str(IMPORTERS))


def make_vault(parent: Path) -> Path:
    """An empty vault with the folders the importers expect."""
    vault = parent / "vault"
    (vault / "00 Inbox" / "Imports").mkdir(parents=True)
    (vault / "05 Daily").mkdir(parents=True)
    (vault / "02 Areas" / "Money").mkdir(parents=True)
    return vault
