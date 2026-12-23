// Shows downloaded to this device. IndexedDB has the recordings and covers as files, by their IPFS
// CID, and for every show what its page says. The player and the pages take the files straight from
// there (local), so they need neither a network nor the service worker. Downloading is in downloads.ts.

import { api, orNull, type AudioFile, type ShowDetail, type ShowTranscriptPart } from "./api.ts";
import { online, within } from "./connection.ts";

const DB = "rozhlas-offline";
const FILES = "audio"; // CID → StoredFile, and transcriptKey(slug) → the transcript
const SHOWS = "shows"; // slug → SavedShow

interface StoredFile {
  blob: Blob;
  size: number;
}
export interface SavedPart {
  partIdx: number | string; // "single" when the show is one recording
  cid: string;
  size: number;
  title: string | null;
  durationSec: number | null;
  streamUrl: string; // on the gateway
}
export interface SavedShow {
  slug: string;
  title: string;
  showName: string | null;
  artworkUrl: string | null;
  source: string;
  durationSec: number | null;
  parts: SavedPart[]; // what is here, which needn't be all of the show
  totalBytes: number;
  savedAt: number;
  detail?: ShowDetail; // the whole show as it was then (downloads from before 2026-12-23 don't have it)
  unfinished?: boolean; // it was being downloaded; still set at the start, the app was closed meanwhile
  transcribed?: number; // how many of its recordings the stored transcript is of
}

// ---- the database ----

function openDb(): Promise<IDBDatabase> {
  const opened = new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open(DB, 1); // the same schema as in sw.js
    r.onupgradeneeded = () => [FILES, SHOWS].forEach((name) => r.result.createObjectStore(name));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return within(5000, opened);
}

/** Everything in `run` happens, or nothing does. It counts once the transaction is complete: on a
 *  full device a write succeeds, and only then its transaction fails. WebKit may tell about a failed
 *  write and never end its transaction, nor any after it, so none is waited for without a limit. */
async function transact<T>(mode: IDBTransactionMode, run: (files: IDBObjectStore, shows: IDBObjectStore) => IDBRequest<T> | void, ms = 10_000): Promise<T> {
  const db = await openDb();
  try {
    const end = new Promise<T>((res, rej) => {
      const tx = db.transaction([FILES, SHOWS], mode);
      const req = run(tx.objectStore(FILES), tx.objectStore(SHOWS));
      tx.oncomplete = () => res(req?.result as T);
      tx.onerror = (e) => rej((e.target as IDBRequest).error);
      tx.onabort = () => rej(tx.error ?? new Error("The database gave up"));
    });
    return await within(ms, end);
  } finally {
    db.close();
  }
}

/** `work`, or `otherwise` when it fails or takes too long. A phone's browser sometimes stops
 *  answering about its database after a time in the background, and nothing may wait for it. With no
 *  connection there is nothing else to go to, so a slow phone gets longer. */
const soon = <T>(work: Promise<T>, otherwise: T, ms = online() ? 1500 : 6000): Promise<T> => within(ms, work).catch(() => otherwise);

const getSavedShow = (slug: string): Promise<SavedShow | undefined> => transact("readonly", (_, shows) => shows.get(slug));
export const savedShow = (slug: string): Promise<SavedShow | undefined> => soon(getSavedShow(slug), undefined);

/** The latest first, also those that haven't come whole. */
export async function savedShows(): Promise<SavedShow[]> {
  const all = await transact<SavedShow[]>("readonly", (_, shows) => shows.getAll());
  return all.sort((a, b) => b.savedAt - a.savedAt);
}
/** Those that something can be played from. */
export const playableShows = async (): Promise<SavedShow[]> => (await soon(savedShows(), [])).filter((s) => s.parts.length);

/** Change what is kept about a show: `change` turns what is there now into what should be, or into
 *  nothing. A file goes in together with the show it belongs to, so none is ever left without one. */
export function updateShow(slug: string, change: (now?: SavedShow) => SavedShow | undefined, file?: { key: string; blob: Blob }): Promise<void> {
  const run = (files: IDBObjectStore, shows: IDBObjectStore) => {
    const req = shows.get(slug) as IDBRequest<SavedShow | undefined>;
    req.onsuccess = () => {
      const next = change(req.result);
      if (!next) return void shows.delete(slug);
      shows.put(next, slug);
      if (file) files.put({ blob: file.blob, size: file.blob.size } satisfies StoredFile, file.key);
    };
  };
  return transact("readwrite", run, file ? 60_000 : undefined); // a hundred megabytes take a while
}

