export { config, isProd, type Config } from "./config.ts";
export { logger, createLogger, type Logger } from "./logger.ts";
export { db, sqlite, schema, databaseFile, vecEnabled, type DB } from "./db/index.ts";
export { slugify, shortHash, showSlug, stripHtml, decodeEntities, cleanDescription, isSubtitleCredit, stripSubtitleCredits } from "./util.ts";
export { personSlug, readCredits, type Credits, type Role } from "./credits.ts";
export { ensureSearchIndex, ensureTranscriptIndex, searchTerms, stemTerm, toFtsQuery } from "./db/search.ts";
export {
  upsertEmbedding,
  getEmbedding,
  knnShows,
  clearEmbeddings,
  type KnnHit,
  upsertChunkEmbedding,
  knnChunks,
  clearChunkEmbeddings,
  type ChunkKnnHit,
  getShowTranscriptEmbedding,
  knnShowsByTranscript,
  meanPool,
  recomputeShowTranscriptEmbedding,
} from "./db/vec.ts";
export * as tables from "./db/schema.ts";
