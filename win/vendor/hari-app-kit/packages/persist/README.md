<!-- Built by Hari - MIT License -->
# @builtbyhari/persist

Crash-safe persistence for every Hari app. Node built-ins only, local only, no network, no native modules.
Where each app should switch to it: [ADOPTION.md](./ADOPTION.md).

```js
const { writeJson, readJson, Journal, withLock } = require('@builtbyhari/persist');
```

## What it guarantees

| Piece | Guarantee |
|---|---|
| `atomicWrite(file, data, opts)` / `writeJson` | After a crash or power cut at ANY point the file is either the complete old version or the complete new one. Steps: temp file in the same directory, `fsync` the file, copy the old file to `<file>.bak`, `rename` over the target, `fsync` the directory (skipped where the OS cannot open directories, e.g. Windows). Exactly one `.bak` is kept. |
| `readWithRecovery(file, {validate})` / `readJson` | Returns `{data, source:'main'\|'backup', recovered, mainError}`. If the file is missing, torn, or fails `validate`, the `.bak` is used. |
| `Journal(file, opts)` | Append-only JSONL. Every line is `<crc32 hex>\t<json>\n`. A torn last line is dropped and the file is truncated back to the last good byte before the next append. A bad line in the middle is skipped and counted (`corrupt`). Size rotation, daily rotation, 30-day retention. |
| `acquireLock(file, opts)` / `withLock` | Single writer per data dir. Lockfile (`wx`) with `{pid, host, nonce, startedAt}`. Stale if the PID is dead on this host, or the lockfile was not heartbeated for `staleMs` (hung owner, PID reuse). Stale locks are broken by rename-aside so only one breaker wins. |
| Sealer hook | Interface only: `{seal(Buffer), open(Buffer)}`. You plug in Electron `safeStorage` (DPAPI on Windows). Ciphertext is what gets fsynced and renamed. |

## Windows specifics

Antivirus, the search indexer and Explorer briefly lock files, so `rename`, `copyFile`, `open`, `readFile`, `unlink` fail with `EBUSY`/`EPERM`/`EACCES`. On `win32` these are retried with exponential backoff (default 8 tries, 15 ms doubling, capped at 500 ms). On other platforms `EPERM` is a real error and is not retried. Options: `retries`, `retryDelayMs`, `sleep`, `platform` (for tests).

A read that still fails after retries throws `IoError`. It is never answered from the `.bak`, because the `.bak` is one version behind and serving it would silently lose the latest write (found by the multi-process test).

## API

```js
await atomicWrite(file, stringOrBuffer, { backup: true, mode, sealer, fs, platform, retries, retryDelayMs, sleep });
await writeJson(file, value, { space: 2, ...sameOpts });
const { data, source, recovered } = await readJson(file, { sealer });
const raw = await readWithRecovery(file, { validate: (buf) => parsed, sealer });

const log = new Journal(path, { maxBytes: 5 * 1024 * 1024, retentionDays: 30, rotateDaily: true, fsync: true });
await log.append({ time, action, ... });
const { entries, corrupt, torn } = await log.readAll({ includeRotated: true }); // read-only
await log.rotate(); await log.prune(); await log.segments();
// rotated segments: <file>.<UTC yyyymmddThhmmssmmm>[-n]; retentionDays: null keeps everything

const lock = await acquireLock(dir + '/.lock', { waitMs: 0, staleMs: 30000 }); // LockedError if held
await lock.release();
await withLock(lockFile, async () => { /* read-modify-write */ }, { waitMs: 5000 });
```

Typed errors (`err.code`): `NotFoundError` E_NOT_FOUND, `CorruptError` E_CORRUPT (`err.causes`), `IoError` E_IO, `WriteError` E_WRITE (`err.fsCode`), `LockedError` E_LOCKED (`err.holder`), `SealError` E_SEAL. All extend `PersistError`.

## Rules for callers

- One process owns a data dir: take the lock at startup, hold it until exit. Appends inside one process are already serialised; several processes appending to one `Journal` must hold the lock (rotation is not cross-process safe).
- Use `validate` (or `readJson`) for anything structured, so a torn file is detected instead of parsed as garbage.
- A `.bak` is one write behind. Treat `recovered: true` as "log it, tell the user a setting may have rolled back".
- Plain text files that humans edit (memory.md) can use `atomicWrite` too: the `.bak` doubles as a one-step undo.
- Not covered: disk lying about `fsync`, two machines writing one synced folder (use the sync layer), unreadable-key sealed files (they surface as `CorruptError`, never as empty data).

## Tests

`npm test` from the kit root, or `node --test test/*.test.js` here. They include: kill mid-write at every byte offset and at every mutating step (fake fs with crash injection), torn live file at every offset, journal truncated at every byte offset plus repair-then-append, concurrent in-process appends, size/daily rotation, 30-day retention with a fake clock, Windows rename/copy/read retry with a fake fs, stale-lock cases, and 4 real processes doing 100 locked read-modify-write cycles. The fake fs does not model un-fsynced data being lost, so durability across power loss rests on the documented write order rather than a test.
