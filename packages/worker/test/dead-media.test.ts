import { expect, test } from "bun:test";
import type { ScrapedShow } from "@rozhlas/scrapers";
import { dropDeadMedia } from "../src/dead-media.ts";

const media = (url: string) => ({ kind: "file" as const, url });
const asked: string[] = [];
const fetchFn = (async (url: string) => {
  asked.push(url);
  if (url === "timeout") throw new Error("timed out");
  return new Response(null, { status: url.startsWith("dead") ? 404 : url === "busy" ? 503 : 200 });
}) as unknown as typeof fetch;

test("drops only new audio that is definitely gone", async () => {
  const scraped: ScrapedShow[] = [
    { sourceId: "serial", title: "Seriál", parts: ["dead1", "ok", "dead-known", "busy", "timeout"].map((u) => ({ media: media(u) })) },
    { sourceId: "all-dead", title: "Prázdný seriál", parts: [{ media: media("dead2") }] },
    { sourceId: "single-dead", title: "Pořad", media: media("dead3") },
    { sourceId: "single", title: "Pořad", media: media("ok2") },
  ];
  const { shows, dropped } = await dropDeadMedia(scraped, new Set(["dead-known"]), fetchFn);
  expect(dropped).toBe(3);
  expect(shows.map((s) => s.sourceId)).toEqual(["serial", "single"]);
  expect(shows[0]!.parts!.map((p) => p.media.url)).toEqual(["ok", "dead-known", "busy", "timeout"]);
  expect(asked).not.toContain("dead-known");
});
