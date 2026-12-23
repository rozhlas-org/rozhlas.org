import { beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { audio, el } from "./page.ts";
import { nav, stores } from "./browser.ts";
import type { ShowDetail } from "../src/scripts/api.ts";

const { initPlayer, playFromSlug, RESUME } = await import("../src/scripts/player.ts");
const { getProgress, wireAudioProgress } = await import("../src/scripts/progress.ts");
const { clearQueue, enqueuePart, getQueue } = await import("../src/scripts/queue.ts");
const { findLocal, showParts, updateShow, withParts } = await import("../src/scripts/offline.ts");

const url = (cid: string) => `https://ipfs.rozhlas.org/ipfs/${cid}`;
const file = (cid: string) => ({ container: null, codec: null, durationSec: 1000, sizeBytes: 1000, streamable: true, cid, streamUrl: url(cid), hasTranscript: false });
/** A show with so many díly; "x2" is the file of the second one, "x" the only one. */
const show = (slug: string, parts = 0): ShowDetail => ({
  slug, title: slug, description: null, showName: null, source: "s", publishedAt: null, durationSec: null, artworkUrl: null,
  plays: 0, displays: 0, people: [], categories: [], audio: parts ? [] : [file(slug)],
  parts: Array.from({ length: parts }, (_, i) => ({ idx: i + 1, title: null, durationSec: 1000, audio: file(`${slug}${i + 1}`) })),
});
let archive: Record<string, ShowDetail>;
let slow: Record<string, number>; // ms before the archive answers about a show
let signal: boolean;

const moment = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const press = (id: string) => el(id).dispatchEvent(new Event("click"));
const queue = (slug: string) => enqueuePart(slug, { showTitle: slug, showName: null }, { idx: "single", title: slug });
const now = () => ({ file: audio.src.split("/").pop(), sounds: !audio.paused && !audio.error });

beforeAll(() => {
  wireAudioProgress();
  initPlayer(() => {});
});
let used = 0;
beforeEach(async () => {
  if (!audio.paused) press("player-toggle");
  await moment();
  clearQueue();
  stores.forEach((rows) => rows.clear());
  Object.assign(audio, { plays: () => signal, forgets: false, store: [] });
  [signal, slow, nav.onLine] = [true, {}, true];
  // shows that no test has played before
  used++;
  archive = Object.fromEntries([show(`a${used}`), show(`b${used}`), show(`m${used}`, 3)].map((s) => [s.slug, s]));
  [a, b, m] = Object.keys(archive) as [string, string, string];
  globalThis.fetch = (async (what: string | URL, init?: RequestInit) => {
    if (!signal) throw new TypeError("no network");
    const slug = /\/api\/shows\/([^/]+)$/.exec(String(what))?.[1];
    if (!slug || init?.method === "POST") return new Response("x");
    await moment(slow[slug] ?? 1);
    return archive[slug] ? Response.json(archive[slug]) : new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
});
let a: string, b: string, m: string;

test("what was pressed last plays, not what came last", async () => {
  slow = { [a]: 60 };
  void playFromSlug(a, RESUME);
  await moment(5);
  await playFromSlug(b, RESUME);
  await moment(80);
  expect(now()).toEqual({ file: b, sounds: true });
});

test("another show goes on from where it was left, not from the beginning", async () => {
  await playFromSlug(a, RESUME);
  audio.goOn(300);
  await playFromSlug(b, RESUME);
  await playFromSlug(a, RESUME);
  await moment();
  expect([now().file, audio.currentTime]).toEqual([a, 304]);
});

test("the slider reaches the end also when the length is known late", async () => {
  audio.duration = 0;
  await playFromSlug(a, RESUME);
  await moment();
  audio.duration = 1200;
  audio.say("durationchange");
  expect(el("player-seek").max).toBe("1200");
  audio.duration = 1000;
});

test("paused while a show is on its way, it stays quiet", async () => {
  await playFromSlug(a, RESUME);
  slow = { [b]: 40 };
  void playFromSlug(b, RESUME);
  await moment(5);
  press("player-toggle");
  await moment(60);
  expect(now()).toEqual({ file: a, sounds: false });
});

test("the signal is lost and comes back: it goes on, unless the phone has paused it meanwhile", async () => {
  for (const paused of [false, true]) {
    await playFromSlug(paused ? b : a, RESUME);
    signal = false;
    audio.breakQuietly();
    await moment(800);
    if (paused) audio.pause(); // headphones pulled out
    signal = true;
    window.dispatchEvent(new Event("online"));
    await moment();
    expect(now()).toEqual({ file: paused ? b : a, sounds: !paused });
  }
});

test("Chrome's own pause at a break-down isn't anybody's wish", async () => {
  await playFromSlug(a, RESUME);
  signal = false;
  audio.breakDown();
  await moment(80);
  signal = true;
  window.dispatchEvent(new Event("online"));
  await moment();
  expect(now()).toEqual({ file: a, sounds: true });
});

test("a díl that Firefox cut short isn't over: not heard to the end, and the next one doesn't start", async () => {
  await playFromSlug(m, 1);
  signal = false;
  audio.breakQuietly();
  setSystemTime(Date.now() + 10_000); // the place is written down once in five seconds
  audio.goOn(8);
  setSystemTime(Date.now() + 10_000);
  audio.end();
  setSystemTime();
  await moment();
  expect(now().file).toBe(`${m}1`);
  expect(getProgress(`${m}#1`)).toMatchObject({ done: false, t: 10 });
});

test("one díl follows another, and then what is in the queue", async () => {
  queue(a);
  await playFromSlug(m, 2);
  audio.end();
  await moment();
  expect(now()).toEqual({ file: `${m}3`, sounds: true });
  audio.end();
  await moment();
  expect(now()).toEqual({ file: a, sounds: true });
  expect(getQueue()).toEqual([]);
});

test("at the end the queue doesn't push aside a show that is on its way", async () => {
  await playFromSlug(a, RESUME);
  archive.queued = show("queued");
  queue("queued");
  slow = { [b]: 40 };
  void playFromSlug(b, RESUME);
  await moment(5);
  audio.end();
  await moment(60);
  expect(now()).toEqual({ file: b, sounds: true });
  expect(getQueue()).toHaveLength(1);
});

test("what is over plays again from its own page, though something waits in the queue; the bar goes on with the queue", async () => {
  await playFromSlug(a, RESUME);
  nav.onLine = signal = false; // so the queue can't go on
  queue(b);
  audio.end();
  await moment();
  expect(now().sounds).toBe(false);
  nav.onLine = signal = true;
  await playFromSlug(a, RESUME);
  expect([now(), audio.currentTime]).toEqual([{ file: a, sounds: true }, 2]);
  nav.onLine = signal = false;
  audio.end();
  await moment();
  nav.onLine = signal = true;
  press("player-toggle");
  await moment();
  expect(now()).toEqual({ file: b, sounds: true });
});

test("a passage chosen in a recording that isn't coming doesn't move another one", async () => {
  let come = (_: boolean) => {};
  audio.plays = () => new Promise((r) => (come = r));
  void playFromSlug(m, 1, 80);
  await moment();
  audio.plays = () => true;
  await playFromSlug(a, RESUME);
  come(true);
  await moment();
  expect([now().file, audio.currentTime]).toEqual([a, 2]);
  await playFromSlug(m, 1, 80);
  await moment();
  expect(audio.currentTime).toBe(82);
});

test("with no connection a show's button plays a díl that is here, not the one in the player", async () => {
  await playFromSlug(m, 3);
  press("player-toggle");
  await updateShow(m, () =>
    withParts({ slug: m, title: m, showName: null, artworkUrl: null, source: "s", durationSec: null, savedAt: 1, detail: archive[m] }, showParts(archive[m]!).slice(1, 2)),
    { key: `${m}2`, blob: new Blob(["x"]) },
  );
  await findLocal([url(`${m}2`)]);
  nav.onLine = signal = false;
  audio.plays = (src) => src.startsWith("blob:");
  audio.breakQuietly(); // though it says that it has something to play
  await playFromSlug(m, RESUME);
  await moment();
  expect(audio.src).toStartWith("blob:");
  expect(now().sounds).toBe(true);
  await playFromSlug(m, RESUME); // and once more stops it
  expect(now().sounds).toBe(false);
});
