// What a player shows for a file: title, author, number of the díl, cover. In Czech Radio's
// recordings the title is a code ("6d/73/6deb1fe5….m4a"), a teaser or nothing, and the díly aren't
// numbered. The tags are at the beginning, before the sound, so only the beginning is made anew.

export interface Tags {
  title: string;
  artist: string;
  album: string;
  track?: [number: number, of: number];
  year?: number;
  cover?: Uint8Array; // JPEG, players don't know WebP
}

type Bytes = Uint8Array<ArrayBuffer>;

const latin1 = (s: string): Bytes => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
const u16 = (n: number): number[] => [n >> 8, n & 255];
const u32 = (n: number): number[] => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];

function bytes(...pieces: (string | ArrayLike<number>)[]): Bytes {
  const all = pieces.map((p) => (typeof p === "string" ? latin1(p) : p));
  const out = new Uint8Array(all.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The new beginning of a recording. It replaces everything before byte `from`. Null when it's
 *  something else than MP3 or M4A, which stays as it is. `read` gives its first n bytes. */
export async function newHead(read: (n: number) => Promise<Uint8Array>, tags: Tags): Promise<{ head: Uint8Array; from: number } | null> {
  for (let n = 1 << 20; ; n *= 2) {
    const start = await read(n);
    const old = start[0] === 0x49 && start[1] === 0x44 && start[2] === 0x33; // "ID3"
    const mp3 = start[0] === 0xff && (start[1]! & 0xe6) === 0xe2; // no tag, the sound at once
    if (old || mp3) return { head: id3(tags), from: old ? id3Length(start) : 0 };

    const boxes = [...boxesIn(start)];
    if (boxes[0]?.type !== "ftyp") return null;
    const sound = boxes.find((b) => b.type === "mdat");
    if (sound) {
      const index = boxes.find((b) => b.type === "moov" && b.at < sound.at);
      const scattered = boxes.some((b) => b.type === "moof"); // the rest of the index is in pieces among the sound
      return index && !scattered ? { head: mp4(start.subarray(0, boxes[0].end), start.subarray(index.at + 8, index.end), sound.at, tags), from: sound.at } : null;
    }
    if (start.length < n) return null; // that was all of it
  }
}

// ---- MP3: an ID3 tag, version 2.3, which everything can read ----

const id3Length = (b: Uint8Array): number => 10 + (b[6]! << 21) + (b[7]! << 14) + (b[8]! << 7) + b[9]! + (b[5]! & 0x10 ? 10 : 0);

function id3({ title, artist, album, track, year, cover }: Tags): Bytes {
  const frame = (id: string, ...data: (string | ArrayLike<number>)[]) => {
    const body = bytes(...data);
    return bytes(id, u32(body.length), u16(0), body);
  };
  const text = (id: string, s: string) => frame(id, [1, 0xff, 0xfe], new Uint8Array(Buffer.from(s, "utf16le")));
  const frames = bytes(
    text("TIT2", title),
    text("TPE1", artist),
    text("TALB", album),
    track ? text("TRCK", track.join("/")) : "",
    year ? text("TYER", String(year)) : "",
    cover ? frame("APIC", "\0image/jpeg\0\x03\0", cover) : "",
  );
  const { length } = frames;
  return bytes("ID3\x03\0\0", [length >> 21, (length >> 14) & 127, (length >> 7) & 127, length & 127], frames);
}

// ---- M4A: boxes in boxes, each with its length and a name of four letters ----

function* boxesIn(b: Uint8Array): Generator<{ type: string; at: number; end: number }> {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  for (let at = 0; at + 8 <= b.length; ) {
    const size = view.getUint32(at);
    const end = size < 8 ? Infinity : at + size; // 0 is up to the end of the file, 1 longer than fits here
    yield { type: String.fromCharCode(...b.subarray(at + 4, at + 8)), at, end };
    at = end;
  }
}

const box = (type: string, ...inside: (string | ArrayLike<number>)[]): Bytes => {
  const body = bytes(...inside);
  return bytes(u32(body.length + 8), type, body);
};

/** `index`: what is in the box that says where the sound is. The sound starts at byte `at` now. */
function mp4(brand: Uint8Array, index: Uint8Array, at: number, { title, artist, album, track, year, cover }: Tags): Bytes {
  const TEXT = 1;
  const JPEG = 13;
  const item = (type: string, kind: number, value: ArrayLike<number>) => box(type, box("data", u32(kind), u32(0), value));
  const text = (type: string, s: string) => item(type, TEXT, new TextEncoder().encode(s));
  const tags = box(
    "udta",
    box(
      "meta",
      u32(0),
      box("hdlr", u32(0), u32(0), "mdirappl", new Uint8Array(9)),
      box(
        "ilst",
        text("©nam", title),
        text("©ART", artist),
        text("©alb", album),
        track ? item("trkn", 0, [0, 0, ...u16(track[0]), ...u16(track[1]), 0, 0]) : "",
        year ? text("©day", String(year)) : "",
        cover ? item("covr", JPEG, cover) : "",
      ),
    ),
  );
  const kept = [...boxesIn(index)].filter((b) => b.type !== "udta").map((b) => index.subarray(b.at, b.end));
  const head = bytes(brand, box("moov", ...kept, tags));
  move(head, head.length - at);
  return head;
}

/** The index has the place of every chunk of the sound, and the sound has moved `by` bytes. */
function move(b: Uint8Array, by: number): void {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  for (const { type, at, end } of boxesIn(b)) {
    if (["moov", "trak", "mdia", "minf", "stbl"].includes(type)) move(b.subarray(at + 8, end), by);
    if (type === "stco") for (let i = at + 16; i < end; i += 4) view.setUint32(i, view.getUint32(i) + by);
    if (type === "co64") for (let i = at + 16; i < end; i += 8) view.setBigUint64(i, view.getBigUint64(i) + BigInt(by));
  }
}
