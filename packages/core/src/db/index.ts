import { dirname, isAbsolute, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as sqliteVec from "sqlite-vec";
import { config } from "../config.ts";
import { createLogger } from "../logger.ts";
import * as schema from "./schema.ts";

// Resolve a relative DATABASE_PATH against the monorepo root (this file is at
// packages/core/src/db/index.ts), so every package shares one DB regardless of
// the process cwd. Absolute paths (e.g. /data/rozhlas.db in Docker) pass through.
const repoRoot = resolve(import.meta.dir, "../../../..");

/**
 * Absolute path to the SQLite file, with its parent dir ensured. Never open it by other means
 * in a process that uses `sqlite`: closing any handle on the file drops SQLite's locks on it,
 * and another process may then delete the WAL under us (sqlite.org/howtocorrupt.html, 2.2).
 */
export const databaseFile = isAbsolute(config.DATABASE_PATH)
  ? config.DATABASE_PATH
  : resolve(repoRoot, config.DATABASE_PATH);
mkdirSync(dirname(databaseFile), { recursive: true });

const sqlite = new Database(databaseFile, { create: true });
// Pragmas: WAL for concurrent read/write (api reads while worker writes),
// foreign keys on for cascade deletes.
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");
sqlite.exec("PRAGMA busy_timeout = 5000;");
// The DB sits on spinning disks. With the default synchronous=FULL every autocommit waits
// for an fsync (~20 ms) — a play beacon stalled the API's event loop and a crawl that
// touched 200 shows took 30 s. NORMAL syncs only at WAL checkpoints: a power cut may lose
// the last few commits, never corrupt the file.
sqlite.exec("PRAGMA synchronous = NORMAL;");
sqlite.exec("PRAGMA cache_size = -65536;"); // 64 MB per connection (default 2 MB)
sqlite.exec("PRAGMA temp_store = MEMORY;");

// Load the sqlite-vec extension so vector search is available on this connection
// (best-effort — the app still runs without it; only omnisearch needs it).
export let vecEnabled = false;
try {
  sqliteVec.load(sqlite);
  vecEnabled = true;
} catch (err) {
  createLogger("core:db").warn("sqlite-vec not loaded", { err: String(err) });
}

export const db = drizzle(sqlite, { schema });
export { schema, sqlite };
export type DB = typeof db;
