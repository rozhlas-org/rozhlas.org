// Operator statistics for the admin dashboard. Pure read queries over SQLite +
// live BullMQ queue counts. Kept separate from rendering so it can also back a
// JSON endpoint (/admin/stats.json) for auto-refresh.
import { sql, count, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db, schema } from "@rozhlas/core";
import { allQueues, connection, type QueueName } from "@rozhlas/jobs";
import { artworkForShows } from "../queries.ts";

const { shows, audioFiles, sources, scrapeRuns, showEmbeddings, people } = schema;

/** What the overview calls recent. */
export const RECENT_MS = 24 * 3_600_000;

const scalar = async (q: Promise<{ v: number | null }[]>): Promise<number> =>
  Number((await q)[0]?.v ?? 0);

export interface CatalogStats {
  shows: number;
  showsStreamable: number;
  programmes: number;
  people: number;
  audioTotal: number;
  audioPinned: number;
  audioStreamable: number;
  audioPending: number;
  storageBytes: number;
  embedded: number;
}

export async function catalogStats(): Promise<CatalogStats> {
  const [
    showsN,
    programmes,
    peopleN,
    showsStreamable,
    audioTotal,
    audioPinned,
    audioStreamable,
    audioPending,
    storageBytes,
    embedded,
  ] = await Promise.all([
    scalar(db.select({ v: count() }).from(shows)),
    scalar(
      db
        .select({ v: sql<number>`count(distinct ${shows.showName})` })
        .from(shows)
        .where(isNotNull(shows.showName)),
    ),
    scalar(db.select({ v: count() }).from(people)),
    scalar(
      db
        .select({ v: sql<number>`count(distinct ${audioFiles.showId})` })
        .from(audioFiles)
        .where(eq(audioFiles.streamable, true)),
    ),
    scalar(db.select({ v: count() }).from(audioFiles)),
    scalar(db.select({ v: count() }).from(audioFiles).where(isNotNull(audioFiles.ipfsCid))),
    scalar(db.select({ v: count() }).from(audioFiles).where(eq(audioFiles.streamable, true))),
    scalar(db.select({ v: count() }).from(audioFiles).where(isNull(audioFiles.ipfsCid))),
    scalar(
      db
        .select({ v: sql<number>`coalesce(sum(${audioFiles.sizeBytes}), 0)` })
        .from(audioFiles)
        .where(isNotNull(audioFiles.ipfsCid)),
    ),
    scalar(db.select({ v: count() }).from(showEmbeddings)),
  ]);

  return {
    shows: showsN,
    showsStreamable,
    programmes,
    people: peopleN,
    audioTotal,
    audioPinned,
    audioStreamable,
    audioPending,
    storageBytes,
    embedded,
  };
}

export interface SourceStat {
  key: string;
  title: string | null;
  enabled: boolean;
  schedule: string | null;
  lastRunAt: Date | null;
  shows: number;
}

export async function sourceStats(): Promise<SourceStat[]> {
  const rows = await db
    .select({ key: sources.key, title: sources.title, enabled: sources.enabled, schedule: sources.schedule, lastRunAt: sources.lastRunAt })
    .from(sources)
    .orderBy(sources.key);
  const counts = await db
    .select({ sourceKey: shows.sourceKey, c: count() })
    .from(shows)
    .groupBy(shows.sourceKey);
  const byKey = new Map(counts.map((r) => [r.sourceKey, Number(r.c)]));
  return rows.map((r) => ({ ...r, shows: byKey.get(r.key) ?? 0 }));
}

export interface RunRow {
  id: number;
  sourceKey: string;
  title: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  status: string;
  discovered: number;
  succeeded: number;
  failed: number;
  error: string | null;
}

/** Runs of the last 24 hours, newest first, and the last one there was if that's none. There's no
 *  index on the start; ids grow with it, and a thousand runs is several days of them. */
