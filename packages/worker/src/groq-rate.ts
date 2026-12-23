// Self-pacing for the Groq free tier, which meters each model separately. A Redis sorted set
// per model holds the audio-seconds sent in the trailing day (score = ms timestamp); the tick
// keeps the hourly and daily sums under our ceilings (config), and a 429 pauses that model for
// exactly as long as Groq asks. Concurrency-1 consumer → no reservation race.

import { config } from "@rozhlas/core";
import { connection } from "@rozhlas/jobs";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const windowKey = (model: string) => `groq:window:${model}`;
const cooldownKey = (model: string) => `groq:cooldown:${model}`;

/** Audio-seconds we may send to `model` now; 0 while it's cooling down after a 429. */
export async function groqRoom(model: string): Promise<number> {
  if (await connection.exists(cooldownKey(model))) return 0;
  const now = Date.now();
  await connection.zremrangebyscore(windowKey(model), 0, now - DAY_MS);
  let hour = 0;
  let day = 0;
  for (const member of await connection.zrange(windowKey(model), 0, -1)) {
    const [at, seconds] = member.split(":").map(Number); // "<ms>:<seconds>"
    day += seconds!;
    if (at! > now - HOUR_MS) hour += seconds!;
  }
  return Math.max(0, Math.min(config.GROQ_AUDIO_SECONDS_PER_HOUR - hour, config.GROQ_AUDIO_SECONDS_PER_DAY - day));
}

export async function groqRecordUsage(model: string, seconds: number): Promise<void> {
  const now = Date.now();
  await connection.zadd(windowKey(model), now, `${now}:${Math.round(seconds)}`);
}

/** After a 429, leave `model` alone for `ms`. */
export async function groqSetCooldown(model: string, ms: number): Promise<void> {
  await connection.set(cooldownKey(model), "1", "PX", ms);
}
