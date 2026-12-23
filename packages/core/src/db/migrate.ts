import { resolve } from "node:path";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { db, sqlite, databaseFile } from "./index.ts";
import { ensureSearchIndex, ensureTranscriptIndex } from "./search.ts";
import { copyLegacyVectors } from "./vec.ts";
import { createLogger } from "../logger.ts";

const log = createLogger("core:migrate");

const migrationsFolder = resolve(import.meta.dir, "../../drizzle");

log.info("running migrations", { db: databaseFile, migrationsFolder });
migrate(db, { migrationsFolder });
// FTS indexes rebuild only when new; FTS_REBUILD=1 forces a full re-index (e.g. after
// editing rows with triggers off, or a tokenizer change).
const forceFts = process.env.FTS_REBUILD === "1";
ensureSearchIndex(sqlite, forceFts);
ensureTranscriptIndex(sqlite, forceFts);
const { copied } = copyLegacyVectors();
if (copied) log.info("vectors copied out of vec0 tables", { copied });
log.info("migrations complete (incl. FTS indexes)");