export const withParts = (s: Omit<SavedShow, "parts" | "totalBytes">, parts: SavedPart[]): SavedShow => ({ ...s, parts, totalBytes: parts.reduce((sum, p) => sum + p.size, 0) });

/** Throw out the files that belong to no show: of a removed one, or of a download that an older
 *  version of the app never finished. If that one is still at it in another window, it will say that
 *  they are here, so then they are taken off the list again. */
export async function sweep(): Promise<void> {
  const gone: string[] = [];
  await transact("readwrite", (files, shows) => {
    const all = shows.getAll() as IDBRequest<SavedShow[]>;
    const keys = files.getAllKeys() as IDBRequest<string[]>;
    keys.onsuccess = () => {
      const kept = new Set(all.result.flatMap((s) => [...s.parts.map((p) => p.cid), cidOf(s.artworkUrl), transcriptKey(s.slug)]));
      gone.push(...keys.result.filter((key) => !kept.has(key)));
      gone.forEach((key) => files.delete(key));
      for (const s of all.result) {
        const here = s.parts.filter((p) => keys.result.includes(p.cid));
        if (here.length < s.parts.length) shows.put(withParts(s, here), s.slug);
      }
    };
  });
  gone.forEach(dropUrl);
}

/** Take back the removal of a show. False when some of its files have been thrown out already. */
export async function putBack(show: SavedShow): Promise<boolean> {
  let parts: SavedPart[] = [];
  await transact("readwrite", (files, shows) => {
    const keys = files.getAllKeys();
    keys.onsuccess = () => {
      parts = show.parts.filter((p) => keys.result.includes(p.cid));
      shows.put(withParts(show, parts), show.slug);
    };
  });
  return parts.length === show.parts.length;
}

export const hasFile = async (key: string): Promise<boolean> => (await transact("readonly", (files) => files.getKey(key))) !== undefined;

// ---- files ----

