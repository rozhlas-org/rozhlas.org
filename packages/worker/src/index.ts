import { Worker, type Job, type Processor } from "bullmq";
import { createLogger } from "@rozhlas/core";
import { connection, QUEUE_NAMES, type QueueName } from "@rozhlas/jobs";
import { buildProcessors } from "./processors.ts";
import { closeInterruptedRuns } from "./repo.ts";
import { setupSchedules } from "./scheduler.ts";

const log = createLogger("worker");

const processors = await buildProcessors();

const concurrency: Partial<Record<QueueName, number>> = {
  // One ffmpeg pulls hundreds of segments; six at once drew 429s from the radio's CDN.
  // Three still clear a day's new audio in minutes.
  "acquire-audio": 3,
  "acquire-artwork": 4,
  "ipfs-add": 4,
  "embed-transcript": 2,
  // Single self-pacing consumer — the audio-seconds/hour rate gate is the ceiling,
  // not parallelism; concurrency 1 keeps the rate window race-free.
  "groq-backfill": 1,
};

// Long-running jobs need a longer lock than BullMQ's 30s default, or a busy event
// loop (a big discover save of thousands of rows, or minutes-long ffmpeg) misses a
// lock renewal and the job is wrongly declared "stalled" and killed.
const lockDuration: Partial<Record<QueueName, number>> = {
  discover: 900_000, // 15 min — a full-archive save is thousands of synchronous upserts
  "acquire-audio": 360_000, // 6 min — ffmpeg assembly can run minutes
};

function fallback(name: QueueName): Processor {
  return async (job: Job) => {
    log.warn(`no processor registered for ${name}`, { jobId: job.id });
    return { unhandled: name };
  };
}

await closeInterruptedRuns(); // before this process can start a run of its own

const workers = QUEUE_NAMES.map((name) => {
  const w = new Worker(name, processors[name] ?? fallback(name), {
    connection,
    concurrency: concurrency[name] ?? 5,
    ...(lockDuration[name] ? { lockDuration: lockDuration[name] } : {}),
  });
  w.on("completed", (job) => log.debug(`${name} completed`, { jobId: job.id }));
  w.on("failed", (job, err) =>
    log.error(`${name} failed`, { jobId: job?.id, err: err.message }),
  );
  return w;
});

await setupSchedules();
log.info("worker started", { queues: QUEUE_NAMES.length });

async function shutdown(signal: string) {
  log.info("shutting down", { signal });
  await Promise.all(workers.map((w) => w.close()));
  await connection.quit();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
