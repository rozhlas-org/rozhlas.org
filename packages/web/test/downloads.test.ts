import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { device, nav, online, stores } from "./browser.ts";
import type { ShowDetail } from "../src/scripts/api.ts";
import type { Step } from "../src/scripts/downloads.ts";

const { cancelDownload, completeDownloads, cutDownloads, download, downloadOf, initDownloads, removeShow } = await import("../src/scripts/downloads.ts");
const { savedShow, updateShow } = await import("../src/scripts/offline.ts");

const SIZE = 1000;
const url = (cid: string) => `https://ipfs.rozhlas.org/ipfs/${cid}`;
const show = (slug: string, cids: string[], cover = `cover-${slug}`, transcripts = 0): ShowDetail => ({
  slug, title: slug, description: null, showName: null, source: "s", publishedAt: null, durationSec: null, artworkUrl: url(cover),
  plays: 0, displays: 0, people: [], categories: [], audio: [],
  parts: cids.map((cid, i) => ({ idx: i + 1, title: null, durationSec: 60, audio: { container: null, codec: null, durationSec: 60, sizeBytes: SIZE, streamable: true, cid, streamUrl: url(cid), hasTranscript: i < transcripts } })),
});

/** The gateway: every file is SIZE bytes long and its bytes tell where they are in it. */
const whole = new Uint8Array(SIZE).map((_, i) => i % 251);
let asked: string[]; // "a", or "a from 400"
let network: "on" | "off";
/** The connection breaks once after this many bytes of a file. */
let breaks: Record<string, number>;
let refuses: string[];
let silent: string; // a file that is never answered for

const gateway = async (what: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const cid = String(what).split("/").pop()!;
  const from = Number(/bytes=(\d+)-/.exec(new Headers(init.headers).get("range") ?? "")?.[1] ?? 0);
  asked.push(from ? `${cid} from ${from}` : cid);
  if (network === "off") throw new TypeError("no network");
  if (cid === silent) return new Promise((_, no) => init.signal!.addEventListener("abort", () => no(new DOMException("", "AbortError"))));
  if (refuses.includes(cid)) return new Response("", { status: 504 });
  const left = whole.slice(from);
  const stop = breaks[cid];
  delete breaks[cid];
  let sent = 0;
  const body = new ReadableStream({
    async pull(c) {
      await new Promise((r) => setTimeout(r, 1));
      if (init.signal?.aborted) return c.error(new DOMException("", "AbortError"));
      if (sent >= (stop ?? left.length)) return stop ? c.error(new TypeError("cut")) : c.close();
      const n = Math.min(200, (stop ?? left.length) - sent);
      c.enqueue(left.slice(sent, (sent += n)));
    },
  });
  return new Response(body, { status: from ? 206 : 200, headers: { "content-length": String(left.length), ...(from ? {} : { "content-type": "audio/mpeg" }) } });
};

let steps: Step[];
let told: string[];
initDownloads((s, step) => {
  if (step !== "progress") return void steps.push(step);
  const now = downloadOf(s.slug)!;
  told.push(`${now.waiting ? "waits" : "comes"} ${now.bytes}`);
});

let hurry: ReturnType<typeof setInterval>;
const { error } = console;
beforeAll(() => {
  hurry = setInterval(online, 3); // no pause between tries is long here
  console.error = () => {}; // failed downloads are told there
});
afterAll(() => {
  clearInterval(hurry);
  console.error = error;
});
beforeEach(() => {
  stores.forEach((rows) => rows.clear());
  [asked, steps, told, breaks, refuses, silent, network] = [[], [], [], {}, [], "", "on"];
  device.full = false;
  nav.storage.estimate = async () => ({ quota: 1e12, usage: 0 });
  globalThis.fetch = gateway as unknown as typeof fetch;
});
const files = () => [...stores.get("audio")!.keys()].sort();
const bytes = async (cid: string) => new Uint8Array(await (stores.get("audio")!.get(cid) as { blob: Blob }).blob.arrayBuffer());
const until = async (yes: () => boolean) => {
  while (!yes()) await new Promise((r) => setTimeout(r, 1));
};

test("a show comes whole, with its cover", async () => {
  await download(show("x", ["a", "b"]));
  expect(steps).toEqual(["start", "done"]);
  expect(files()).toEqual(["a", "b", "cover-x"]);
  expect(await savedShow("x")).toMatchObject({ unfinished: false, totalBytes: 2 * SIZE });
  expect(told.at(-1)).toBe(`comes ${2 * SIZE}`);
});

test("cut off in the middle, a file goes on from the byte it got to", async () => {
  breaks = { b: 400 };
  await download(show("x", ["a", "b"]));
  expect(asked.filter((f) => !f.startsWith("cover"))).toEqual(["a", "b", "b from 400"]);
  expect(told).toContain("waits 1400");
  expect(await bytes("b")).toEqual(whole);
  expect((stores.get("audio")!.get("b") as { blob: Blob }).blob.type).toBe("audio/mpeg"); // the rest came without a type
});

test("with no connection it waits, and goes on when there is one", async () => {
  network = "off";
  const all = download(show("x", ["a"]));
  await until(() => told.includes("waits 0"));
  expect(steps).toEqual(["start"]);
  network = "on";
  await all;
  expect(steps).toEqual(["start", "done"]);
});

