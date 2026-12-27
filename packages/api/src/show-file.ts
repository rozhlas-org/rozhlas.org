// A show as a file for the listener's own disk: the recording, or a ZIP with all díly. It gets a
// name and tags, so that any player shows what it is and what comes after what.
//
// It's put together in IPFS out of the blocks of the recordings that are there already (tail and
// join in @rozhlas/ipfs), only the tags and the ZIP's headers are new. So the gateway hands it out
// like any other recording: it knows the length, goes on after an outage, and nothing big goes
// through here or lies on our disk twice.

import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { config, readCredits } from "@rozhlas/core";
import { ipfs, type Piece } from "@rozhlas/ipfs";
import { newHead, toJpeg, type Tags } from "@rozhlas/media";
import { fileType, ownPartTitle, splitTitle } from "../../web/src/scripts/format.ts";
import { getShowBySlug } from "./queries.ts";
import { directory, fileHeader, type Entry } from "./zip.ts";

type Show = NonNullable<Awaited<ReturnType<typeof getShowBySlug>>>;

interface Recording {
  cid: string;
  name: string;
  at: Date;
  tags: Tags;
}

const AT_ONCE = 3; // recordings of one show that are read at the same time

/** A name that every system takes. */
export function fileName(name: string, type: string): string {
  const plain = name.replace(/: /g, " - ").replace(/(?<=\d)\/(?=\d)/g, "-").replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim();
  const short = plain.length > 120 ? plain.slice(0, 120).replace(/\s\S*$/, "") : plain;
  return `${short.replace(/[. ]+$/, "") || "rozhlas.org"}.${type}`;
}

/** What the clocks in Prague showed, because a ZIP and tags don't know time zones. */
const inPrague = (at: Date): Date => new Date(`${at.toLocaleString("sv-SE", { timeZone: "Europe/Prague" }).replace(" ", "T")}Z`);

/** What the file is called and what goes in it. More recordings make a ZIP. */
export function contents(show: Show): { name: string; recordings: Recording[] } {
  const { by, name } = splitTitle(show.title);
  const called = by ? `${by}: ${name}` : name;
  const programme = show.showName ?? "Český rozhlas";
  const authors = readCredits(show).people.filter((p) => p.role === "author").map((p) => p.name);
  const at = inPrague(show.publishedAt ?? new Date(0));
  const common = { artist: by || authors.join(", ") || programme, year: show.publishedAt ? at.getUTCFullYear() : undefined };
  const last = show.parts.at(-1)?.idx ?? 0; // it may be more than there are, a díl can be missing
  const digits = Math.max(2, String(last).length);

  const recordings = show.parts.length
    ? show.parts.flatMap(({ idx, title, publishedAt, audio }): Recording[] => {
        if (!audio?.streamable || !audio.cid) return [];
        const own = ownPartTitle(show.title, title);
        const number = String(idx).padStart(digits, "0");
        const tags = { ...common, title: own ? `${idx}. ${own}` : `${name}, ${idx}. díl`, album: name, track: [idx, last] as [number, number] };
        return [{ cid: audio.cid, name: fileName(`${number} ${own || name}`, fileType(audio.codec)), at: publishedAt ? inPrague(publishedAt) : at, tags }];
      })
    : show.audio.flatMap((audio): Recording[] =>
        audio?.streamable && audio.cid ? [{ cid: audio.cid, name: fileName(called, fileType(audio.codec)), at, tags: { ...common, title: name, album: programme } }] : [],
      ).slice(0, 1);
  const type = recordings.length > 1 ? "zip" : recordings[0]?.name.split(".").pop();
  return { name: fileName(called, type ?? ""), recordings };
}

async function withTags({ cid, tags }: Recording, cover?: Uint8Array): Promise<Piece> {
  const next = await newHead((n) => ipfs.read(cid, n), { ...tags, cover });
  if (!next) return ipfs.piece(cid);
  const [head, sound] = await Promise.all([ipfs.addBytes(next.head), ipfs.tail(cid, next.from)]);
  return ipfs.join([head, ...sound]);
}

async function checksum({ cid, size }: Piece): Promise<number> {
  let sum = 0;
  let read = 0;
  for await (const chunk of await ipfs.stream(cid)) {
    sum = crc32(chunk, sum);
    read += chunk.length;
  }
  if (read !== size) throw new Error(`${cid} ended after ${read} of ${size} bytes`);
  return sum;
}

/** All of them, `AT_ONCE` at the same time. */
async function each<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  const queue = items.entries();
  const lane = async () => {
    for (const [i, item] of queue) done[i] = await run(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
  return done;
}

async function make(recordings: Recording[], artworkUrl: string | null): Promise<string> {
  const image = /\/ipfs\/([^/?#]+)/.exec(artworkUrl ?? "")?.[1];
  const cover = image ? await ipfs.read(image).then(toJpeg).catch(() => undefined) : undefined;
  if (recordings.length === 1) return (await withTags(recordings[0]!, cover)).cid;

  const files = await each(recordings, async (r) => {
    const sound = await withTags(r, cover);
    const entry: Entry = { name: r.name, at: r.at, size: sound.size, crc: await checksum(sound) };
    return { entry, pieces: [await ipfs.addBytes(fileHeader(entry)), sound] };
  });
  const end = await ipfs.addBytes(directory(files.map((f) => f.entry)));
  return (await ipfs.join([...files.flatMap((f) => f.pieces), end])).cid;
}

const made = new Map<string, Promise<string>>(); // since the start, by what it was made of
let zips: Promise<unknown> = Promise.resolve();

function start(recordings: Recording[], artworkUrl: string | null): Promise<string> {
  const work = () => make(recordings, artworkUrl);
  if (recordings.length === 1) return work();
  // Everybody's playback is read from the same disk, so there is only one ZIP at a time.
  const zip = zips.then(work);
  zips = zip.catch(() => {});
  return zip;
}

/** Where the show's file is, or null when there is nothing to hand out. A ZIP has checksums, so all
 *  of it is read the first time, which takes seconds. */
export async function showFile(slug: string): Promise<string | null> {
  const show = await getShowBySlug(slug);
  if (!show) return null;
  const { name, recordings } = contents(show);
  if (!recordings.length) return null;

  const key = createHash("sha256").update(JSON.stringify([recordings, show.artworkUrl])).digest("hex");
  let file = made.get(key);
  if (!file || !(await ipfs.has(await file))) {
    file = start(recordings, show.artworkUrl);
    file.catch(() => made.delete(key));
    made.set(key, file);
  }
  return `${config.IPFS_GATEWAY_URL}/ipfs/${await file}?download=true&filename=${encodeURIComponent(name)}`;
}
