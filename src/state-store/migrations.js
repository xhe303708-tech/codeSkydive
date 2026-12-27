// Schema migrations for the one local state database (SQLite, WAL). MIGRATIONS[v] upgrades schema
// version v to v + 1; PRAGMA user_version records the applied version. Bump SCHEMA_VERSION and
// append a migration when a table changes; never edit a migration that may already be applied.
export const SCHEMA_VERSION = 1;

export const MIGRATIONS = [
  (db) => {
    db.exec(`
      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        allowed_apps TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        instruction TEXT NOT NULL,
        answer TEXT,
        ok INTEGER NOT NULL,
        state TEXT,
        thread_id TEXT
      );
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        observations TEXT NOT NULL DEFAULT '',
        current_task TEXT NOT NULL DEFAULT '',
        last_active TEXT
      );
      CREATE TABLE usage_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        record TEXT NOT NULL
      );
    `);
  },
];
