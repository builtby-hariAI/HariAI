# Built by Hari - MIT License
"""Set the Ollama desktop app's own settings (Ollama must be stopped): models folder, this PC only, cloud and web search off.
Backs up db.sqlite first. Usage: python -I ollama-settings.py <models_dir> <backup_dir>"""
import datetime
import os
import shutil
import sqlite3
import sys

models, bdir = sys.argv[1], sys.argv[2]
db = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Ollama", "db.sqlite")
if not os.path.exists(db):
    print("Ollama settings db not found yet (open the Ollama app once, then run the installer again).")
    sys.exit(0)
os.makedirs(bdir, exist_ok=True)
shutil.copy2(db, os.path.join(bdir, "ollama-db-" + datetime.datetime.now().strftime("%Y%m%d_%H%M%S") + ".sqlite"))
con = sqlite3.connect(db)
cols = {r[1] for r in con.execute("pragma table_info(settings)")}
want = {"models": models, "expose": 0, "airplane_mode": 1, "websearch_enabled": 0}
sets = {k: v for k, v in want.items() if k in cols}
if sets:
    con.execute("update settings set " + ", ".join(f"{k}=?" for k in sets) + " where id=1", tuple(sets.values()))
    con.commit()
con.close()
print("Ollama settings:", ", ".join(f"{k}={v}" for k, v in sets.items()) or "no known columns (newer Ollama), left as is")
