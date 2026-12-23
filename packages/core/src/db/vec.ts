import { sqlite, vecEnabled } from "./index.ts";

/**
 * Vector stores in ordinary tables (schema: `emb_*`), searched in two stages:
 *
 *   1. shortlist — hamming distance over the 1-bit codes (128 bytes per 1024-dim vector),
 *   2. re-rank   — exact L2 over the float32 vectors of the shortlist only.
 *
 * sqlite-vec supplies just the distance functions. Its `vec0` virtual table, used before,
 * read every float vector for each query (1 GB of transcript chunks, ~0.7 s) and packs
 * vectors into 4 MB blobs, so even one lookup by id cost ~0.8 ms. On the live corpus the two
 * stages find the same top 60 as the full scan in about a tenth of the time.
 *
 * Vectors are unit length, so L2 order equals cosine order. Rows cascade-delete with their
 * show / transcript chunk.
 */
type Store = "emb_shows" | "emb_show_transcripts" | "emb_chunks";

/** Codes are coarse: shortlist this many so the true nearest neighbours are all in it. */
const SHORTLIST = 2000;

interface Hit {
  id: number;
  distance: number;
}

/** Insert/replace one vector and its code. Batch callers should wrap this in a transaction. */
function put(store: Store, id: number, embedding: Float32Array): void {
  if (!vecEnabled) throw new Error("sqlite-vec extension not loaded");
  sqlite.query(`INSERT OR REPLACE INTO ${store}(id, embedding) VALUES (?, ?)`).run(id, embedding);
  sqlite.query(`INSERT OR REPLACE INTO ${store}_code(id, code) VALUES (?, vec_quantize_binary(?))`).run(id, embedding);
}

function remove(store: Store, id: number): void {
  sqlite.query(`DELETE FROM ${store} WHERE id = ?`).run(id);
  sqlite.query(`DELETE FROM ${store}_code WHERE id = ?`).run(id);
}

function clear(store: Store): void {
  sqlite.exec(`DELETE FROM ${store}; DELETE FROM ${store}_code;`);
}

/**
 * View a stored blob as the Float32Array it was written from. Honours byteOffset (bun may
 * return a view into a pooled buffer) and derives the length from the blob, so a dims change
 * fails loud downstream instead of reading garbage.
 */
function toVector(blob: Uint8Array | undefined): Float32Array | null {
  if (!blob || blob.byteLength % 4 !== 0) return null;
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
}

function get(store: Store, id: number): Float32Array | null {
  const row = sqlite.query(`SELECT embedding FROM ${store} WHERE id = ?`).get(id) as
    | { embedding: Uint8Array }
    | null;
  return toVector(row?.embedding);
}

/** The k nearest rows to `query`, closest first. */
function knn(store: Store, query: Float32Array, k: number): Hit[] {
  if (!vecEnabled) return [];
  return sqlite
    .query(
      `SELECT e.id AS id, vec_distance_L2(e.embedding, ?1) AS distance
         FROM (SELECT id FROM ${store}_code
                ORDER BY vec_distance_hamming(vec_bit(code), vec_quantize_binary(?1)) LIMIT ?2) AS c
         JOIN ${store} AS e ON e.id = c.id
        ORDER BY distance LIMIT ?3`,
    )
    .all(query, Math.max(SHORTLIST, k * 10), k) as Hit[];
}

/* ===== show metadata vectors (id == shows.id) ===== */

export interface KnnHit {
  showId: number;
  distance: number;
}

const asShowHits = (hits: Hit[]): KnnHit[] => hits.map((h) => ({ showId: h.id, distance: h.distance }));

export const upsertEmbedding = (showId: number, embedding: Float32Array): void => put("emb_shows", showId, embedding);
export const getEmbedding = (showId: number): Float32Array | null => get("emb_shows", showId);
/** k-nearest shows to a query vector, by metadata. */
export const knnShows = (query: Float32Array, k: number): KnnHit[] => asShowHits(knn("emb_shows", query, k));
/** Drop all show vectors (the embedding model or its dimensions changed). */
export const clearEmbeddings = (): void => clear("emb_shows");

/* ===== transcript chunk vectors (id == transcript_chunks.id) ===== */

export interface ChunkKnnHit {
  chunkId: number;
  distance: number;
}

export const upsertChunkEmbedding = (chunkId: number, embedding: Float32Array): void =>
  put("emb_chunks", chunkId, embedding);
/** k-nearest transcript chunks to a query vector. */
export const knnChunks = (query: Float32Array, k: number): ChunkKnnHit[] =>
  knn("emb_chunks", query, k).map((h) => ({ chunkId: h.id, distance: h.distance }));
/** Drop all chunk vectors and the per-show transcript vectors pooled from them. */
export function clearChunkEmbeddings(): void {
  clear("emb_chunks");
  clear("emb_show_transcripts");
}

/* ===== per-show pooled transcript vectors (id == shows.id) =====
 * A show's many transcript chunks are mean-pooled into one unit vector so "similar shows"
 * can do a single KNN over transcript CONTENT (a separate space from the metadata vectors;
 * the two are fused via RRF in similarShows). */

