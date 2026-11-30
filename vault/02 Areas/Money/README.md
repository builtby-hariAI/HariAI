---
tags: [area, money]
area: Money
type: guide
summary: "How money tracking works: monthly CSV files, categories and budgets, all kept on this PC."
---
# Money data (read me)

How money tracking works. Everything stays on this PC; no bank account is ever connected.

## Where things live
- `Transactions/YYYY-MM.csv`: one file per month, columns `date,amount,category,merchant,account,source`.
  - `amount` is negative for money out (spending) and positive for money in (pay, refunds).
  - `source` says where the row came from (for example `bank-csv`).
- `Months/YYYY-MM.md`: a short summary note per month, rewritten by the importer after each import. Do not edit those by hand (your edits would be replaced); write thoughts in [[Money]] instead.
- `categories.csv`: how merchants map to categories. Edit it any time; new imports use it.

## Getting transactions in
1. In your bank or card website, download transactions as **CSV** (any date range).
2. Drop the file in `00 Inbox/Imports/`. {{APP_NAME}} notices it, imports it in the background and moves it to `Imports/Done/`.
3. Duplicates are skipped, so overlapping downloads are fine.

Tip: name the file after the account, for example `checking.csv` or `amex-card.csv`; the name becomes the `account` column.
If a card file shows purchases as positive numbers the importer usually spots it; to force it, put `+spend` in the file name (purchases are positive) or `-spend` (purchases are negative).

## categories.csv
Two columns: `pattern,category`. The pattern is matched against the merchant text, ignoring case. First match wins. A pattern wrapped in slashes is a regular expression, like `/^uber( eats)?/`.

## budgets.csv
Optional monthly budgets: `category,monthly_budget` (for example `Food and drink,250`). Leave it empty and nothing gets flagged.
{{APP_NAME}} only calls a category "over" when it is over by both a dollar amount and a percent (default $20 and 10%, changeable in Settings), and shows an "at this pace" estimate for the month.

Keep account numbers and passwords out of the vault.
