import { beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

// Core opens the DB on load — point it at a fresh throwaway file.
const TEST_DB = "/tmp/rozhlas-vec-test.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(TEST_DB + suffix, { force: true });
process.env.DATABASE_PATH = TEST_DB;
const core = await import("@rozhlas/core");
const { copyLegacyVectors } = await import("../src/db/vec.ts");
const { meanPool, sqlite, db, databaseFile } = core;

const f = (...xs: number[]) => Float32Array.from(xs);
const norm = (v: Float32Array) => Math.sqrt([...v].reduce((s, x) => s + x * x, 0));

test("empty input → null", () => {
  expect(meanPool([], 3)).toBeNull();
});

test("single unit vector → itself (unit length)", () => {
  const out = meanPool([f(1, 0, 0)], 3)!;
  expect(out[0]!).toBeCloseTo(1, 6);
  expect(out[1]!).toBeCloseTo(0, 6);
  expect(norm(out)).toBeCloseTo(1, 6);
});

test("mean of two orthogonal unit vectors → renormalized centroid (unit length)", () => {
  const out = meanPool([f(1, 0), f(0, 1)], 2)!;
  expect(out[0]!).toBeCloseTo(Math.SQRT1_2, 6); // 0.7071…
  expect(out[1]!).toBeCloseTo(Math.SQRT1_2, 6);
  expect(norm(out)).toBeCloseTo(1, 6);
});

test("identical vectors → that direction, unit length", () => {
  const out = meanPool([f(0, 1, 0), f(0, 1, 0), f(0, 1, 0)], 3)!;
  expect(out[1]!).toBeCloseTo(1, 6);
  expect(norm(out)).toBeCloseTo(1, 6);
});

test("opposing vectors that cancel to zero → null (no direction)", () => {
  expect(meanPool([f(1, 0), f(-1, 0)], 2)).toBeNull();
});

test("renormalize is monotonic in cosine (closer vectors pool nearer the shared direction)", () => {
  const tight = meanPool([f(1, 0), f(0.9, 0.436)], 2)!; // ~26° apart
  const wide = meanPool([f(1, 0), f(0.5, 0.866)], 2)!; // 60° apart
  expect(norm(tight)).toBeCloseTo(1, 6);
  expect(norm(wide)).toBeCloseTo(1, 6);
  // tighter cluster → centroid leans more toward the first axis
  expect(tight[0]!).toBeGreaterThan(wide[0]!);
});

describe("vector store", () => {
  const DIMS = 256;
  // deterministic pseudo-random unit vectors
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5;
  const unit = () => {
    const v = Float32Array.from({ length: DIMS }, rnd);
    const n = norm(v);
    return v.map((x) => x / n);
  };
  const addShow = (id: number) =>
    sqlite
      .query("INSERT INTO shows (id, source_key, source_id, slug, title, created_at, updated_at) VALUES (?,?,?,?,?,0,0)")
      .run(id, "t", `s${id}`, `slug-${id}`, `Title ${id}`);
  const vectors = new Map<number, Float32Array>();

  beforeAll(async () => {
    if (!databaseFile.startsWith("/tmp/")) throw new Error(`refusing to test on ${databaseFile}`);
    const { migrate } = await import("drizzle-orm/bun-sqlite/migrator");
    migrate(db, { migrationsFolder: resolve(import.meta.dir, "../drizzle") });
    sqlite.exec("DELETE FROM shows"); // `bun test` runs every file on the one connection
    for (let id = 1; id <= 300; id++) {
      addShow(id);
      vectors.set(id, unit());
    }
  });

  test("copies live vectors out of the old vec0 tables, once", () => {
    sqlite.exec(`CREATE VIRTUAL TABLE vec_shows USING vec0(embedding float[${DIMS}])`);
    const ins = sqlite.query("INSERT INTO vec_shows(rowid, embedding) VALUES (?, ?)");
    for (const [id, v] of vectors) ins.run(BigInt(id), v);
    ins.run(9999n, unit()); // its show was deleted
    core.upsertEmbedding(7, vectors.get(8)!); // already re-embedded: must not be overwritten
    expect(copyLegacyVectors()).toEqual({ copied: 299 });
    expect(copyLegacyVectors()).toEqual({ copied: 0 });
    expect(core.getEmbedding(5)).toEqual(vectors.get(5)!);
    expect(core.getEmbedding(7)).toEqual(vectors.get(8)!);
    expect(core.getEmbedding(9999)).toBeNull();
    core.upsertEmbedding(7, vectors.get(7)!);
  });

  test("knn returns the exact nearest neighbours with their L2 distances", () => {
    const q = unit();
    const l2 = (a: Float32Array) => Math.sqrt(a.reduce((s, x, i) => s + (x - q[i]!) ** 2, 0));
    const want = [...vectors].map(([showId, v]) => ({ showId, distance: l2(v) })).sort((a, b) => a.distance - b.distance);
    const got = core.knnShows(q, 10);
    expect(got.map((h) => h.showId)).toEqual(want.slice(0, 10).map((h) => h.showId));
    expect(got[0]!.distance).toBeCloseTo(want[0]!.distance, 5);
  });

  test("a deleted show takes its vector along", () => {
    sqlite.query("DELETE FROM shows WHERE id = 5").run();
    expect(core.getEmbedding(5)).toBeNull();
    expect(core.knnShows(vectors.get(5)!, 1)[0]!.showId).not.toBe(5);
  });

  test("a show's transcript vector is the pooled mean of its embedded chunks", () => {
    sqlite.exec(`
      INSERT INTO audio_files (id, show_id, streamable, created_at, updated_at) VALUES (1, 10, 1, 0, 0);
      INSERT INTO transcripts (id, audio_file_id, show_id, model, text, created_at, updated_at) VALUES (1, 1, 10, 'm', 't', 0, 0);
      INSERT INTO transcript_chunks (id, transcript_id, show_id, idx, start_sec, end_sec, text, created_at, updated_at)
        VALUES (1, 1, 10, 0, 0, 1, 'a', 0, 0), (2, 1, 10, 1, 1, 2, 'b', 0, 0);`);
    core.upsertChunkEmbedding(1, vectors.get(1)!);
    core.upsertChunkEmbedding(2, vectors.get(2)!);
    expect(core.recomputeShowTranscriptEmbedding(10, "m", DIMS)).toBe(1);
    expect(core.getShowTranscriptEmbedding(10)).toEqual(meanPool([vectors.get(1)!, vectors.get(2)!], DIMS)!);
    expect(core.knnChunks(vectors.get(2)!, 1)).toEqual([{ chunkId: 2, distance: 0 }]);
    core.clearChunkEmbeddings();
    expect(core.knnChunks(vectors.get(2)!, 1)).toEqual([]);
    expect(core.recomputeShowTranscriptEmbedding(10, "m", DIMS)).toBe(0);
  });
});
