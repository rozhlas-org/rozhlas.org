// Core opens the DB on load — point it at a fresh throwaway file. `bun test` runs every file in one
// process, so they share it, and this has to be what each of them imports first.
import { rmSync } from "node:fs";
import { resolve } from "node:path";

const TEST_DB = "/tmp/rozhlas-api-test.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(TEST_DB + suffix, { force: true });
process.env.DATABASE_PATH = TEST_DB;
process.env.ADMIN_PASSWORD = "heslo";
process.env.SESSION_SECRET = "tajemství";

export const { sqlite, db, databaseFile } = await import("@rozhlas/core");
if (!databaseFile.startsWith("/tmp/")) throw new Error(`refusing to test on ${databaseFile}`);
const { migrate } = await import("drizzle-orm/bun-sqlite/migrator");
migrate(db, { migrationsFolder: resolve(import.meta.dir, "../../core/drizzle") });

export const row = <T = any>(sql: string, ...args: any[]) => sqlite.query(sql).get(...args) as T;
