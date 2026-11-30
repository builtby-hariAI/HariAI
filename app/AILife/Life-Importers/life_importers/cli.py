# Built by Hari - MIT License
"""Process the Imports drop folder (offline, standard library only).

  python run_importers.py run   [--auto] [--vault PATH] [--days 90] [--json] [--dry-run] [--file NAME]
  python run_importers.py plan  [--vault PATH] [--days 90] [--json]          -> writes state/plans/<id>.json
  python run_importers.py apply --plan ID [--vault PATH] [--json]

run          imports every recognised file now (PC Manager's "Import now" button).
run --auto   what PC Manager does by itself when a file lands: small, unambiguous files are applied (Health and Spotify
             only fill empty fields; bank CSVs with < 500 new rows and a clear sign), anything else gets a plan and
             waits for an OK (status "needs-ok").
plan/apply   dry run that describes the change ("will add N transactions for months X to Y, K new categories"),
             then apply exactly those files if they have not changed since.
Imported files move to Imports/Done/. Unknown or failed files stay put. Progress for big exports: state/progress.json.
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import os
import secrets
import shutil
import sys
import time
import traceback
from collections import defaultdict
from pathlib import Path

from . import bank, health, healthpush, spotify
from .notes import atomic_write, fill_props

ROOT = Path(__file__).resolve().parent.parent
STATE = Path(os.environ.get("LIFE_STATE_DIR") or (ROOT / "state"))
PLANS = STATE / "plans"
DEV = ROOT.parent.parent  # Life-Importers -> AI -> Developer (second drive)
DEFAULT_VAULT = DEV / "{{AI_NAME}}"
SKIP_SUFFIX = (".crdownload", ".part", ".partial", ".tmp", ".download")
AUTO_MAX_ROWS = 500
PLAN_TTL_H = 24


def kind_of(p: Path) -> str:
    n, ext = p.name.lower(), p.suffix.lower()
    if n.startswith("health-push") and n.endswith(".json"):
        return "health-push"
    if (n.startswith("export") and ext in (".zip", ".xml")) or ("health" in n and ("apple" in n or "export" in n)):
        return "apple-health"
    if ext == ".csv":
        return "bank-csv"
    if ext == ".json" and ("streaming" in n or "spotify" in n):
        return "spotify"
    if ext == ".zip" and "spotify" in n:
        return "spotify"
    try:
        with open(p, "rb") as f:
            head = f.read(65536)
    except OSError:
        return "unknown"
    if ext == ".xml" and b"<HealthData" in head:
        return "apple-health"
    if ext == ".json" and (b'"ms_played"' in head or b'"msPlayed"' in head):
        return "spotify"
    return "unknown"


def load_json(p: Path, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def sig(p: Path) -> str:
    st = p.stat()
    return f"{st.st_size}|{int(st.st_mtime)}"


def progress(**kw) -> None:
    try:
        atomic_write(STATE / "progress.json", json.dumps(dict(at=dt.datetime.now().isoformat(timespec="seconds"), **kw)))
    except OSError:
        pass


def move_done(p: Path, done: Path) -> str:
    done.mkdir(parents=True, exist_ok=True)
    stamp = f"{dt.datetime.now():%Y%m%d-%H%M%S}"
    target, i = done / f"{stamp}_{p.name}", 1
    while target.exists():
        target, i = done / f"{stamp}-{i}_{p.name}", i + 1
    shutil.move(str(p), str(target))
    return target.name


def fill_days(vault: Path, per_day: dict, owned: dict, dry: bool, label: str) -> dict:
    """Write in batches: one note at a time under the shared lock, progress saved every 25 notes."""
    days = fields = 0
    order = sorted(per_day)
    for i, day in enumerate(order, 1):
        w = fill_props(vault, day, per_day[day], owned, dry)
        if w:
            days += 1
            fields += len(w)
        if not dry and (i % 25 == 0 or i == len(order)):
            progress(running=True, file=label, done=i, total=len(order))
    return dict(daysFound=len(per_day), daysUpdated=days, fieldsWritten=fields)


def list_files(drop: Path, only: set[str] | None) -> list[Path]:
    out = []
    if drop.is_dir():
        for p in sorted(drop.iterdir()):
            if not p.is_file() or p.name.startswith((".", "~$")) or p.name.lower() == "readme.md" or p.name.lower().endswith(SKIP_SUFFIX):
                continue
            if only is not None and p.name not in only:
                continue
            out.append(p)
    return out


def process(vault: Path, days: int, mode: str, only: set[str] | None = None) -> dict:
    """mode: apply | dry | auto"""
    drop = vault / "00 Inbox" / "Imports"
    since = dt.date.today() - dt.timedelta(days=days - 1)
    STATE.mkdir(parents=True, exist_ok=True)
    owned_path = STATE / "auto-import.json"
    owned_real = load_json(owned_path, {})
    now = time.time()
    results, spot_rows, spot_days = [], [], defaultdict(dict)
    hp_rows, hp_days = [], defaultdict(dict)
    for p in list_files(drop, only):
        r = dict(name=p.name, kind=kind_of(p), status="", message="", sizeKB=round(p.stat().st_size / 1024, 1), sig=sig(p))
        dry = mode == "dry"
        try:
            if now - p.stat().st_mtime < 10:
                r.update(status="waiting", message="Still copying, will import in a moment.")
            elif r["kind"] == "apple-health":
                progress(running=True, file=p.name, done=0, total=0, step="reading")
                per_day = health.parse(p, since)
                c = fill_days(vault, per_day, copy.deepcopy(owned_real) if dry else owned_real, dry, p.name)
                r["counts"] = c
                verb = "would update" if dry else "updated"
                r.update(status="planned" if dry else "done", message=f"Health data for {c['daysFound']} days, {c['daysUpdated']} notes {verb}.")
            elif r["kind"] == "bank-csv":
                trial = bank.import_file(p, vault, dry_run=True)
                r["counts"] = trial
                rng = (f" for {trial['months'][0]} to {trial['months'][-1]}" if len(trial["months"]) > 1 else (f" for {trial['months'][0]}" if trial["months"] else ""))
                cats = f", {len(trial['newCategories'])} new categories" if trial["newCategories"] else ""
                plan_msg = f"Will add {trial['added']} transactions{rng}{cats} ({trial['duplicates']} already there; {trial['sign']})."
                big = trial["added"] >= AUTO_MAX_ROWS or trial["ambiguous"]
                if dry or (mode == "auto" and big):
                    r.update(status="planned" if dry else "needs-ok", message=plan_msg + ("" if dry else " Waiting for your OK." + (" Not sure which sign means spending." if trial["ambiguous"] else "")))
                else:
                    c = bank.import_file(p, vault, dry_run=False)
                    r["counts"] = c
                    r.update(status="done", message=f"{c['added']} new transactions ({c['duplicates']} already there).")
            elif r["kind"] == "spotify":
                for d, v in spotify.parse(p, since).items():  # several files can cover the same day: add up first
                    spot_days[d]["music_minutes"] = spot_days[d].get("music_minutes", 0) + v["music_minutes"]
                spot_rows.append(r)
                r.update(status="planned" if dry else "done")
            elif r["kind"] == "health-push":
                for d, v in healthpush.parse(p).items():  # files come in name order: later pushes override per field
                    if "sleep_hours" in v and "sleep_hours" in hp_days[d]:  # same rule inside one batch: longer night wins
                        v = dict(v, sleep_hours=max(v["sleep_hours"], hp_days[d]["sleep_hours"]))
                    hp_days[d].update(v)
                hp_rows.append(r)
                r.update(status="planned" if dry else "done")
            else:
                r.update(status="unknown", message="Not recognised. Drop an Apple Health export.zip, a bank CSV, Spotify streaming history JSON, or send a push from the phone Shortcut.")
        except Exception as e:  # one bad file never stops the others
            r.update(status="error", message=(str(e) or e.__class__.__name__)[:200])
            traceback.print_exc(file=sys.stderr)
        results.append(r)
    if spot_rows:
        for d in spot_days:
            spot_days[d]["music_minutes"] = min(1440, spot_days[d]["music_minutes"])
        dry = mode == "dry"
        c = fill_days(vault, dict(spot_days), copy.deepcopy(owned_real) if dry else owned_real, dry, "Spotify")
        for r in spot_rows:
            if r["status"] in ("done", "planned"):
                r["counts"] = c
                r["message"] = f"Music for {c['daysFound']} days, {c['daysUpdated']} notes {'would update' if dry else 'updated'}."
    if hp_rows:
        dry = mode == "dry"
        for d, v in hp_days.items():  # a later push can see a shorter night: keep the larger sleep value
            prev = owned_real.get(f"{d}|sleep_hours")
            if "sleep_hours" in v and isinstance(prev, (int, float)) and not isinstance(prev, bool):
                v["sleep_hours"] = max(v["sleep_hours"], prev)
        c = fill_days(vault, dict(hp_days), copy.deepcopy(owned_real) if dry else owned_real, dry, "Phone health")
        for r in hp_rows:
            if r["status"] in ("done", "planned"):
                r["counts"] = c
                r["message"] = f"Phone health for {c['daysFound']} days, {c['daysUpdated']} notes {'would update' if dry else 'updated'}."
    if mode != "dry":
        for r in results:
            if r["status"] == "done":
                try:
                    r["movedTo"] = "Done/" + move_done(drop / r["name"], drop / "Done")
                except OSError as e:
                    r["message"] += f" (could not move it to Done: {e})"
        cut = (dt.date.today() - dt.timedelta(days=400)).isoformat()
        atomic_write(owned_path, json.dumps({k: v for k, v in owned_real.items() if k[:10] >= cut}, indent=0, sort_keys=True))
        progress(running=False)
    return dict(results=results)


def new_plan(results: list[dict]) -> dict | None:
    items = [r for r in results if r["status"] in ("planned", "needs-ok")]
    if not items:
        return None
    PLANS.mkdir(parents=True, exist_ok=True)
    want = sorted((r["name"], r["sig"]) for r in items)
    for old in PLANS.glob("*.json"):  # same files as an open plan: keep its id so a page showing it stays valid
        op = load_json(old, None)
        if op and sorted((f["name"], f["sig"]) for f in op.get("files", [])) == want and dt.datetime.fromisoformat(op["expires"]) > dt.datetime.now():
            return op
    for old in PLANS.glob("*.json"):  # one open plan at a time; old ones expire
        old.unlink(missing_ok=True)
    pid = secrets.token_hex(6)
    rows = sum((r.get("counts") or {}).get("added", 0) for r in items if r["kind"] == "bank-csv")
    months = sorted({m for r in items for m in (r.get("counts") or {}).get("months", [])})
    cats = sorted({c for r in items for c in (r.get("counts") or {}).get("newCategories", [])})
    days = sum((r.get("counts") or {}).get("daysUpdated", 0) for r in items if r["kind"] != "bank-csv")
    bits = []
    if rows or any(r["kind"] == "bank-csv" for r in items):
        bits.append(f"add {rows} transactions" + (f" for months {months[0]} to {months[-1]}" if len(months) > 1 else (f" for {months[0]}" if months else "")) + (f", {len(cats)} new categories" if cats else ""))
    if days:
        bits.append(f"fill in {days} daily notes")
    plan = dict(id=pid, created=dt.datetime.now().isoformat(timespec="seconds"),
                expires=(dt.datetime.now() + dt.timedelta(hours=PLAN_TTL_H)).isoformat(timespec="seconds"),
                summary=("Will " + " and ".join(bits) + ".") if bits else "Nothing new to add.",
                transactions=rows, months=months, newCategories=cats, notes=days,
                files=[dict(name=r["name"], kind=r["kind"], sig=r["sig"], message=r["message"]) for r in items])
    atomic_write(PLANS / f"{pid}.json", json.dumps(plan, indent=1))
    return plan


def prune_plans(vault: Path) -> None:
    """Drop plans whose files were imported (or changed) some other way."""
    drop = vault / "00 Inbox" / "Imports"
    for pf in PLANS.glob("*.json") if PLANS.is_dir() else []:
        plan = load_json(pf, None)
        if not plan or any(not (drop / f["name"]).is_file() or sig(drop / f["name"]) != f["sig"] for f in plan.get("files", [])):
            pf.unlink(missing_ok=True)


def finish(out: dict, write_state: bool) -> dict:
    if write_state:
        atomic_write(STATE / "last-run.json", json.dumps(out, indent=1))
        if out.get("files"):
            hist = STATE / "runs.jsonl"
            lines = hist.read_text(encoding="utf-8").splitlines()[-199:] if hist.exists() else []
            lines.append(json.dumps(out))
            atomic_write(hist, "\n".join(lines) + "\n")
    return out


def summarize(results: list[dict]) -> str:
    if not results:
        return "Nothing to import."
    done = sum(1 for r in results if r["status"] == "done")
    wait = sum(1 for r in results if r["status"] == "needs-ok")
    s = f"{done} of {len(results)} files imported."
    return s + (f" {wait} waiting for your OK." if wait else "")


def cmd_run(a) -> dict:
    mode = "dry" if a.dry_run else ("auto" if a.auto else "apply")
    res = process(a.vault, a.days, mode, {a.file} if a.file else None)["results"]
    if mode != "dry":
        prune_plans(a.vault)
    plan = new_plan(res) if mode == "auto" else None
    ok = all(r["status"] in ("done", "waiting", "unknown", "needs-ok", "planned") for r in res)
    out = dict(ok=ok, cmd="run", mode=mode, at=dt.datetime.now().isoformat(timespec="seconds"), summary=summarize(res), files=res, plan=plan)
    return finish(out, mode != "dry")


def cmd_plan(a) -> dict:
    res = process(a.vault, a.days, "dry")["results"]
    plan = new_plan(res)
    return dict(ok=True, cmd="plan", at=dt.datetime.now().isoformat(timespec="seconds"), summary=plan["summary"] if plan else "Nothing to import.", plan=plan, files=res)


def cmd_apply(a) -> dict:
    pf = PLANS / f"{a.plan}.json"
    plan = load_json(pf, None) if a.plan.isalnum() else None
    if not plan:
        return dict(ok=False, cmd="apply", summary="That plan is gone. Make a new one.", files=[])
    if dt.datetime.fromisoformat(plan["expires"]) < dt.datetime.now():
        pf.unlink(missing_ok=True)
        return dict(ok=False, cmd="apply", summary="That plan expired. Make a new one.", files=[])
    drop = a.vault / "00 Inbox" / "Imports"
    names = set()
    for f in plan["files"]:
        p = drop / f["name"]
        if not p.is_file() or sig(p) != f["sig"]:
            return dict(ok=False, cmd="apply", summary=f"{f['name']} changed since the plan. Make a new one.", files=[])
        names.add(f["name"])
    res = process(a.vault, a.days, "apply", names)["results"]
    pf.unlink(missing_ok=True)
    out = dict(ok=all(r["status"] in ("done", "waiting") for r in res), cmd="apply", planId=a.plan, at=dt.datetime.now().isoformat(timespec="seconds"), summary=summarize(res), files=res)
    return finish(out, True)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="run_importers.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("run", "plan", "apply"):
        s = sub.add_parser(name)
        s.add_argument("--vault", type=Path, default=DEFAULT_VAULT)
        s.add_argument("--days", type=int, default=90, help="only fill daily notes for the last N days (default 90)")
        s.add_argument("--json", action="store_true", help="print one JSON line (for PC Manager)")
        if name == "run":
            s.add_argument("--auto", action="store_true")
            s.add_argument("--dry-run", action="store_true")
            s.add_argument("--file")
        if name == "apply":
            s.add_argument("--plan", required=True)
    a = ap.parse_args(argv)
    a.days = max(1, min(3650, a.days))
    out = {"run": cmd_run, "plan": cmd_plan, "apply": cmd_apply}[a.cmd](a)
    if a.json:
        print(json.dumps(out, separators=(",", ":")))
    else:
        print(out["summary"])
        for f in out.get("files", []):
            print(f"  {f['status']:8} {f['kind']:13} {f['name']}: {f['message']}")
    return 0 if out["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
