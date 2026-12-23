import { UnrecoverableError, type Job } from "bullmq";
import { config, createLogger, recomputeShowTranscriptEmbedding } from "@rozhlas/core";
import { enqueue, type JobData, type QueueName } from "@rozhlas/jobs";
import { getScraper, createScrapeCtx } from "@rozhlas/scrapers";
import {
  acquireAudio,
  discardTemp,
  makeThumbnail,
  groqTranscribe,
  groqEnabled,
  GroqRateLimitError,
  SourceGoneError,
} from "@rozhlas/media";
import { ipfs } from "@rozhlas/ipfs";
import { getProvider, embedShows, embedTranscriptChunks } from "@rozhlas/embeddings";
import * as repo from "./repo.ts";
import { saveShow } from "./save-show.ts";
import { dropDeadMedia } from "./dead-media.ts";
import { groqRoom, groqRecordUsage, groqSetCooldown } from "./groq-rate.ts";
import { held, hold, release } from "./holds.ts";
import { storeTranscription } from "./store-transcription.ts";

const log = createLogger("worker:pipeline");

// A CDN that answers 429 stays angry for minutes: spread the retries over about an hour (the
// default five are spent in 75 s). Later discover runs re-queue whatever is still missing, so
// skip audio that already has a job waiting or running.
const enqueueAcquire = (audioFileId: number) =>
  enqueue(
    "acquire-audio",
    { audioFileId },
    {
      attempts: 8,
      backoff: { type: "exponential", delay: 30_000 },
      deduplication: { id: `acq-${audioFileId}` },
    },
  );

// Every díl of a serial asks for the same show; wait a minute and embed it once.
const enqueueIndex = (showId: number) =>
  enqueue("index", { showId }, { delay: 60_000, deduplication: { id: `index-${showId}` } });

// Hard ceiling for a discover crawl; on timeout the crawler returns its partial
// results so the job always completes (no more wedged, never-ending runs).
const DISCOVER_HARD_MS = 20 * 60_000; // explicit shows land first; give the hub crawl more time

/** discover → upsert shows + audio rows, enqueue acquire for anything not yet pinned. */
async function discover(job: Job<JobData["discover"]>) {
  const { sourceKey, limit, options, sinceHours, refreshHub } = job.data;
  const scraper = getScraper(sourceKey);
  // Incremental: once a source has had a full run, scheduled runs fetch only the
  // recent window (now−sinceHours). First run (no lastRunAt) and manual backfills
  // (no sinceHours) crawl in full. The window overlaps the cron interval so nothing
  // is missed; saves are upsert-only so a partial run never drops history.
  const lastRun = sinceHours ? await repo.getSourceLastRun(sourceKey) : null;
  const since = sinceHours && lastRun ? new Date(Date.now() - sinceHours * 3_600_000) : undefined;
  // Watchdog: a hung crawl must never freeze the job forever. On timeout the
  // signal aborts and the crawler returns what it has so far (graceful partial).
  const ac = new AbortController();
  const watchdog = setTimeout(() => ac.abort(), DISCOVER_HARD_MS);
  // Heartbeat while crawling so the job shows live progress in Bull Board.
  const ctx = createScrapeCtx({
    log: log.child(sourceKey),
    limit,
    options,
    since,
    signal: ac.signal,
    onProgress: (p) => void job.updateProgress({ stage: "crawl", ...p }),
    // Hub sources: reuse the cached resolved-show set; re-enumerate only on demand.
    hubCache: {
      get: () => repo.getHubShows(sourceKey),
      save: (shows) => repo.saveHubShows(sourceKey, shows),
    },
    refreshHub,
  });
  log.info("discover start", { sourceKey, mode: since ? `incremental since ${since.toISOString()}` : "full" });
  const runId = await repo.startScrapeRun(sourceKey);

  try {
    await job.updateProgress({ stage: "crawl", found: 0, fetched: 0 });
    const crawled = await scraper.discover(ctx);
    clearTimeout(watchdog); // crawl finished (or returned partial on abort)
    const { shows: scraped, dropped } = await dropDeadMedia(crawled, await repo.knownMediaUrls(), ctx.fetch);
    if (dropped) log.info("skipped audio gone from the source", { sourceKey, dropped });
    let enqueued = 0;
    let mirrored = 0;
    for (const [i, s] of scraped.entries()) {
      if (i % 25 === 0) {
        await job.updateProgress({ stage: "save", saved: i, total: scraped.length });
        // Yield so the worker's lock-renewal timer can fire — a tight loop of
        // thousands of synchronous SQLite saves would otherwise stall the job.
        await new Promise<void>((r) => setImmediate(r));
      }
      const saved = saveShow(sourceKey, s);
      if (saved.mirrored) {
        mirrored++; // already owned by another source (station mirror)
        continue;
      }
      for (const audioFileId of saved.acquire) await enqueueAcquire(audioFileId);
      enqueued += saved.acquire.length;
      if (saved.artworkId !== null) await repo.enqueueArtwork(saved.artworkId);
      if (saved.textChanged) await enqueueIndex(saved.showId); // its embedding is of the old text
    }
    await repo.touchSourceRun(sourceKey);
    // discovered = shows seen this run; succeeded = NEW audio queued (the "diff").
    await repo.finishScrapeRun(runId, { status: "ok", discovered: scraped.length, succeeded: enqueued });
    await job.updateProgress({ stage: "done", found: scraped.length, enqueued });
    log.info("discover done", { sourceKey, shows: scraped.length, enqueued, mirrored });
    return { shows: scraped.length, enqueued, mirrored };
  } catch (err) {
    clearTimeout(watchdog);
    await repo.finishScrapeRun(runId, { status: "error", error: String(err).slice(0, 500) });
    throw err;
  }
}