/** A show's pooled transcript vector, or null if it has no embedded transcript. */
export const getShowTranscriptEmbedding = (showId: number): Float32Array | null => get("emb_show_transcripts", showId);
/** k-nearest shows by pooled transcript vector. */
export const knnShowsByTranscript = (query: Float32Array, k: number): KnnHit[] =>
  asShowHits(knn("emb_show_transcripts", query, k));

/** Mean-pool unit vectors (float64 accumulate) and renormalize to unit length. Null if empty. */
export function meanPool(vectors: Float32Array[], dims: number): Float32Array | null {
  if (!vectors.length) return null;
  const acc = new Float64Array(dims);
  for (const v of vectors) for (let i = 0; i < dims; i++) acc[i]! += v[i]!;
  let norm = 0;
  for (let i = 0; i < dims; i++) {
    acc[i]! /= vectors.length;
    norm += acc[i]! * acc[i]!;
  }
  norm = Math.sqrt(norm);
  if (!(norm > 0)) return null;
  const out = new Float32Array(dims);
  for (let i = 0; i < dims; i++) out[i] = acc[i]! / norm;
  return out;
}

/**
 * Recompute a show's pooled transcript vector from its currently-embedded chunks and store it
 * (vector + bookkeeping row) atomically. IMMEDIATE so concurrent embed-transcript jobs for the
 * same multi-part show can't interleave; the chunk set is read inside the transaction so the
 * last writer sees every embedded chunk. Returns 1 if stored, 0 if cleared.
 */
export function recomputeShowTranscriptEmbedding(showId: number, model: string, dims: number): number {
  if (!vecEnabled) return 0;
  return sqlite
    .transaction(() => {
      const rows = sqlite
        .query("SELECT e.embedding FROM transcript_chunks c JOIN emb_chunks e ON e.id = c.id WHERE c.show_id = ?")
        .all(showId) as { embedding: Uint8Array }[];
      const vectors = rows.map((r) => toVector(r.embedding)).filter((v): v is Float32Array => v?.length === dims);
      const pooled = meanPool(vectors, dims);
      if (!pooled) {
        remove("emb_show_transcripts", showId);
        sqlite.query("DELETE FROM show_transcript_embeddings WHERE show_id = ?").run(showId);
        return 0;
      }
      put("emb_show_transcripts", showId, pooled);
      sqlite
        .query(
          "INSERT INTO show_transcript_embeddings (show_id, model, dims, updated_at) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(show_id) DO UPDATE SET model = excluded.model, dims = excluded.dims, updated_at = excluded.updated_at",
        )
        .run(showId, model, dims, Date.now());
      return 1;
    })
    .immediate();
}

/* ===== one-time move out of the vec0 tables ===== */

const LEGACY: { vec0: string; store: Store; parent: string }[] = [
  { vec0: "vec_shows", store: "emb_shows", parent: "shows" },
  { vec0: "vec_show_transcripts", store: "emb_show_transcripts", parent: "shows" },
  { vec0: "vec_chunks", store: "emb_chunks", parent: "transcript_chunks" },
];

/**
 * Copy vectors the old vec0 tables hold and the `emb_*` stores don't. A no-op once done (or
 * once the old tables are dropped); vectors whose show/chunk is gone are left behind. Reads
 * vec0's shadow tables a chunk (1024 vectors) at a time — row by row it takes minutes — and
 * commits per chunk, so writers in other processes are never locked out for long.
 */
export function copyLegacyVectors(): { copied: number } {
  let copied = 0;
  if (!vecEnabled) return { copied };
  for (const { vec0, store, parent } of LEGACY) {
    if (!sqlite.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(vec0)) continue;
    const have = new Set((sqlite.query(`SELECT id FROM ${store}`).all() as { id: number }[]).map((r) => r.id));
    const alive = new Set((sqlite.query(`SELECT id FROM ${parent}`).all() as { id: number }[]).map((r) => r.id));
    const chunks = sqlite.query(`SELECT chunk_id AS id, validity, rowids FROM ${vec0}_chunks`).all() as {
      id: number;
      validity: Uint8Array;
      rowids: Uint8Array;
    }[];
    for (const c of chunks) {
      const ids = new BigInt64Array(c.rowids.slice().buffer);
      const todo: { slot: number; id: number }[] = [];
      for (let slot = 0; slot < ids.length; slot++) {
        const id = Number(ids[slot]);
        const used = (c.validity[slot >> 3]! >> (slot & 7)) & 1;
        if (used && alive.has(id) && !have.has(id)) todo.push({ slot, id });
      }
      if (!todo.length) continue;
      const { vectors } = sqlite
        .query(`SELECT vectors FROM ${vec0}_vector_chunks00 WHERE rowid = ?`)
        .get(c.id) as { vectors: Uint8Array };
      const all = new Float32Array(vectors.slice().buffer);
      const dims = all.length / ids.length;
      sqlite
        .transaction(() => {
          for (const { slot, id } of todo) put(store, id, all.subarray(slot * dims, (slot + 1) * dims));
        })
        .immediate();
      copied += todo.length;
    }
  }
  return { copied };
}
