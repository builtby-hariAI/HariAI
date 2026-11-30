# Built by Hari - MIT License
"""Daily notes: YAML front matter read/merge that keeps every untouched line and the note body byte-identical.

Same rules as the PC Manager helper (life-server-snippet.ps1): simple values only (numbers, text, true/false, short lists),
atomic writes (temp file + os.replace), UTF-8 without BOM, and one named mutex (Local\\HarisGiftLifeWrite) shared with
the helper so the two never write a note at the same time.
"""
from __future__ import annotations

import contextlib
import ctypes
import datetime as dt
import os
import re
import tempfile
from pathlib import Path

MUTEX_NAME = "Local\\HarisGiftLifeWrite"
KEY_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*:(.*)$")
PLAIN_RE = re.compile(r"^[A-Za-z][A-Za-z0-9 ,.()!?'/&+=-]*$")


@contextlib.contextmanager
def life_lock(timeout_ms: int = 15000):
    """Named Win32 mutex shared with the helper. Falls back to no lock off Windows."""
    if os.name != "nt":
        yield
        return
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateMutexW.restype = ctypes.c_void_p
    k32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    k32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    k32.ReleaseMutex.argtypes = [ctypes.c_void_p]
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k32.CreateMutexW(None, 0, MUTEX_NAME)
    if not h:
        yield
        return
    r = k32.WaitForSingleObject(h, timeout_ms)
    if r not in (0, 0x80):  # WAIT_OBJECT_0 or WAIT_ABANDONED
        k32.CloseHandle(h)
        raise TimeoutError("life data is busy")
    try:
        yield
    finally:
        k32.ReleaseMutex(h)
        k32.CloseHandle(h)


_DEV = Path(__file__).resolve().parents[3]  # life_importers -> Life-Importers -> AI -> Developer (second drive)
BACKUP_ROOT = Path(os.environ.get("LIFE_BACKUP_ROOT") or (_DEV / "Start Here" / "app" / "backups" / "life"))
BACKUP_KEEP = 40


def _recycle(p: Path) -> None:
    """Send a file to the Recycle Bin (SHFileOperation), never a permanent delete."""
    if os.name != "nt":
        raise OSError("the Recycle Bin is Windows only; old backups are kept")
    from ctypes import wintypes

    class _FileOp(ctypes.Structure):
        _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT),
                    ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR),
                    ("fFlags", ctypes.c_ushort), ("aborted", wintypes.BOOL),
                    ("maps", ctypes.c_void_p), ("title", wintypes.LPCWSTR)]

    op = _FileOp()
    op.wFunc = 3  # FO_DELETE
    op.pFrom = str(p) + "\0\0"
    op.fFlags = 0x0040 | 0x0010 | 0x0004 | 0x0400  # ALLOWUNDO, NOCONFIRMATION, SILENT, NOERRORUI
    if ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op)) != 0:
        raise OSError("could not send to Recycle Bin: %s" % p)


def backup_file(path: Path) -> None:
    """Rolling backup (same place and rule as the helper): app/backups/life/<file name>/<time><ext>, newest 40 kept."""
    if not path.is_file():
        return
    d = BACKUP_ROOT / path.name
    try:
        d.mkdir(parents=True, exist_ok=True)
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]
        with open(path, "rb") as src, open(d / f"{stamp}{path.suffix}", "wb") as dst:
            dst.write(src.read())
        old = sorted(p for p in d.iterdir() if p.is_file())
        for p in old[:-BACKUP_KEEP]:
            _recycle(p)
    except OSError:
        pass