// Hard ceiling for a single acquire job; the watchdog aborts the download/ffmpeg
// so a wedged source fails → retries instead of holding a worker slot forever.
const ACQUIRE_HARD_MS = 5 * 60_000;

/** acquire-audio → download mp3 / ffmpeg-assemble m4s, probe, store metadata. */
async function acquire(job: Job<JobData["acquire-audio"]>) {
  const { audioFileId } = job.data;
  const audio = await repo.getAudio(audioFileId);
  if (!audio?.manifestUrl) throw new Error(`audio ${audioFileId}: no manifest url`);

  const ac = new AbortController();
  const watchdog = setTimeout(() => ac.abort(), ACQUIRE_HARD_MS);
  // Hard backstop: if acquireAudio doesn't return shortly after the abort (e.g. a
  // hung ffmpeg whose kill doesn't unblock the awaits), reject anyway so the slot
  // frees and the job retries instead of wedging forever (the AbortController
  // watchdog alone proved insufficient).
  let bomb: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, rej) => {
    bomb = setTimeout(() => rej(new Error("acquire timed out")), ACQUIRE_HARD_MS + 30_000);
  });
  try {
    await job.updateProgress({ stage: "start", percent: 0 });
    const acquired = await Promise.race([
      acquireAudio(
        { kind: (audio.manifestKind as "file" | "dash" | "hls") ?? "file", url: audio.manifestUrl },
        `af${audioFileId}`,
        {
          signal: ac.signal,
          // Surface real download progress (and a heartbeat) into Bull Board.
          onProgress: (p) => void job.updateProgress(p),
        },
      ),
      deadline,
    ]);
    await repo.setAudioMeta(audioFileId, {
      container: acquired.container,
      codec: acquired.codec,
      bitrate: acquired.bitrate,
      durationSec: acquired.durationSec,
      sizeBytes: acquired.sizeBytes,
      checksum: acquired.checksum,
    });
    await job.updateProgress({ stage: "done", percent: 100 });
    // Propagate the re-acquire marker so a second lost staging file hard-fails
    // (loop guard) instead of bouncing between acquire and ipfs-add forever.
    await enqueue("ipfs-add", {
      audioFileId,
      tempPath: acquired.path,
      retryMissing: job.data.fromReacquire,
    });
    return { path: acquired.path, sizeBytes: acquired.sizeBytes, codec: acquired.codec };
  } catch (err) {
    throw err instanceof SourceGoneError ? new UnrecoverableError(err.message) : err; // gone → don't retry
  } finally {
    clearTimeout(watchdog);
    if (bomb) clearTimeout(bomb);
  }
}

