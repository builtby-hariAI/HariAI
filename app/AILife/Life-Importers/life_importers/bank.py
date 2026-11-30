# Built by Hari - MIT License
"""Generic bank / credit card CSV importer.

Finds the date, amount (or debit/credit) and description columns by header name, falling back to the column
contents. Normalises amounts to: negative = money out, positive = money in. Maps merchants to categories with
02 Areas/Money/categories.csv, appends to Transactions/YYYY-MM.csv (deduped) and rewrites Months/YYYY-MM.md.
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import re
from collections import Counter, defaultdict
from pathlib import Path

from .notes import atomic_write, life_lock

COLS = ["date", "amount", "category", "merchant", "account", "source"]
DATE_FORMATS = ["%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%Y/%m/%d", "%m-%d-%Y", "%b %d, %Y", "%d %b %Y", "%Y%m%d", "%m/%d/%Y %H:%M:%S", "%Y-%m-%dT%H:%M:%S"]
H_DATE = re.compile(r"(^|\b)(trans(action)?\.?\s*date|posted?\s*date|post(ing)?\s*date|date)(\b|$)", re.I)
H_AMOUNT = re.compile(r"^\s*(amount|amt|transaction amount|amount \(usd\))\s*$", re.I)
H_DEBIT = re.compile(r"debit|withdraw|money out|paid out|charge", re.I)
H_CREDIT = re.compile(r"credit|deposit|money in|paid in", re.I)
H_DESC = [re.compile(x, re.I) for x in (r"description", r"merchant", r"payee", r"narrative", r"^name$|\bname\b", r"memo", r"details", r"transaction$")]


def parse_date(s: str) -> dt.date | None:
    s = (s or "").strip()
    for f in DATE_FORMATS:
        try:
            return dt.datetime.strptime(s, f).date()
        except ValueError:
            continue
    m = re.match(r"(\d{4}-\d{2}-\d{2})", s)
    if m:
        try:
            return dt.date.fromisoformat(m.group(1))
        except ValueError:
            return None
    return None


def parse_amount(s: str) -> float | None:
    s = (s or "").strip()
    if not s:
        return None
    neg = s.startswith("(") and s.endswith(")") or s.endswith("-") or s.upper().endswith(" DR")
    s = re.sub(r"[^\d.,\-]", "", s)
    if s.count(",") and s.count(".") == 0 and re.search(r",\d{2}$", s):
        s = s.replace(".", "").replace(",", ".")
    s = s.replace(",", "")
    if s.endswith("-"):
        s = s[:-1]
    try:
        v = float(s)
    except ValueError:
        return None
    return -abs(v) if neg else v


def clean_merchant(s: str) -> str:
    s = re.sub(r"\s+", " ", s or "").strip()
    s = re.sub(r"#\s*\d+", "", s)          # store / reference numbers
    s = re.sub(r"\b[xX*]*\d{4,}\b", "", s)   # card fragments, long ids
    s = re.sub(r"\s+", " ", s).strip(" -*")
    return s[:60] or "Unknown"


def load_categories(path: Path) -> list[tuple[object, str]]:
    rules = []
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                p, c = (row.get("pattern") or "").lower(), (row.get("category") or "").strip()
                if not p.strip() or not c:
                    continue
                if len(p) > 2 and p.startswith("/") and p.endswith("/"):
                    try:
                        rules.append((re.compile(p[1:-1], re.I), c))
                    except re.error:
                        continue
                else:
                    rules.append((p, c))
    except OSError:
        pass
    return rules


def categorize(merchant: str, amount: float, rules) -> str:
    m = merchant.lower()
    for p, c in rules:
        if (p.search(m) if hasattr(p, "search") else p in m):
            return c
    return "Income" if amount > 0 else "Other"


def _detect(header: list[str], rows: list[list[str]]):
    h = [x.strip() for x in header]
    di = next((i for i, x in enumerate(h) if H_DATE.search(x)), None)
    ai = next((i for i, x in enumerate(h) if H_AMOUNT.match(x)), None)
    deb = next((i for i, x in enumerate(h) if H_DEBIT.search(x) and not H_DATE.search(x)), None)
    cre = next((i for i, x in enumerate(h) if H_CREDIT.search(x) and not H_DATE.search(x) and i != deb), None)
    desc = next((i for rx in H_DESC for i, x in enumerate(h) if rx.search(x)), None)
    sample = rows[:50]
    n = len(h)
    if di is None:
        best = max(range(n), key=lambda i: sum(1 for r in sample if i < len(r) and parse_date(r[i])), default=None)
        if best is not None and sum(1 for r in sample if best < len(r) and parse_date(r[best])) >= max(1, len(sample) // 2):
            di = best
    if ai is None and (deb is None or cre is None):
        deb = cre = None
        cands = [i for i in range(n) if i != di and sum(1 for r in sample if i < len(r) and parse_amount(r[i]) is not None) >= max(1, len(sample) * 0.8)]
        if cands:
            named = [i for i in cands if re.search(r"amount", h[i], re.I)]
            ai = named[0] if named else cands[-1]
    if desc is None:
        avg = lambda i: sum(len(r[i]) for r in sample if i < len(r)) / max(1, len(sample))
        others = [i for i in range(n) if i not in (di, ai, deb, cre)]
        desc = max(others, key=avg, default=None)
    return di, ai, deb, cre, desc


def read_rows(path: Path):
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows = [r for r in csv.reader(io.StringIO(text), dialect) if any(c.strip() for c in r)]
    # header = first row (within the first 15) that has a date-like column name; some banks put a preamble on top
    hi = next((i for i, r in enumerate(rows[:15]) if any(H_DATE.search(c or "") for c in r)), 0)
    return rows[hi], rows[hi + 1 :]


def account_from_name(name: str) -> str:
    stem = Path(name).stem
    stem = re.sub(r"[+-]spend", "", stem, flags=re.I)
    stem = re.sub(r"[_\s]*(\d{4}[-_]?\d{2}([-_]?\d{2})?|transactions?|export|statement|download)[_\s]*", " ", stem, flags=re.I)
    stem = re.sub(r"\d{4,}", "", stem)
    stem = re.sub(r"[^A-Za-z0-9 &-]+", " ", stem)
    stem = re.sub(r"\s+", " ", stem).strip(" -").lower().replace(" ", "-")
    return stem[:30] or "bank"


def parse(path: Path) -> tuple[list[dict], dict]:
    header, rows = read_rows(path)
    di, ai, deb, cre, desc = _detect(header, rows)
    if di is None or (ai is None and deb is None and cre is None):
        raise ValueError("could not find the date and amount columns")
    out = []
    for r in rows:
        d = parse_date(r[di]) if di < len(r) else None
        if not d:
            continue
        if ai is not None:
            a = parse_amount(r[ai]) if ai < len(r) else None
        else:
            dv = parse_amount(r[deb]) if deb is not None and deb < len(r) else None
            cv = parse_amount(r[cre]) if cre is not None and cre < len(r) else None
            if dv is None and cv is None:
                a = None
            else:
                a = (abs(cv) if cv else 0.0) - (abs(dv) if dv else 0.0)
        if a is None or a == 0:
            continue
        m = clean_merchant(r[desc] if desc is not None and desc < len(r) else "")
        out.append(dict(date=d, amount=a, merchant=m))
    # sign: banks show spending as negative; many card exports show purchases as positive
    name = path.name.lower()
    flip, ambiguous, how = False, False, "debit/credit columns"
    if "+spend" in name:
        flip, how = True, "file name says +spend"
    elif "-spend" in name:
        how = "file name says -spend"
    elif ai is not None and out:
        pos = sum(1 for x in out if x["amount"] > 0) / len(out)
        flip = pos > 0.7
        ambiguous = 0.3 <= pos <= 0.7 and len(out) >= 5
        how = "purchases were positive, flipped" if flip else "purchases were negative"
    if flip:
        for x in out:
            x["amount"] = -x["amount"]
    return out, dict(sign=how, ambiguous=ambiguous)


def _key(row: dict) -> tuple:
    return (row.get("date") or "", f"{float(row.get('amount') or 0):.2f}", (row.get("merchant") or "").lower(), (row.get("account") or "").lower())


def import_file(path: Path, vault: Path, dry_run: bool = False) -> dict:
    money = vault / "02 Areas" / "Money"
    rules = load_categories(money / "categories.csv")
    account = account_from_name(path.name)
    rows, meta = parse(path)
    by_month = defaultdict(list)
    for x in rows:
        by_month[x["date"].strftime("%Y-%m")].append(
            dict(date=x["date"].isoformat(), amount=f"{x['amount']:.2f}", category=categorize(x["merchant"], x["amount"], rules),
                 merchant=x["merchant"], account=account, source="bank-csv"))
    added = dup = 0
    months = []
    known_cats = set()
    tdir = money / "Transactions"
    if tdir.is_dir():
        for f in tdir.glob("*.csv"):
            with open(f, encoding="utf-8-sig", newline="") as fh:
                known_cats.update((r.get("category") or "") for r in csv.DictReader(fh))
    new_cats = set()
    with life_lock():
        for month, new in sorted(by_month.items()):
            f = money / "Transactions" / f"{month}.csv"
            existing = []
            if f.exists():
                with open(f, encoding="utf-8-sig", newline="") as fh:
                    existing = [dict(r) for r in csv.DictReader(fh)]
            have = Counter(_key(r) for r in existing if r.get("date") and r.get("amount"))
            incoming = Counter()
            keep = []
            for r in new:
                k = _key(r)
                incoming[k] += 1
                if incoming[k] > have[k]:  # same purchase twice in one day is real; only the overlap is a duplicate
                    keep.append(r)
                else:
                    dup += 1
            new_cats.update(r["category"] for r in keep if r["category"] not in known_cats)
            if keep:
                allrows = existing + keep
                allrows.sort(key=lambda r: (r.get("date", ""), r.get("account", "")))
                buf = io.StringIO()
                w = csv.DictWriter(buf, fieldnames=COLS, extrasaction="ignore", lineterminator="\n")
                w.writeheader()
                for r in allrows:
                    w.writerow({c: r.get(c, "") for c in COLS})
                if not dry_run:
                    atomic_write(f, buf.getvalue(), backup=True)
                    write_month_note(vault, month, allrows)
                added += len(keep)
                months.append(month)
    return dict(rows=len(rows), added=added, duplicates=dup, months=months, account=account,
                newCategories=sorted(new_cats), sign=meta["sign"], ambiguous=meta["ambiguous"])


def write_month_note(vault: Path, month: str, rows: list[dict]) -> None:
    p = vault / "02 Areas" / "Money" / "Months" / f"{month}.md"
    if p.exists() and "generated: life-importers" not in p.read_text(encoding="utf-8", errors="replace")[:400]:
        return  # a note they wrote themselves: never replace it
    spent = defaultdict(float)
    income = 0.0
    for r in rows:
        try:
            a = float(r.get("amount") or 0)
        except ValueError:
            continue
        if a < 0:
            spent[r.get("category") or "Other"] += -a
        else:
            income += a
    total = sum(spent.values())
    lines = ["---", "tags: [money, month]", f"month: {month}", f"spent: {total:.2f}", f"income: {income:.2f}",
             f"net: {income - total:.2f}", "generated: life-importers", "---", f"# Money {month}", "",
             "Made by the importer from `Transactions/" + month + ".csv`. It is rewritten after each import, so keep your thoughts in [[Money]].", "",
             "| Category | Spent |", "|---|---|"]
    for c, v in sorted(spent.items(), key=lambda kv: -kv[1]):
        lines.append(f"| {c} | {v:.2f} |")
    lines += [f"| **Total** | **{total:.2f}** |", "", f"Money in: {income:.2f}", ""]
    atomic_write(p, "\n".join(lines), backup=True)
