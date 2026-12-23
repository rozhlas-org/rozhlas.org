import { and, desc, eq, gte, isNull, isNotNull, lte, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@rozhlas/core";
import { enqueue } from "@rozhlas/jobs";

const {
  shows,
  audioFiles,
  artworks,
  sources,
  scrapeRuns,
  transcripts,
  transcriptChunks,
  hubShows,
} = schema;

export interface HubShowRef {
  uuid: string;
  name: string;
}

/** Cached hub-resolved show UUIDs for a source (empty if never enumerated). */
export async function getHubShows(sourceKey: string): Promise<HubShowRef[]> {
  return db
    .select({ uuid: hubShows.uuid, name: hubShows.name })
    .from(hubShows)
    .where(eq(hubShows.sourceKey, sourceKey));
}

/** Every audio URL we have a row for, pinned or not. */
export async function knownMediaUrls(): Promise<Set<string>> {
  const rows = await db.select({ url: audioFiles.manifestUrl }).from(audioFiles);
  return new Set(rows.flatMap((r) => r.url ?? []));
}

/** Replace a source's cached hub show set (delete-all + bulk insert) in one transaction. */
export async function saveHubShows(sourceKey: string, refs: HubShowRef[]): Promise<void> {
  const rows = refs.map((r) => ({ sourceKey, uuid: r.uuid, name: r.name }));
  db.transaction((tx) => {
    tx.delete(hubShows).where(eq(hubShows.sourceKey, sourceKey)).run();
    for (let i = 0; i < rows.length; i += 500) {
      tx.insert(hubShows).values(rows.slice(i, i + 500)).run(); // chunk: stay under SQLite's param cap
    }
  });
}

export async function upsertSource(key: string, title: string, schedule?: string, transcribe = true) {
  await db
    .insert(sources)
    .values({ key, title, schedule, transcribe })
    .onConflictDoUpdate({ target: sources.key, set: { title, schedule, transcribe } });
}

export async function touchSourceRun(key: string) {
  await db.update(sources).set({ lastRunAt: new Date() }).where(eq(sources.key, key));
}

/** When this source last completed a discover run (null = never → first run is full). */
export async function getSourceLastRun(key: string): Promise<Date | null> {
  const [row] = await db.select({ lastRunAt: sources.lastRunAt }).from(sources).where(eq(sources.key, key)).limit(1);
  return row?.lastRunAt ?? null;
}

/** Open a scrape_runs audit row; returns its id to close later. */
export async function startScrapeRun(sourceKey: string): Promise<number> {
  const [row] = await db
    .insert(scrapeRuns)
    .values({ sourceKey, startedAt: new Date(), status: "running" })
    .returning({ id: scrapeRuns.id });
  return row!.id;
}

/** Close runs a previous worker process left open (it was stopped mid-crawl). */
export async function closeInterruptedRuns(): Promise<void> {
  await db
    .update(scrapeRuns)
    .set({ status: "error", error: "interrupted (worker restarted)", finishedAt: new Date() })
    .where(eq(scrapeRuns.status, "running"));
}

/** Close a scrape_runs row with the outcome counts (the "last run diff"). */
export async function finishScrapeRun(
  runId: number,
  outcome: { status: "ok" | "error"; discovered?: number; succeeded?: number; failed?: number; error?: string },
) {
  await db
    .update(scrapeRuns)
    .set({
      finishedAt: new Date(),
      status: outcome.status,
      discovered: outcome.discovered ?? 0,
      succeeded: outcome.succeeded ?? 0,
      failed: outcome.failed ?? 0,
      error: outcome.error ?? null,
    })
    .where(eq(scrapeRuns.id, runId));
}

/** Queue a cover pin; a no-op while one for the same cover is already waiting or running. */
export function enqueueArtwork(artworkId: number) {
  return enqueue("acquire-artwork", { artworkId }, { deduplication: { id: `art-${artworkId}` } });
}

export async function getArtwork(id: number) {
  const [row] = await db.select().from(artworks).where(eq(artworks.id, id)).limit(1);
  return row;
}

export async function setArtworkCid(id: number, ipfsCid: string, width: number, height: number) {
  await db.update(artworks).set({ ipfsCid, width, height }).where(eq(artworks.id, id));
}

export async function forgetArtworkSource(id: number) {
  await db.update(artworks).set({ sourceUrl: null }).where(eq(artworks.id, id));
}

/** Reuse an already-pinned thumbnail when another row shares the same source image. */
export async function findArtworkCidBySource(sourceUrl: string) {
  const [row] = await db
    .select({ ipfsCid: artworks.ipfsCid, width: artworks.width, height: artworks.height })
    .from(artworks)
    .where(and(eq(artworks.sourceUrl, sourceUrl), isNotNull(artworks.ipfsCid)))
    .limit(1);
  return row;
}

/** Queue a pin for every cover that has a source but no CID yet (backfill + self-heal). */
export async function enqueuePendingArtworks(): Promise<number> {
  const rows = await db
    .select({ id: artworks.id })
    .from(artworks)
    .where(and(isNull(artworks.ipfsCid), isNotNull(artworks.sourceUrl)));
  for (const r of rows) await enqueueArtwork(r.id);
  return rows.length;
}

export async function getAudio(audioFileId: number) {
  const [row] = await db
    .select()
    .from(audioFiles)
    .where(eq(audioFiles.id, audioFileId))
    .limit(1);
  return row;
}

export async function setAudioMeta(
  audioFileId: number,
  meta: {
    container?: string;
    codec?: string;
    bitrate?: number;
    durationSec?: number;
    sizeBytes?: number;
    checksum?: string;
  },
) {
  await db.update(audioFiles).set(meta).where(eq(audioFiles.id, audioFileId));
}

export async function setAudioCid(audioFileId: number, ipfsCid: string, sizeBytes: number) {
  await db.update(audioFiles).set({ ipfsCid, sizeBytes }).where(eq(audioFiles.id, audioFileId));
}

export async function setAudioStreamable(audioFileId: number, streamable: boolean) {
  await db.update(audioFiles).set({ streamable }).where(eq(audioFiles.id, audioFileId));
}

/* ===== transcripts ===== */

export async function transcriptExists(audioFileId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: transcripts.id })
    .from(transcripts)
    .where(eq(transcripts.audioFileId, audioFileId))
    .limit(1);
  return !!row;
}