/** ipfs-add → pin to Kubo, record CID, delete the temp file (audio never kept on disk). */
async function ipfsAdd(job: Job<JobData["ipfs-add"]>) {
  const { audioFileId, tempPath, retryMissing } = job.data;
  let cid: string;
  let size: number;
  try {
    ({ cid, size } = await ipfs.addFile(tempPath));
  } catch (err) {
    // The staged file is gone — typically a worker restart wiped it between
    // acquire-audio and ipfs-add (now mitigated by the persistent staging dir).
    // Re-acquire once rather than hard-failing; `retryMissing` guards the loop.
    const missing = (err as { code?: string })?.code === "ENOENT" || /ENOENT/.test(String(err));
    if (missing && !retryMissing) {
      log.warn("ipfs-add: staged file missing, re-acquiring", { audioFileId, tempPath });
      await enqueue("acquire-audio", { audioFileId, fromReacquire: true });
      return { requeued: true };
    }
    throw err;
  }
  await repo.setAudioCid(audioFileId, cid, size);
  await discardTemp(tempPath);
  await enqueue("ipfs-verify", { audioFileId });
  log.info("pinned", { audioFileId, cid });
  return { cid };
}

// Cover images are full-resolution originals (often 1–5 MB) but only ever shown
// as thumbnails. Fetch, resize to a small WebP, pin, and store the CID so the
// site serves a ~30 KB file from our gateway instead of a multi-MB original.
const ARTWORK_HARD_MS = 60_000;

/** acquire-artwork → resize a show's cover to a small WebP, pin to IPFS, store CID. */
async function acquireArtwork(job: Job<JobData["acquire-artwork"]>) {
  const { artworkId } = job.data;
  const art = await repo.getArtwork(artworkId);
  if (!art?.sourceUrl) return { skipped: "no-source" };
  if (art.ipfsCid) return { skipped: "already-pinned" };

  // Many shows share a cover (programme art, default placeholders). If the same
  // source image is already pinned, reuse its CID — no re-download/resize/pin.
  const dup = await repo.findArtworkCidBySource(art.sourceUrl);
  if (dup?.ipfsCid) {
    await repo.setArtworkCid(artworkId, dup.ipfsCid, dup.width ?? 0, dup.height ?? 0);
    return { cid: dup.ipfsCid, deduped: true };
  }

  const ac = new AbortController();
  const watchdog = setTimeout(() => ac.abort(), ARTWORK_HARD_MS);
  try {
    const thumb = await makeThumbnail(art.sourceUrl, `art${artworkId}`, { signal: ac.signal });
    try {
      const { cid } = await ipfs.addFile(thumb.path);
      await repo.setArtworkCid(artworkId, cid, thumb.width, thumb.height);
      log.info("artwork pinned", { artworkId, cid, bytes: thumb.sizeBytes });
      return { cid, bytes: thumb.sizeBytes };
    } finally {
      await discardTemp(thumb.path); // never keep image files on disk (same rule as audio)
    }
  } catch (err) {
    if (!(err instanceof SourceGoneError)) throw err;
    // Forget the dead link: the site then shows its placeholder instead of a broken image.
    await repo.forgetArtworkSource(artworkId);
    return { skipped: "gone" };
  } finally {
    clearTimeout(watchdog);
  }
}

/** ipfs-verify → confirm the CID streams through the gateway (range request). */
async function ipfsVerify(job: Job<JobData["ipfs-verify"]>) {
  const { audioFileId } = job.data;
  const audio = await repo.getAudio(audioFileId);
  if (!audio?.ipfsCid) throw new Error(`audio ${audioFileId}: no cid`);
  const v = await ipfs.verifyStreamable(audio.ipfsCid);
  await repo.setAudioStreamable(audioFileId, v.streamable);
  if (v.streamable) {
    await enqueueIndex(audio.showId);
    // Transcription isn't queued: both transcribers pull the newest untranscribed audio.
  }
  return v;
}

