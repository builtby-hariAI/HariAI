# Built by Hari - MIT License
import csv
import datetime as dt
import tempfile
import unittest
from pathlib import Path

import _common
from life_importers import bank

CSV = """Transaction Date,Description,Amount
11/03/2026,FAKE GROCERY #123,-45.10
11/03/2026,FAKE GROCERY #123,-45.10
11/05/2026,FAKE COFFEE SHOP 98765,-4.50
11/20/2026,FAKE PAYCHECK,1500.00
12/02/2026,FAKE GAS STATION,-30.00
"""
CATEGORIES = "pattern,category\ngrocery,Food\n/coffee|cafe/,Eating out\npaycheck,Income\n"


class ParseHelpers(unittest.TestCase):
    def test_amounts(self):
        cases = {"12.50": 12.5, "-3.20": -3.2, "(7.00)": -7.0, "$1,234.56": 1234.56, "9.99-": -9.99, "12,34": 12.34, "": None, "abc": None}
        for text, want in cases.items():
            got = bank.parse_amount(text)
            if want is None:
                self.assertIsNone(got, text)
            else:
                self.assertAlmostEqual(got, want, msg=text)

    def test_dates(self):
        self.assertEqual(bank.parse_date("2026-11-03"), dt.date(2026, 11, 3))
        self.assertEqual(bank.parse_date("11/03/2026"), dt.date(2026, 11, 3))
        self.assertEqual(bank.parse_date("2026-11-03 10:00:00 extra"), dt.date(2026, 11, 3))
        self.assertIsNone(bank.parse_date("not a date"))

    def test_merchant_and_account_names(self):
        self.assertEqual(bank.clean_merchant("FAKE GROCERY #123"), "FAKE GROCERY")
        self.assertEqual(bank.clean_merchant(""), "Unknown")
        self.assertEqual(bank.account_from_name("My-Card_transactions_2026-11.csv"), "my-card")


class ImportTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.dir = Path(self._td.name)
        self.vault = _common.make_vault(self.dir)
        (self.vault / "02 Areas" / "Money" / "categories.csv").write_text(CATEGORIES, encoding="utf-8")
        self.file = self.dir / "fake-card.csv"
        self.file.write_text(CSV, encoding="utf-8")

    def tearDown(self):
        self._td.cleanup()

    def rows(self, month):
        p = self.vault / "02 Areas" / "Money" / "Transactions" / f"{month}.csv"
        with open(p, encoding="utf-8", newline="") as f:
            return list(csv.DictReader(f))

    def test_dry_run_writes_nothing(self):
        r = bank.import_file(self.file, self.vault, dry_run=True)
        self.assertEqual(r["added"], 5)
        self.assertFalse((self.vault / "02 Areas" / "Money" / "Transactions").exists())

    def test_import_categories_and_months(self):
        r = bank.import_file(self.file, self.vault)
        self.assertEqual((r["added"], r["duplicates"], r["months"]), (5, 0, ["2026-11", "2026-12"]))
        nov = self.rows("2026-11")
        self.assertEqual([x["category"] for x in nov], ["Food", "Food", "Eating out", "Income"])
        self.assertEqual(nov[2]["merchant"], "FAKE COFFEE SHOP")
        self.assertEqual(self.rows("2026-12")[0]["category"], "Other")
        note = (self.vault / "02 Areas" / "Money" / "Months" / "2026-11.md").read_text(encoding="utf-8")
        self.assertIn("generated: life-importers", note)
        self.assertIn("spent: 94.70", note)

    def test_second_import_adds_nothing_but_same_day_twins_survive(self):
        bank.import_file(self.file, self.vault)
        r = bank.import_file(self.file, self.vault)
        self.assertEqual((r["added"], r["duplicates"]), (0, 5))
        self.assertEqual(len(self.rows("2026-11")), 4)  # the two identical grocery lines were both real

    def test_hand_written_month_note_is_never_replaced(self):
        months = self.vault / "02 Areas" / "Money" / "Months"
        months.mkdir(parents=True)
        (months / "2026-11.md").write_text("# My own thoughts\n", encoding="utf-8")
        bank.import_file(self.file, self.vault)
        self.assertEqual((months / "2026-11.md").read_text(encoding="utf-8"), "# My own thoughts\n")

    def test_purchases_positive_are_flipped(self):
        p = self.dir / "other-card.csv"
        p.write_text("Date,Description,Amount\n2026-11-03,FAKE SHOP,10.00\n2026-11-04,FAKE SHOP,20.00\n", encoding="utf-8")
        rows, meta = bank.parse(p)
        self.assertTrue(all(r["amount"] < 0 for r in rows))
        self.assertIn("flipped", meta["sign"])

    def test_debit_credit_columns(self):
        p = self.dir / "dc.csv"
        p.write_text("Date,Description,Debit,Credit\n2026-11-03,FAKE SHOP,12.00,\n2026-11-04,FAKE REFUND,,5.00\n", encoding="utf-8")
        rows, _ = bank.parse(p)
        self.assertEqual([r["amount"] for r in rows], [-12.0, 5.0])

    def test_unreadable_csv(self):
        p = self.dir / "junk.csv"
        p.write_text("hello\nworld\n", encoding="utf-8")
        with self.assertRaises(ValueError):
            bank.parse(p)

    def test_key_survives_hand_edited_rows(self):
        self.assertEqual(bank._key({"date": "2026-11-03"}), ("2026-11-03", "0.00", "", ""))


if __name__ == "__main__":
    unittest.main()