def atomic_write(path: Path, text: str, backup: bool = False) -> None:
    if backup:
        backup_file(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


# ---------- front matter ----------
def split_note(text: str) -> dict:
    bom = ""
    if text.startswith("﻿"):
        bom, text = "﻿", text[1:]
    nl = "\r\n" if "\r\n" in text else "\n"
    m = re.match(r"---[ \t]*\r?\n", text)
    if m:
        rest = text[m.end():]
        c = re.search(r"(?m)^---[ \t]*(\r?\n|\Z)", rest)
        if c:
            return dict(bom=bom, has=True, open=m.group(0), fm=rest[: c.start()], close=c.group(0), body=rest[c.end():], nl=nl)
    return dict(bom=bom, has=False, open="---" + nl, fm="", close="---" + nl, body=text, nl=nl)


def fm_lines(fm: str) -> list[str]:
    if not fm:
        return []
    parts = re.split(r"\r?\n", fm)
    if parts and parts[-1] == "":
        parts.pop()
    return parts


def fm_entries(lines: list[str]) -> list[dict]:
    out, cur = [], None
    for i, line in enumerate(lines):
        m = KEY_RE.match(line)
        if m:
            cur = dict(key=m.group(1), start=i, end=i, inline=m.group(2))
            out.append(cur)
        elif cur and (re.match(r"^[ \t]+\S", line) or re.match(r"^-([ \t]|$)", line)):
            cur["end"] = i
        elif line.strip():
            cur = None
    return out


def parse_scalar(s: str):
    s = s.strip()
    if s in ("", "~", "null"):
        return None
    if s.startswith('"') and s.rfind('"') > 0:
        inner = s[1 : s.rfind('"')]
        def un(m):
            g = m.group(1)
            if len(g) == 5:
                return chr(int(g[1:], 16))
            return {"n": "\n", "t": "\t"}.get(g, g)
        return re.sub(r"\\(u[0-9a-fA-F]{4}|.)", un, inner)
    if s.startswith("'") and s.rfind("'") > 0:
        return s[1 : s.rfind("'")].replace("''", "'")
    s = re.sub(r"\s+#.*$", "", s).strip()
    if s in ("true", "True"):
        return True
    if s in ("false", "False"):
        return False
    if re.fullmatch(r"-?\d{1,9}", s):
        return int(s)
    if re.fullmatch(r"-?\d+\.\d+", s):
        return float(s)
    return s


def entry_value(lines: list[str], e: dict):
    inl = e["inline"].strip()
    if inl.startswith("["):
        end = inl.rfind("]")
        inner = inl[1 : end if end > 0 else len(inl)]
        items = [parse_scalar(x) for x in re.findall(r'"(?:[^"\\]|\\.)*"|\'(?:[^\']|\'\')*\'|[^,]+', inner)]
        return [x for x in items if x not in (None, "")]
    if inl and not inl.startswith(("|", ">")):
        return parse_scalar(inl)
    items, is_list = [], False
    for line in lines[e["start"] + 1 : e["end"] + 1]:
        m = re.match(r"^\s*-\s*(.*)$", line)
        if m:
            is_list = True
            v = parse_scalar(m.group(1))
            if v not in (None, ""):
                items.append(v)
    return items if is_list else None


def read_props(text: str) -> dict:
    sp = split_note(text)
    lines = fm_lines(sp["fm"])
    return {e["key"]: entry_value(lines, e) for e in fm_entries(lines)}


def fmt_str(s: str) -> str:
    s = re.sub(r"[\x00-\x1f\x7f]", " ", str(s)).strip()
    if PLAIN_RE.match(s) and s.lower() not in ("true", "false", "null", "yes", "no", "on", "off", "y", "n"):
        return s
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def fmt_num(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    r = round(float(v), 2)
    if r == int(r):
        return str(int(r))
    return f"{r:.2f}".rstrip("0").rstrip(".")


def yaml_lines(key: str, v) -> list[str]:
    if v is None:
        return [f"{key}:"]
    if isinstance(v, bool):
        return [f"{key}: {'true' if v else 'false'}"]
    if isinstance(v, (int, float)):
        return [f"{key}: {fmt_num(v)}"]
    if isinstance(v, (list, tuple)):
        if not v:
            return [f"{key}: []"]
        return [f"{key}:"] + ["  - " + (fmt_num(i) if isinstance(i, (int, float)) and not isinstance(i, bool) else fmt_str(i)) for i in v]
    return [f"{key}: {fmt_str(v)}"]


def set_props(text: str, updates: dict) -> str:
    """Return text with the given front matter keys set; every other line and the body stay as they were."""
    sp = split_note(text)
    lines = fm_lines(sp["fm"])
    for k, v in updates.items():
        new = yaml_lines(k, v)
        ent = next((e for e in fm_entries(lines) if e["key"] == k), None)
        if ent:
            lines[ent["start"] : ent["end"] + 1] = new
        else:
            at = len(lines)
            while at > 0 and not lines[at - 1].strip():
                at -= 1
            lines[at:at] = new
    nl = sp["nl"]
    fm = (nl.join(lines) + nl) if lines else ""
    if not sp["has"]:
        return sp["bom"] + "---" + nl + fm + "---" + nl + sp["body"]
    return sp["bom"] + sp["open"] + fm + sp["close"] + sp["body"]


# ---------- template (Obsidian core Templates syntax) ----------
def iso_week(d: dt.date) -> tuple[int, int]:
    y, w, _ = d.isocalendar()
    return y, w


def moment(fmt: str, d: dt.datetime) -> str:
    def rep(m):
        if m.group(1) is not None:
            return m.group(1)
        t = m.group(0)
        n = d.day
        sfx = "th" if n % 100 in (11, 12, 13) else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
        table = {
            "YYYY": f"{d.year:04d}", "GGGG": str(iso_week(d)[0]), "YY": f"{d.year % 100:02d}",
            "MMMM": d.strftime("%B"), "MMM": d.strftime("%b"), "MM": f"{d.month:02d}", "M": str(d.month),
            "Do": f"{n}{sfx}", "DD": f"{n:02d}", "D": str(n), "dddd": d.strftime("%A"), "ddd": d.strftime("%a"),
            "HH": f"{d.hour:02d}", "mm": f"{d.minute:02d}", "ss": f"{d.second:02d}",
            "WW": f"{iso_week(d)[1]:02d}", "W": str(iso_week(d)[1]),
        }
        return table.get(t, t)
    return re.sub(r"\[([^\]]*)\]|YYYY|GGGG|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|HH|mm|ss|WW|W", rep, fmt)


def new_note_text(vault: Path, date: str) -> str:
    d = dt.datetime.strptime(date, "%Y-%m-%d")
    tp = vault / "Templates" / "Daily Note.md"
    try:
        t = tp.read_text(encoding="utf-8")
    except OSError:
        t = "---\ndate: {{date}}\ntags: [daily]\n---\n# {{date:dddd, MMMM D}}\n\n## Notes and ideas (dump anything here)\n-\n"
    t = t.lstrip("﻿")
    now = dt.datetime.now()

    def rep(m):
        kind, f = m.group(1), m.group(2)
        if kind == "title":
            return date
        if kind == "time":
            return moment(f or "HH:mm", now)
        return moment(f, d) if f else date

    return re.sub(r"\{\{\s*(date|time|title)(?::([^}]*))?\s*\}\}", rep, t)


def note_path(vault: Path, date: str) -> Path:
    return vault / "05 Daily" / f"{date}.md"


def read_text(path: Path) -> str | None:
    try:
        with open(path, "r", encoding="utf-8", newline="") as f:
            return f.read()
    except FileNotFoundError:
        return None


def fill_props(vault: Path, date: str, values: dict, owned: dict, dry_run: bool = False) -> dict:
    """Fill properties of one daily note without overwriting what {{OWNER_PLAIN}} typed.

    A value is written only if the property is empty, or if it still holds the exact value this importer wrote
    last time (recorded in `owned`, key "date|prop"). Returns {prop: value} actually written.
    """
    path = note_path(vault, date)
    written = {}
    with life_lock():
        text = read_text(path)
        created = text is None
        if created:
            text = new_note_text(vault, date)
        cur = read_props(text)
        upd = {}
        for k, v in values.items():
            if v is None:
                continue
            c = cur.get(k)
            mine = f"{date}|{k}" in owned and c is not None and _same(c, owned[f"{date}|{k}"])
            if (c is None or c == "" or mine) and not _same(c, v):
                upd[k] = v
        if upd and not dry_run:
            atomic_write(path, set_props(text, upd), backup=True)
        for k, v in upd.items():
            owned[f"{date}|{k}"] = v
            written[k] = v
    return written


def _same(a, b) -> bool:
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return abs(float(a) - float(b)) < 1e-9
    return a == b
