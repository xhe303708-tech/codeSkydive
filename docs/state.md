# Local state database

The service keeps its indexed local state in one SQLite database, with migrations and WAL mode.
The database is created on first use:

- macOS: `~/.local/state/openskydive/state.db`
- Windows: `%LOCALAPPDATA%\codeSkydive\state.db`
- Override: `CODESKYDIVE_STATE_FILE` (or `CODESKYDIVE_LOG_DIR`, when set, places `state.db` there)

The database file and its `-wal`/`-shm` siblings are chmod `0600` where the platform supports it.
The runtime dependency is `better-sqlite3`. If the state file cannot be opened or migrated, the
service logs the failure and runs with an in-memory store so the app still starts; durable state
resumes when the file is usable again.

## Schema

Version 1 (`src/state-store/migrations.js`) stores:

| Table | Contents |
|---|---|
| `tokens` | Per-client bearer tokens: SHA-256 hash, prefix, name, allowed apps (JSON) and creation time |
| `runs` | The last 8 runs shown to the planner: instruction, answer, outcome, state and optional thread id |
| `threads` | The current command-bar thread: observations, current task and last activity (one row) |
| `usage_records` | Legacy usage records imported from `usage-*.jsonl`; kept as opaque JSON |
| `meta` | Schema/import markers and the current thread id |

`PRAGMA user_version` is the schema version. Migrations run in transactions on open; an unknown
newer version fails loudly instead of being ignored. Do not edit an applied migration; append a new
entry and increment `SCHEMA_VERSION`.

## One-time import of old JSON state

On the first open of a state database, the old files beside it are imported once per source:

- `tokens.json` (or the path in `CODESKYDIVE_TOKENS_FILE`) into `tokens`
- `agent-memory.json` into `runs` and `threads`
- `usage-queue.jsonl` and `usage-pending.jsonl` into `usage_records`

The files are left on disk. A marker in `meta` records each import; because of it a revoked token,
cleared memory or removed usage record cannot be resurrected by an old file on a later start. The
production service no longer writes usage records after the account-free phase; imported records
are retained for export and future use.

## Export and import

```sh
codeskydive state export [file]
codeskydive state import <file>
```

`export` writes a versioned JSON document (`format: "codeskydive-state"`, `version: 1`) with tokens
(hashes only, never plaintext secrets), runs, the current thread and usage records. Without a file
it prints the document; with a file it writes atomically with mode `0600`. `import` validates the
document and replaces those tables in one transaction. Export → import → export is lossless.

The memory reset endpoint (`POST /agent/memory/reset`) clears `runs` and `threads` in the database.
It leaves tokens and imported usage records alone, and it does not delete the state database.