/** index → FTS is trigger-maintained; here we add the vector embedding (Phase 4). */
async function index(job: Job<JobData["index"]>) {
  const { showId } = job.data;
  try {
    await embedShows(getProvider(), { showIds: [showId] });
  } catch (err) {
    log.warn("embed failed (search still works via FTS)", { showId, err: String(err) });
  }
  return { showId, embedded: true };
}

/** Reserved stages (detail-page sources / tag embedding) — Phase 2/3. */
async function reserved(name: QueueName) {
  return async (job: Job) => {
    log.debug(`${name} reserved — skipping`, { jobId: job.id });
    return { skipped: name };
  };
}

// Groq free tier: one file per tick, newest broadcast first, self-paced per model. Files over
// its per-request limit are left to local whisper (transcriber.ts).
const GROQ_TICK_HARD_MS = 12 * 60_000;
const GROQ_SKIP_MS = 7 * 86_400_000;

async function groqBackfillTick(_job: Job<JobData["groq-backfill"]>) {
  if (!groqEnabled()) return { skipped: "disabled" };
  for (const model of config.GROQ_STT_MODELS) {
    const room = await groqRoom(model);
    if (room === 0) continue;
    const next = await repo.nextUntranscribed({
      exclude: await held("claim", "skip:groq"),
      maxSec: config.GROQ_AUDIO_SECONDS_PER_HOUR,
    });
    if (!next) return { skipped: "drained" };
    if (next.durationSec! > room) continue; // wait for room instead of jumping to a shorter, older file
    if (await hold("claim", next.id, GROQ_TICK_HARD_MS + 60_000)) return groqTranscribeOne(model, next);
  }
  return { skipped: "rate" };
}

async function groqTranscribeOne(
  model: string,
  audio: NonNullable<Awaited<ReturnType<typeof repo.nextUntranscribed>>>,
) {
  const audioFileId = audio.id;
  try {
    const t = await groqTranscribe(ipfs.gatewayFor(audio.cid), `af${audioFileId}`, {
      model,
      timeoutMs: GROQ_TICK_HARD_MS,
    });
    await groqRecordUsage(model, audio.durationSec!);
    const r = await storeTranscription(audioFileId, audio.showId, t);
    log.info("groq transcribed", { audioFileId, model, ...r });
    return { audioFileId, model, ...r };
  } catch (err) {
    if (err instanceof GroqRateLimitError) {
      const ms = err.retryAfterMs ?? config.GROQ_COOLDOWN_MS;
      await groqSetCooldown(model, ms);
      log.warn("groq 429 — cooling down", { audioFileId, model, ms, err: err.message });
      return { skipped: "429", model };
    }
    await hold("skip:groq", audioFileId, GROQ_SKIP_MS); // let the cursor move on
    log.error("groq failed", { audioFileId, model, err: String(err).slice(0, 500) });
    return { skipped: "error", audioFileId, model };
  } finally {
    await release("claim", audioFileId);
  }
}

/** embed-transcript → embed a transcript's chunks into the vector store (Voyage), then repool the
 *  show's transcript vector (mean of all its embedded chunks) for transcript-based similarity. */
async function embedTranscript(job: Job<JobData["embed-transcript"]>) {
  const { transcriptId } = job.data;
  const provider = getProvider();
  const r = await embedTranscriptChunks(provider, { transcriptId });
  // Repool this show even when 0 new chunks embedded — a sibling part may have just finished,
  // and the pool must reflect ALL the show's embedded chunks (atomic; safe under concurrency 2).
  const showId = await repo.transcriptShowId(transcriptId);
  if (showId != null) recomputeShowTranscriptEmbedding(showId, provider.id, provider.dims);
  log.info("embedded transcript", { transcriptId, showId, ...r });
  return r;
}

export async function buildProcessors(): Promise<
  Partial<Record<QueueName, (job: Job<any>) => Promise<unknown>>>
> {
  return {
    discover,
    "acquire-audio": acquire,
    "acquire-artwork": acquireArtwork,
    "ipfs-add": ipfsAdd,
    "ipfs-verify": ipfsVerify,
    index,
    "groq-backfill": groqBackfillTick,
    "embed-transcript": embedTranscript,
    "fetch-metadata": await reserved("fetch-metadata"),
    "extract-tags": await reserved("extract-tags"),
  };
}
