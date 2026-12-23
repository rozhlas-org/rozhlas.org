import { beforeEach, expect, test } from "bun:test";
import { nav, stores } from "./browser.ts";
import type { ShowDetail } from "../src/scripts/api.ts";

const { canPlay, cidOf, findLocal, findShow, fmtBytes, isLocal, missingParts, savedDetail, showParts, sweep, updateShow, withParts } = await import("../src/scripts/offline.ts");

const url = (cid: string) => `https://ipfs.rozhlas.org/ipfs/${cid}`;
const file = (cid: string, streamable = true) => ({ container: null, codec: null, durationSec: 60, sizeBytes: 1000, streamable, cid, streamUrl: url(cid), hasTranscript: false });
const show = (cids: string[], over: Partial<ShowDetail> = {}): ShowDetail => ({
  slug: "x", title: "X", description: "o čem to je", showName: null, source: "s", publishedAt: null, durationSec: null, artworkUrl: url("cover"),
  plays: 0, displays: 0, people: [], categories: [], audio: [],
  parts: cids.map((cid, i) => ({ idx: i + 1, title: null, durationSec: 60, audio: file(cid) })), ...over,
});
const saved = (of: ShowDetail, cids: string[]) =>
  withParts({ slug: of.slug, title: of.title, showName: null, artworkUrl: of.artworkUrl, source: "s", durationSec: null, savedAt: 1, detail: of }, showParts(of).filter((p) => cids.includes(p.cid)));
const keep = async (of: ShowDetail, cids: string[]) => {
  await updateShow(of.slug, () => saved(of, []));
  for (const cid of cids) await updateShow(of.slug, () => saved(of, cids), { key: cid, blob: new Blob([cid]) });
};

beforeEach(async () => {
  stores.forEach((rows) => rows.clear());
  nav.onLine = true;
  globalThis.fetch = (async () => { throw new TypeError("no network"); }) as unknown as typeof fetch;
});

test("the recordings of a show: díly that can be had, or the only one", () => {
  const some = show(["a", "b", "c"]);
  some.parts[1]!.audio = file("b", false); // still being processed
  expect(showParts(some).map((p) => p.partIdx)).toEqual([1, 3]);
  expect(showParts(show([], { audio: [file("a")] })).map((p) => p.partIdx)).toEqual(["single"]);
  expect(showParts(show([]))).toEqual([]);
});

test("what is missing of a show, also when an older version saved the numbers of díly as text", () => {
  const all = show(["a", "b", "c"]);
  const some = saved(all, ["a", "c"]);
  some.parts.forEach((p) => (p.partIdx = String(p.partIdx)));
  expect(missingParts(all, some).map((p) => p.cid)).toEqual(["b"]);
  expect(missingParts(all)).toHaveLength(3);
});

test("a downloaded show plays the file that is here, whatever the archive has by now", () => {
  const old = saved(show(["a", "b"]), ["a"]);
  const now = savedDetail({ ...old, detail: show(["a2", "b2"]) });
  expect(now.parts.map((p) => p.audio!.cid)).toEqual(["a", "b2"]);
});

test("a download from before pages were kept is still a whole show", () => {
  const { detail: _, ...old } = saved(show(["a", "b"]), ["a", "b"]);
  const now = savedDetail(old);
  expect(showParts(now).map((p) => p.cid)).toEqual(["a", "b"]);
  expect(missingParts(now, old)).toEqual([]);
});

test("with no connection a show comes from the device, and only what is here can play", async () => {
  nav.onLine = false;
  await keep(show(["here", "elsewhere"]), ["here"]);
  const found = await findShow("x");
  expect(found!.description).toBe("o čem to je");
  expect(showParts(found!).map((p) => canPlay(p.streamUrl))).toEqual([true, false]);
  await expect(findShow("another")).rejects.toThrow("no network");
});

test("a show that the archive doesn't have is no failure of the network", async () => {
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
  expect(await findShow("another")).toBeNull();
});

test("files that belong to no show are thrown out, the rest stays", async () => {
  await keep(show(["a", "b"]), ["a", "b"]);
  stores.get("audio")!.set("left behind", { blob: new Blob(["x"]), size: 1 });
  stores.get("audio")!.set("transcript:x", { blob: new Blob(["{}"]), size: 2 });
  await sweep();
  expect([...stores.get("audio")!.keys()].sort()).toEqual(["a", "b", "transcript:x"]);
});

test("a show doesn't claim files that aren't here", async () => {
  const all = show(["a", "b"]);
  await keep(all, ["a", "b"]);
  stores.get("audio")!.delete("b"); // thrown out while an older version was still downloading in another window
  await sweep();
  const now = stores.get("shows")!.get("x") as ReturnType<typeof saved>;
  expect(now.totalBytes).toBe(1000);
  expect(missingParts(all, now).map((p) => p.cid)).toEqual(["b"]);
});

test("a file has a local address only while it's here", async () => {
  await keep(show(["z"]), ["z"]);
  await findLocal([url("z"), url("nowhere"), null]);
  expect([isLocal(url("z")), isLocal(url("nowhere"))]).toEqual([true, false]);
  stores.forEach((rows) => rows.clear());
  await findLocal([url("z")], true);
  expect(isLocal(url("z"))).toBe(false);
});

test("addresses and sizes", () => {
  expect(cidOf("https://ipfs.rozhlas.org/ipfs/abc?offline=1")).toBe("abc");
  expect(cidOf(null)).toBe("");
  expect([0, 300, 2_831_155, 27_262_976, 1_610_612_736].map((n) => fmtBytes(n).replace("\u00a0", " "))).toEqual(["", "1 kB", "2,7 MB", "26 MB", "1,5 GB"]);
});
