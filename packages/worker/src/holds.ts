import { connection } from "@rozhlas/jobs";

/**
 * Time-limited "leave this audio alone" marks. Two processes pick files to transcribe — the
 * Groq tick in the worker and local whisper in its own container — so the marks live in Redis:
 * one sorted set per kind, member = audio file id, score = when the mark expires.
 */
export type Hold =
  | "claim" // being transcribed right now, by either
  | "skip:groq" // Groq failed on it lately — let its cursor move on
  | "skip:local"; // same for local whisper

const key = (kind: Hold) => `transcribe:${kind}`;

/** Mark `id` for `ms`. False if it's already marked (someone else claimed it). */
export async function hold(kind: Hold, id: number, ms: number): Promise<boolean> {
  const now = Date.now();
  await connection.zremrangebyscore(key(kind), 0, now);
  return (await connection.zadd(key(kind), "NX", now + ms, String(id))) === 1;
}

export async function release(kind: Hold, id: number): Promise<void> {
  await connection.zrem(key(kind), String(id));
}

/** Ids currently marked with any of `kinds`. */
export async function held(...kinds: Hold[]): Promise<number[]> {
  const now = Date.now();
  const lists = await Promise.all(kinds.map((k) => connection.zrangebyscore(key(k), now, "+inf")));
  return lists.flat().map(Number);
}
