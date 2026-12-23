// Entrypoint of the `transcriber` container: local faster-whisper, one file at a time, newest
// broadcast first. It lives outside the worker because whisper takes every core it is given —
// inside it, BullMQ's event loop starved and jobs stalled across all queues. Here Compose caps
// the CPU and gives it the lowest weight.
//
// Covers new audio (TRANSCRIBE_NEW_DAYS); the old backlog only with TRANSCRIBE_BACKFILL=true.

import { setTimeout as sleep } from "node:timers/promises";
import { config, createLogger } from "@rozhlas/core";
import { connection } from "@rozhlas/jobs";
import { ipfs } from "@rozhlas/ipfs";
import { transcribeAudio } from "@rozhlas/media";
import { held, hold, release } from "./holds.ts";
import { nextUntranscribed } from "./repo.ts";
import { storeTranscription } from "./store-transcription.ts";

const log = createLogger("transcriber");

const DAY_MS = 86_400_000;
const IDLE_MS = 5 * 60_000; // nothing to do → look again in a while
const MAX_RUN_MS = 5 * 3_600_000; // a 3 h programme on a busy box
const SKIP_MS = 7 * DAY_MS;
const MAX_BACKOFF_MS = 30 * 60_000;

const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => stop.abort());
const pause = (ms: number) => sleep(ms, undefined, { signal: stop.signal }).catch(() => {});

log.info("transcriber started", { model: config.WHISPER_MODEL, threads: config.WHISPER_THREADS });
let failures = 0;
while (!stop.signal.aborted) {
  const next = await nextUntranscribed({
    exclude: await held("claim", "skip:local"),
    addedSince: config.TRANSCRIBE_BACKFILL ? undefined : new Date(Date.now() - config.TRANSCRIBE_NEW_DAYS * DAY_MS),
  });
  if (!next || !(await hold("claim", next.id, MAX_RUN_MS + 60_000))) {
    await pause(IDLE_MS);
    continue;
  }
  const t0 = Date.now();
  try {
    const t = await transcribeAudio(ipfs.gatewayFor(next.cid), `af${next.id}`, {
      signal: stop.signal,
      timeoutMs: MAX_RUN_MS,
    });
    const stored = await storeTranscription(next.id, next.showId, t);
    failures = 0;
    log.info("transcribed", {
      audioFileId: next.id,
      ...stored,
      audioSec: t.durationSec,
      speed: Number((t.durationSec / ((Date.now() - t0) / 1000)).toFixed(2)),
    });
  } catch (err) {
    if (stop.signal.aborted) break;
    await hold("skip:local", next.id, SKIP_MS);
    log.error("transcription failed", { audioFileId: next.id, err: String(err).slice(0, 500) });
    // Back off, so an outage (gateway down, model missing) doesn't skip through every file.
    await pause(Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** failures++));
  } finally {
    await release("claim", next.id);
  }
}
log.info("transcriber stopped");
await connection.quit();
process.exit(0);