test("called off, it leaves nothing behind but what was here before", async () => {
  await download(show("x", ["a"]));
  breaks = { c: 200 };
  const more = download(show("x", ["a", "b", "c"]));
  await until(() => files().includes("b") && told.at(-1)!.startsWith("waits"));
  cancelDownload("x");
  await more;
  expect(steps.at(-1)).toBe("cancelled");
  expect(files()).toEqual(["a", "cover-x"]);
  expect((await savedShow("x"))!.parts.map((p) => p.cid)).toEqual(["a"]);
  expect(downloadOf("x")).toBeUndefined();
});

test("called off before anything has come, there is no show", async () => {
  network = "off";
  const all = download(show("x", ["a"]));
  await until(() => told.includes("waits 0"));
  cancelDownload("x");
  await all;
  expect(await savedShow("x")).toBeUndefined();
});

test("called off while no recording is coming, it stops there", async () => {
  silent = "cover-x";
  const all = download(show("x", ["a", "b"]));
  await until(() => asked.includes("cover-x"));
  cancelDownload("x");
  await all;
  expect([asked, steps.at(-1)]).toEqual([["cover-x"], "cancelled"]);
  [silent, asked] = ["", []];
  const again = download(show("x", ["a", "b"]));
  await until(() => told.at(-1) === `comes ${SIZE}`); // all of the first díl, which isn't written down yet
  cancelDownload("x");
  await again;
  expect(asked).toEqual(["cover-x", "a"]);
  expect([files(), await savedShow("x")]).toEqual([[], undefined]);
});

test("a díl that the gateway hasn't got doesn't stop the others, and the next time only it is asked for", async () => {
  refuses = ["b"];
  await download(show("x", ["a", "b", "c"]));
  expect(steps).toEqual(["start", "failed"]);
  expect(files()).toEqual(["a", "c", "cover-x"]);
  [refuses, asked] = [[], []];
  await download(show("x", ["a", "b", "c"]));
  expect(asked).toEqual(["b"]);
  expect((await savedShow("x"))!.parts.map((p) => p.cid)).toEqual(["a", "b", "c"]); // in the show's order
});

test("on a full device what has come stays", async () => {
  const all = download(show("x", ["a", "b"]));
  await until(() => asked.includes("b"));
  device.full = true;
  await all;
  expect(steps).toEqual(["start", "space"]);
  expect((await savedShow("x"))!.parts.map((p) => p.cid)).toEqual(["a"]);
});

test("a show that won't fit isn't started", async () => {
  nav.storage.estimate = async () => ({ quota: 1500, usage: 0 });
  await download(show("x", ["a", "b"]));
  expect(steps).toEqual(["start", "space"]);
  expect(asked).toEqual([]);
});

test("pressed twice, it comes once", async () => {
  await Promise.all([download(show("x", ["a"])), download(show("x", ["a"]))]);
  expect(asked.filter((f) => f === "a")).toHaveLength(1);
});

test("a removed show can be taken back", async () => {
  await download(show("x", ["a"]));
  const takeBack = await removeShow("x");
  expect(await savedShow("x")).toBeUndefined();
  asked = [];
  await takeBack();
  expect((await savedShow("x"))!.parts).toHaveLength(1);
  expect(asked).toEqual([]);
});

test("a download cut off by closing the app is told about once, and files of no show go", async () => {
  await download(show("x", ["a"]));
  await updateShow("x", (now) => ({ ...now!, unfinished: true }));
  stores.get("audio")!.set("of an older version", { blob: new Blob(["x"]), size: 1 });
  expect((await cutDownloads()).map((s) => s.slug)).toEqual(["x"]);
  expect(await cutDownloads()).toEqual([]);
  expect(files()).toEqual(["a", "cover-x"]);
});

test("older downloads get their page and cover, also after one that the archive hasn't got any more", async () => {
  for (const slug of ["gone", "x"]) {
    await download(show(slug, [`${slug}-a`]));
    await updateShow(slug, ({ detail: _, ...now } = {} as never) => now as never);
    stores.get("audio")!.delete(`cover-${slug}`);
  }
  globalThis.fetch = (async (what: string | URL, init?: RequestInit) => {
    const path = new URL(String(what)).pathname;
    if (path === "/api/shows/x") return Response.json(show("x", ["x-a"]));
    return path.startsWith("/api/") ? new Response("{}", { status: 404 }) : gateway(what, init);
  }) as unknown as typeof fetch;
  await completeDownloads();
  expect((await savedShow("x"))!.detail!.slug).toBe("x");
  expect(files()).toContain("cover-x");
});

test("another cover and new transcripts are fetched once", async () => {
  await download(show("x", ["a", "b"], "old cover", 1));
  await updateShow("x", (now) => ({ ...now!, detail: show("x", ["a", "b"], "new cover", 2) })); // seen on the show's page since
  asked = [];
  await completeDownloads();
  expect(asked).toEqual(["new cover", "transcript"]);
  await cutDownloads(); // throws out what isn't needed
  expect(files()).toEqual(["a", "b", "new cover", "transcript:x"]);
  asked = [];
  await completeDownloads();
  expect(asked).toEqual([]);
});

test("a cover that has come with another show is taken from it", async () => {
  await download(show("x", ["a"], "one"));
  await download(show("y", ["b"], "two"));
  await updateShow("y", (now) => ({ ...now!, detail: show("y", ["b"], "one") }));
  asked = [];
  await completeDownloads();
  expect(asked).toEqual([]);
  expect((await savedShow("y"))!.artworkUrl).toBe(url("one"));
});