export async function recentRuns(): Promise<{ runs: RunRow[]; lastAt: Date | null }> {
  const rows = await db
    .select({
      id: scrapeRuns.id,
      sourceKey: scrapeRuns.sourceKey,
      title: sources.title,
      startedAt: scrapeRuns.startedAt,
      finishedAt: scrapeRuns.finishedAt,
      status: scrapeRuns.status,
      discovered: scrapeRuns.discovered,
      succeeded: scrapeRuns.succeeded,
      failed: scrapeRuns.failed,
      error: scrapeRuns.error,
    })
    .from(scrapeRuns)
    .leftJoin(sources, eq(sources.key, scrapeRuns.sourceKey))
    .orderBy(desc(scrapeRuns.id))
    .limit(1000);
  const since = Date.now() - RECENT_MS;
  return { runs: rows.filter((r) => r.startedAt.getTime() > since), lastAt: rows[0]?.startedAt ?? null };
}

export interface QueueStat {
  name: QueueName;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  /** of those, in the last 24 hours (failed jobs are kept for a month) */
  failedLately: number;
  delayed: number;
}

export async function queueStats(): Promise<QueueStat[]> {
  return Promise.all(
    allQueues().map(async (q) => {
      const c = await q.getJobCounts("waiting", "active", "completed", "failed", "delayed");
      // BullMQ keeps failed jobs in a set ordered by when they failed.
      const failedLately = await connection.zcount(q.toKey("failed"), Date.now() - RECENT_MS, "+inf");
      return {
        name: q.name as QueueName,
        waiting: c.waiting ?? 0,
        active: c.active ?? 0,
        completed: c.completed ?? 0,
        failed: c.failed ?? 0,
        failedLately,
        delayed: c.delayed ?? 0,
      };
    }),
  );
}

export interface RecentShow {
  slug: string;
  title: string;
  showName: string | null;
  sourceKey: string;
  createdAt: Date;
  artworkUrl: string | null;
}

export async function recentShows(limit = 8): Promise<RecentShow[]> {
  const rows = await db
    .select({ id: shows.id, slug: shows.slug, title: shows.title, showName: shows.showName, sourceKey: shows.sourceKey, createdAt: shows.createdAt })
    .from(shows)
    .orderBy(desc(shows.createdAt))
    .limit(limit);
  const art = await artworkForShows(rows.map((r) => r.id));
  return rows.map(({ id, ...r }) => ({ ...r, artworkUrl: art.get(id) ?? null }));
}

export interface RecentPin {
  title: string;
  slug: string;
  cid: string | null;
  sizeBytes: number | null;
  streamable: boolean;
  at: Date;
}

export async function recentlyPinned(limit = 8): Promise<RecentPin[]> {
  return db
    .select({
      title: shows.title,
      slug: shows.slug,
      cid: audioFiles.ipfsCid,
      sizeBytes: audioFiles.sizeBytes,
      streamable: audioFiles.streamable,
      at: audioFiles.updatedAt,
    })
    .from(audioFiles)
    .innerJoin(shows, eq(audioFiles.showId, shows.id))
    .where(isNotNull(audioFiles.ipfsCid))
    .orderBy(desc(audioFiles.updatedAt))
    .limit(limit);
}

export interface DashboardData {
  catalog: CatalogStats;
  sources: SourceStat[];
  runs: RunRow[];
  lastRunAt: Date | null;
  queues: QueueStat[];
  recentShows: RecentShow[];
  recentPins: RecentPin[];
  generatedAt: string;
}

export async function dashboardData(): Promise<DashboardData> {
  const [catalog, src, { runs, lastAt }, queues, rShows, rPins] = await Promise.all([
    catalogStats(),
    sourceStats(),
    recentRuns(),
    queueStats(),
    recentShows(),
    recentlyPinned(),
  ]);
  return {
    catalog,
    sources: src,
    runs,
    lastRunAt: lastAt,
    queues,
    recentShows: rShows,
    recentPins: rPins,
    generatedAt: new Date().toISOString(),
  };
}
