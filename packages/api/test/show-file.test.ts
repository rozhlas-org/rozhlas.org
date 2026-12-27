import { sqlite } from "./db.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { crc32 } from "node:zlib";
import { asked, content, node, put } from "../../ipfs/test/node.ts";

const { getShowBySlug } = await import("../src/queries.ts");
const { contents, fileName } = await import("../src/show-file.ts");
const { apiRoutes } = await import("../src/routes/api.ts");

const mp3 = (sound: string) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.from(sound.repeat(700))]);
const wav = Buffer.from(`RIFF....WAVE${"w".repeat(3000)}`);

interface Part { idx: number; title: string; sound: Buffer; codec?: string; ready?: boolean }
let id = 3000; // out of the way of the other files
function addShow(slug: string, title: string, parts: Part[], { showName = "Četba na pokračování", description = "", single = false, at = Date.UTC(2021, 4, 6, 7, 30) } = {}): void {
  const show = ++id;
  sqlite.run(
    "INSERT INTO shows(id, source_key, source_id, slug, title, show_name, description, published_at, created_at, updated_at) VALUES (?1, 'files', ?2, ?2, ?3, ?4, ?5, ?6, 0, 0)",
    [show, slug, title, showName, description, at],
  );
  for (const { idx, title, sound, codec = "mp3", ready = true } of parts) {
    const part = ++id;
    if (!single) sqlite.run("INSERT INTO show_parts(id, show_id, idx, title, published_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)", [part, show, idx, title, at + idx * 86_400_000]);
    sqlite.run("INSERT INTO audio_files(show_id, part_id, codec, container, ipfs_cid, streamable, created_at, updated_at) VALUES (?, ?, ?, 'mp3', ?, ?, 0, 0)", [show, single ? null : part, codec, put(sound).cid, ready ? 1 : 0]);
  }
}
const inside = async (slug: string) => contents((await getShowBySlug(slug))!);

const { fetch } = globalThis;
beforeAll(() => {
  globalThis.fetch = node as typeof fetch;
  addShow("povidky", "Karel Čapek: Povídky z jedné kapsy. Čte Jan Kos", [
    { idx: 1, title: "Modrá chryzantéma", sound: mp3("a") },
    { idx: 2, title: "Karel Čapek: Povídky z jedné kapsy (2/12)", sound: mp3("b") },
    { idx: 5, title: "Naprostý důkaz: kapitola", sound: wav, codec: "pcm_s16le" },
    { idx: 12, title: "Ukradený kaktus", sound: mp3("c"), ready: false },
  ]);
  addShow("nemoc", "Bílá nemoc", [{ idx: 0, title: "", sound: mp3("n") }, { idx: 0, title: "", sound: mp3("m") }], {
    showName: "Hra na sobotu", description: "Drama. Napsal: Karel Čapek. Režie: Jan Kos", single: true, at: Date.UTC(2020, 11, 31, 23, 5), // it's 2021 in Prague
  });
  addShow("jeden", "Pohádka: O Smolíčkovi", [{ idx: 1, title: "O Smolíčkovi", sound: mp3("s"), codec: "aac" }]);
  addShow("nic", "Zatím bez zvuku", [{ idx: 1, title: "", sound: mp3("z"), ready: false }]);
});
afterAll(() => void (globalThis.fetch = fetch));

test("díly are named and tagged by the show, its author and their order", async () => {
  const { name, recordings } = await inside("povidky");
  expect(name).toBe("Karel Čapek - Povídky z jedné kapsy.zip");
  expect(recordings.map((r) => r.name)).toEqual(["01 Modrá chryzantéma.mp3", "02 Povídky z jedné kapsy.mp3", "05 Naprostý důkaz - kapitola.wav"]);
  expect(recordings.map((r) => r.tags.title)).toEqual(["1. Modrá chryzantéma", "Povídky z jedné kapsy, 2. díl", "5. Naprostý důkaz: kapitola"]);
  expect(recordings[2]!.tags).toMatchObject({ artist: "Karel Čapek", album: "Povídky z jedné kapsy", track: [5, 12], year: 2021 });
});