/** Insert a transcript and its chunks atomically; returns the new transcript id. */
export function saveTranscript(
  audioFileId: number,
  showId: number,
  data: {
    lang: string | null;
    model: string;
    text: string;
    segmentsJson: string;
    durationSec: number;
    chunks: { idx: number; startSec: number; endSec: number; text: string }[];
  },
): number {
  return db.transaction((tx) => {
    const [row] = tx
      .insert(transcripts)
      .values({
        audioFileId,
        showId,
        lang: data.lang,
        model: data.model,
        text: data.text,
        segmentsJson: data.segmentsJson,
        durationSec: data.durationSec,
      })
      .returning({ id: transcripts.id })
      .all();
    const transcriptId = row!.id;
    for (const c of data.chunks) {
      tx.insert(transcriptChunks)
        .values({ transcriptId, showId, idx: c.idx, startSec: c.startSec, endSec: c.endSec, text: c.text })
        .run();
    }
    return transcriptId;
  });
}

/** The show a transcript belongs to (for repooling its transcript vector after embedding). */
export async function transcriptShowId(transcriptId: number): Promise<number | null> {
  const [r] = await db
    .select({ showId: transcripts.showId })
    .from(transcripts)
    .where(eq(transcripts.id, transcriptId))
    .limit(1);
  return r?.showId ?? null;
}

/**
 * The newest-broadcast pinned audio without a transcript. Order MATCHES the main page's
 * "Nejnovější" — publishedAt DESC, then createdAt, then id.
 */
export async function nextUntranscribed(opts: {
  /** Audio ids to pass over (claimed or recently failed — see holds.ts). */
  exclude?: number[];
  /** Only files of at most this length (Groq's per-request limit). */
  maxSec?: number;
  /** Only audio added to the archive since then (undefined = the whole backlog). */
  addedSince?: Date;
}) {
  const [row] = await db
    .select({
      id: audioFiles.id,
      showId: audioFiles.showId,
      cid: sql<string>`${audioFiles.ipfsCid}`,
      durationSec: audioFiles.durationSec,
    })
    .from(audioFiles)
    .leftJoin(transcripts, eq(transcripts.audioFileId, audioFiles.id))
    .innerJoin(shows, eq(shows.id, audioFiles.showId))
    .innerJoin(sources, eq(sources.key, shows.sourceKey))
    .where(
      and(
        isNotNull(audioFiles.ipfsCid),
        eq(audioFiles.streamable, true),
        isNull(transcripts.id),
        eq(sources.transcribe, true), // skip sources opted out of transcription
        opts.exclude?.length ? notInArray(audioFiles.id, opts.exclude) : undefined,
        opts.maxSec !== undefined ? lte(audioFiles.durationSec, opts.maxSec) : undefined,
        opts.addedSince ? gte(audioFiles.createdAt, opts.addedSince) : undefined,
      ),
    )
    .orderBy(desc(shows.publishedAt), desc(shows.createdAt), desc(audioFiles.id))
    .limit(1);
  return row ?? null;
}
