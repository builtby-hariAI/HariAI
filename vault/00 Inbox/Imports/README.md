---
type: guide
summary: "Drop bank, Apple Health or Spotify exports here and they get imported on their own."
---
# Imports drop folder

Drop exports here and {{APP_NAME}} imports them by itself (it waits until the file has finished copying). Imported files move to `Done/`. Nothing here ever leaves this PC.

| What | How to get it | What it fills |
|---|---|---|
| Apple Health | iPhone: Health app > your picture > Export All Health Data. AirDrop or copy `export.zip` here. | `steps`, `sleep_hours`, `weight_lb`, `workout`, `workout_minutes` in daily notes (last 90 days) |
| Bank or card | Your bank's website: download transactions as CSV. | `02 Areas/Money/Transactions/YYYY-MM.csv` + month summaries |
| Spotify | spotify.com > Account > Privacy > Download your data (Extended streaming history). Drop the `Streaming_History_Audio_*.json` files or the zip. | `music_minutes` in daily notes (last 90 days) |

Rules: values you typed yourself are never overwritten. Files the importer does not recognise stay here and show up in {{APP_NAME}} as "not recognised".