test("one recording is a file of its own, also when it is a díl", async () => {
  const { name, recordings } = await inside("nemoc");
  expect(name).toBe("Bílá nemoc.mp3");
  expect(recordings).toHaveLength(1);
  expect(recordings[0]!.tags).toEqual({ title: "Bílá nemoc", artist: "Karel Čapek", album: "Hra na sobotu", year: 2021 });
  expect((await inside("jeden")).name).toBe("Pohádka - O Smolíčkovi.m4a");
});

test("a name has nothing in it that a disk wouldn't take", () => {
  expect(fileName('A/B: "Co?" * (2/7)', "mp3")).toBe("A B - Co (2-7).mp3");
  expect(fileName("Konec…..", "zip")).toBe("Konec….zip");
  expect(fileName("???", "zip")).toBe("rozhlas.org.zip");
  const long = fileName(`${"slovo ".repeat(40)}konec`, "mp3");
  expect(long.length).toBeLessThan(125);
  expect(long).toEndWith("slovo.mp3");
});

/** What an unpacker finds: from the list at the end to the files it speaks of. */
function unzip(zip: Buffer) {
  const end = zip.length - 22;
  expect(zip.toString("latin1", end, end + 4)).toBe("PK\x05\x06");
  let at = zip.readUInt32LE(end + 16);
  expect(at + zip.readUInt32LE(end + 12)).toBe(end);
  return Array.from({ length: zip.readUInt16LE(end + 10) }, () => {
    expect(zip.toString("latin1", at, at + 4)).toBe("PK\x01\x02");
    const place = zip.readUInt32LE(at + 42);
    expect(zip.toString("latin1", place, place + 4)).toBe("PK\x03\x04");
    const facts = zip.subarray(at + 6, at + 32); // the header before the file says the same
    expect(zip.subarray(place + 4, place + 30)).toEqual(facts);
    const [date, time, crc, size, length] = [facts.readUInt16LE(8), facts.readUInt16LE(6), facts.readUInt32LE(10), facts.readUInt32LE(18), facts.readUInt16LE(22)];
    const name = zip.toString("utf8", at + 46, at + 46 + length);
    const file = zip.subarray(place + 30 + length, place + 30 + length + size);
    expect(crc32(file)).toBe(crc);
    at += 46 + length;
    return { name, file, at: [1980 + (date >> 9), (date >> 5) & 15, date & 31, time >> 11, (time >> 5) & 63] };
  });
}
const cidOf = (url: string) => new URL(url).pathname.split("/").at(-1)!;

test("the file is on the gateway under its name, and a show with more díly is a ZIP", async () => {
  const res = await apiRoutes.request("/shows/povidky/file");
  expect(res.status).toBe(302);
  const url = res.headers.get("location")!;
  expect(new URL(url).searchParams.get("filename")).toBe("Karel Čapek - Povídky z jedné kapsy.zip");
  expect(new URL(url).searchParams.get("download")).toBe("true");

  const files = unzip(content(cidOf(url)));
  expect(files.map((f) => f.name)).toEqual((await inside("povidky")).recordings.map((r) => r.name));
  expect(files.map((f) => f.at)).toEqual([7, 8, 11].map((day) => [2021, 5, day, 9, 30])); // in Prague
  expect(files[0]!.file.subarray(-mp3("a").length)).toEqual(mp3("a"));
  expect(files[0]!.file.includes(Buffer.from("1. Modrá chryzantéma", "utf16le"))).toBe(true);
  expect(files[2]!.file).toEqual(wav);

  asked.length = 0; // it's there already
  expect((await apiRoutes.request("/shows/povidky/file")).headers.get("location")).toBe(url);
  expect(asked).toEqual(["block/stat"]);
});

test("nothing to hand out", async () => {
  expect((await apiRoutes.request("/shows/nic/file")).status).toBe(404);
  expect((await apiRoutes.request("/shows/neznam/file")).status).toBe(404);
});

test("when the node fails, the next request tries again", async () => {
  addShow("znovu", "Zkus to znovu", [{ idx: 1, title: "x", sound: mp3("x") }, { idx: 2, title: "y", sound: mp3("y") }]);
  const { error } = console;
  console.error = () => {}; // it's told there
  globalThis.fetch = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
  expect((await apiRoutes.request("/shows/znovu/file")).status).toBe(500);
  globalThis.fetch = node as typeof fetch;
  console.error = error;
  expect((await apiRoutes.request("/shows/znovu/file")).status).toBe(302);
});
