import { expect, test } from "bun:test";
import { newHead, type Tags } from "../src/tags.ts";

const tags: Tags = { title: "2. Žlutá", artist: "Karel Čapek", album: "Povídky", track: [2, 24], year: 1929, cover: Uint8Array.of(0xff, 0xd8, 1, 2, 3) };

const u32 = (...n: number[]) => Buffer.from(n.flatMap((x) => [x >>> 24, x >> 16, x >> 8, x])); // the last byte of each
const box = (type: string, ...inside: (Buffer | string)[]) => {
  const body = Buffer.concat(inside.map((x) => (typeof x === "string" ? Buffer.from(x, "latin1") : x)));
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, "latin1"), body]);
};
/** The recording as it is after its head was replaced. */
async function retag(file: Buffer, how = tags): Promise<Buffer | null> {
  const next = await newHead(async (n) => file.subarray(0, n), how);
  return next && Buffer.concat([next.head, file.subarray(next.from)]);
}

const CHUNKS = ["first", "second", "third"];
/** An M4A whose index says where three pieces of the sound are. */
function m4a({ wide = false, free = 8, last = false, scattered = false } = {}): Buffer {
  const index = (places: number[]) => {
    const list = wide ? box("co64", u32(0, places.length, ...places.flatMap((p) => [0, p]))) : box("stco", u32(0, places.length, ...places));
    return box("moov", box("mvhd", "head"), box("trak", box("mdia", box("minf", box("stbl", box("stsz", "sizes"), list)))), box("udta", box("meta", "1c/f9/1c4c72c7.m4a")));
  };
  const start = (places: number[]) => Buffer.concat([box("ftyp", "M4A isom"), index(places), box(scattered ? "moof" : "free", Buffer.alloc(free))]);
  const at = start([0, 0, 0]).length + 8;
  const sound = box("mdat", CHUNKS.join("--"));
  return last ? Buffer.concat([box("ftyp", "M4A isom"), sound, index([0, 0, 0])]) : Buffer.concat([start([at, at + 7, at + 15]), sound]);
}

test.each([{}, { wide: true }, { free: 3_000_000 }])("M4A: new tags, and the index still finds the sound (%o)", async (kind) => {
  const file = (await retag(m4a(kind)))!;
  const { wide } = kind as { wide?: boolean };
  const list = file.indexOf(wide ? "co64" : "stco") + 12;
  const places = CHUNKS.map((_, i) => (wide ? Number(file.readBigUInt64BE(list + 8 * i)) : file.readUInt32BE(list + 4 * i)));
  expect(places.map((at, i) => file.toString("latin1", at, at + CHUNKS[i]!.length))).toEqual(CHUNKS);

  for (const text of ["2. Žlutá", "Karel Čapek", "Povídky", "1929"]) expect(file.includes(box("data", u32(1, 0), Buffer.from(text).toString("latin1")))).toBe(true);
  expect(file.includes(box("trkn", box("data", u32(0, 0), "\0\0\0\x02\0\x18\0\0")))).toBe(true);
  expect(file.includes(box("covr", box("data", u32(13, 0), Buffer.from(tags.cover!))))).toBe(true);
  expect(file.includes("1c4c72c7")).toBe(false);
  expect(file.length).toBeLessThan(1000); // the padding that was there is gone as well
});

test("MP3: a new tag in place of the old one, or before the sound", async () => {
  const sound = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.from("sound")]);
  const old = (size: number, flags = 0) => Buffer.concat([Buffer.from("ID3\x04\0"), Buffer.from([flags, 0, 0, size >> 7, size & 127]), Buffer.alloc(size + (flags ? 10 : 0), "x")]);
  const file = (await retag(Buffer.concat([old(300), sound])))!;
  expect(file.toString("latin1", 0, 5)).toBe("ID3\x03\0");
  const size = (file[6]! << 21) + (file[7]! << 14) + (file[8]! << 7) + file[9]!;
  expect(file.subarray(10 + size)).toEqual(sound);
  for (const text of ["2. Žlutá", "Karel Čapek", "Povídky", "2/24", "1929"]) expect(file.includes(Buffer.from(`\ufeff${text}`, "utf16le"))).toBe(true);
  expect(file.includes(Buffer.from(tags.cover!))).toBe(true);

  expect(await retag(Buffer.concat([old(300, 0x10), sound]))).toEqual(file); // with a footer
  expect(await retag(sound)).toEqual(file);
});

test("without a number, a year or a cover they are left out", async () => {
  const file = (await retag(m4a(), { title: "a", artist: "b", album: "c" }))!;
  expect(["trkn", "covr", "©day"].filter((name) => file.includes(Buffer.from(name, "latin1")))).toEqual([]);
});

test("anything else stays as it is", async () => {
  expect(await retag(Buffer.from("RIFF....WAVEfmt "))).toBeNull();
  expect(await retag(Buffer.from([0xff, 0xfd, 0x90, 0]))).toBeNull(); // MP2
  expect(await retag(m4a({ last: true }))).toBeNull(); // the index is after the sound
  expect(await retag(m4a({ scattered: true }))).toBeNull(); // or in pieces
  expect(await retag(box("ftyp", "M4A isom"))).toBeNull();
  expect(await retag(Buffer.alloc(0))).toBeNull();
});