export const cidOf = (url: string | null | undefined): string => /\/ipfs\/([^/?#]+)/.exec(url ?? "")?.[1] ?? "";

const urls = new Map<string, string>(); // CID → an address of the file on this device

function dropUrl(cid: string): void {
  const url = urls.get(cid);
  urls.delete(cid);
  if (url && url !== document.querySelector("audio")?.src) URL.revokeObjectURL(url); // what plays may go on
}

/** Look up which of these files of the gateway are here, for local(). `again`: also those found
 *  before, because an address from then has stopped working. */
export async function findLocal(gateway: (string | null | undefined)[], again = false): Promise<void> {
  const cids = gateway.map(cidOf).filter((cid) => cid && (again || !urls.has(cid)));
  if (!cids.length) return;
  const look = transact<void>("readonly", (files) => {
    for (const cid of cids) {
      const req = files.get(cid) as IDBRequest<StoredFile | undefined>;
      req.onsuccess = () => {
        dropUrl(cid);
        if (req.result) urls.set(cid, URL.createObjectURL(req.result.blob));
      };
    }
  });
  await soon(look, undefined);
}

/** Where to take a file of the gateway from: this device if it's here, the gateway otherwise. */
export const local = (url: string): string => urls.get(cidOf(url)) ?? url;
export const isLocal = (url: string): boolean => urls.has(cidOf(url));

/** With no connection only what is here plays. */
export const canPlay = (url: string): boolean => online() || isLocal(url);
/** The way to a downloaded recording through the service worker, for when its local address fails. */
export const spareUrl = (url: string): string => `${url}?offline=1`;

// ---- shows ----

/** The recordings of a show: its díly, or the only one. */
export function showParts(show: ShowDetail): SavedPart[] {
  const has = (a: AudioFile | null) => !!a?.streamable && !!a.cid && !!a.streamUrl;
  const found = show.parts.length
    ? show.parts.filter((p) => has(p.audio)).map((p) => ({ idx: p.idx as number | string, title: p.title, sec: p.durationSec, audio: p.audio! }))
    : show.audio.filter(has).slice(0, 1).map((audio) => ({ idx: "single", title: show.title, sec: null, audio }));
  return found.map(({ idx, title, sec, audio: a }) => ({
    partIdx: idx, cid: a.cid!, size: a.sizeBytes ?? 0, title, durationSec: sec ?? a.durationSec, streamUrl: a.streamUrl!,
  }));
}

const sameIdx = (a: number | string, b: number | string): boolean => String(a) === String(b);

/** What of the show isn't here: díly that came out later, or that a download didn't get to. */
export const missingParts = (show: ShowDetail, saved?: SavedShow): SavedPart[] =>
  showParts(show).filter((p) => !saved?.parts.some((s) => sameIdx(s.partIdx, p.partIdx)));

/** The show as it was downloaded, for the page and the player. */
export function savedDetail(s: SavedShow): ShowDetail {
  const show = s.detail ?? rebuilt(s);
  // the archive may have another file for it by now
  const audioOf = (idx: number | string, audio: AudioFile): AudioFile => {
    const here = s.parts.find((p) => sameIdx(p.partIdx, idx));
    return here ? { ...audio, streamable: true, cid: here.cid, streamUrl: here.streamUrl } : audio;
  };
  return {
    ...show,
    artworkUrl: s.artworkUrl,
    parts: show.parts.map((p) => ({ ...p, audio: p.audio && audioOf(p.idx, p.audio) })),
    audio: show.audio.map((a) => audioOf("single", a)),
  };
}

/** Older downloads kept only the title and the parts. */
function rebuilt(s: SavedShow): ShowDetail {
  const audioOf = (p: SavedPart): AudioFile => ({
    container: null, codec: null, durationSec: p.durationSec, sizeBytes: p.size, streamable: true, cid: p.cid, streamUrl: p.streamUrl, hasTranscript: false,
  });
  const single = s.parts.find((p) => p.partIdx === "single");
  return {
    slug: s.slug, title: s.title, description: null, showName: s.showName, source: s.source, publishedAt: null,
    durationSec: s.durationSec, artworkUrl: s.artworkUrl, plays: 0, displays: 0, people: [], categories: [],
    parts: single ? [] : s.parts.map((p) => ({ idx: Number(p.partIdx), title: p.title, durationSec: p.durationSec, audio: audioOf(p) })),
    audio: single ? [audioOf(single)] : [],
  };
}

/** A show by its slug; null when there is none. A downloaded one doesn't wait for a weak signal,
 *  any other fails when it can't be reached. */
export async function findShow(slug: string): Promise<ShowDetail | null> {
  const live = api.show(slug).catch(orNull);
  live.catch(() => {}); // it can fail before anybody below asks
  const saved = await savedShow(slug);
  if (!saved) return live;
  await findLocal([saved.artworkUrl, ...saved.parts.map((p) => p.streamUrl)]);
  const show = online() ? await soon(live, null) : null;
  if (!show) return savedDetail(saved);
  void updateShow(slug, (now) => now && { ...now, detail: show }).catch(() => {}); // díly may have come out since
  return show;
}

export const transcriptKey = (slug: string): string => `transcript:${slug}`;

/** The transcripts of a show, from the device when it's downloaded and the network doesn't answer. */
export async function findTranscript(slug: string): Promise<ShowTranscriptPart[]> {
  const live = api.showTranscript(slug);
  live.catch(() => {});
  const file = await soon(transact<StoredFile | undefined>("readonly", (files) => files.get(transcriptKey(slug))), undefined);
  if (!file) return (await live).parts;
  return ((await soon(live, null, 1500)) ?? (JSON.parse(await file.blob.text()) as Awaited<typeof live>)).parts;
}

/** "2,7 MB" */
export function fmtBytes(n: number): string {
  if (!n) return "";
  const mb = n / (1024 * 1024);
  const [value, unit] = mb < 1 ? [Math.max(1, Math.round(n / 1024)), "kB"] : mb < 1024 ? [mb < 10 ? mb.toFixed(1) : Math.round(mb), "MB"] : [(mb / 1024).toFixed(1), "GB"];
  return `${String(value).replace(".", ",")}\u00a0${unit}`;
}
