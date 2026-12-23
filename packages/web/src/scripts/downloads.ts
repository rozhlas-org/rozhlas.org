// Downloading shows to this device. One díl comes after another, the one that would play next goes
// first, and each counts as soon as it's whole. With no connection a download waits, and then goes
// on from the byte it got to. When the app is closed, the díly that have come stay and the rest can
// be fetched the next time. It runs on while the listener moves around the app.

import { api, API_BASE, orNull, type ShowDetail } from "./api.ts";
import { breather, within } from "./connection.ts";
import {
  cidOf, findLocal, hasFile, missingParts, putBack, savedDetail, savedShows, showParts, sweep, transcriptKey, updateShow, withParts,
  type SavedPart, type SavedShow,
} from "./offline.ts";
import { resumeStartIndex } from "./progress.ts";

export interface Download {
  bytes: number; // of the recordings that are here
  total: number;
  waiting: boolean; // for a connection
}
/** cancelled: by the listener; space: the device is full; failed: not all of it could be had. */
type Ending = "done" | "cancelled" | "space" | "failed";
export type Step = "start" | "progress" | Ending;

interface Job extends Download {
  show: ShowDetail;
  stop: AbortController;
}
const jobs = new Map<string, Job>(); // by slug

export const downloadOf = (slug: string): Download | undefined => jobs.get(slug);
export const cancelDownload = (slug: string): void => jobs.get(slug)?.stop.abort();

let changed = (_show: ShowDetail, _step: Step): void => {};
/** `onChange` hears of every step of every download. */
export function initDownloads(onChange: typeof changed): void {
  changed = onChange;
  document.addEventListener("visibilitychange", stayAwake);
}

function progress(job: Job, bytes: number, waiting = false): void {
  const turned = job.waiting !== waiting;
  Object.assign(job, { bytes, waiting });
  if (turned) stayAwake();
  changed(job.show, "progress");
}

// A phone that goes to sleep stops the page and the download with it, so the screen stays on while
// bytes are coming. The browser itself lets go when the page is hidden.
let awake: Promise<WakeLockSentinel | null> | undefined;
function stayAwake(): void {
  const busy = !document.hidden && [...jobs.values()].some((j) => !j.waiting);
  if (busy) awake ??= navigator.wakeLock?.request("screen").catch(() => null);
  else {
    void awake?.then((lock) => lock?.release());
    awake = undefined;
  }
}

// ---- one file ----

const SILENT_MS = 20_000; // nothing has come for this long: the connection only looks alive
const FOLD = 4 << 20; // bytes a script may hold: a phone closes pages that hold hundreds of MB

/** A file from the gateway, or null when the gateway hasn't got it. */
async function bring(url: string, job: Job): Promise<Blob | null> {
  const { signal } = job.stop;
  const before = job.bytes;
  const pieces: Blob[] = [];
  let got = 0; // bytes in the pieces
  let size = Infinity; // of the whole file
  let type = "";
  let refused = 0;
  for (let pause = 1000; ; pause = Math.min(pause * 2, 30_000)) {
    signal.throwIfAborted();
    let chunks: Uint8Array<ArrayBuffer>[] = [];
    let held = 0;
    const fold = () => {
      pieces.push(new Blob(chunks));
      got += held;
      held = 0;
      chunks = [];
    };
    const attempt = new AbortController();
    signal.addEventListener("abort", () => attempt.abort(), { signal: attempt.signal });
    try {
      const res = await within(SILENT_MS, fetch(url, { signal: attempt.signal, cache: "no-store", headers: got ? { Range: `bytes=${got}-` } : {} }));
      if (!res.ok) {
        if (++refused === 3) return null;
        throw new Error(`HTTP ${res.status}`);
      }
      if (res.status !== 206) pieces.length = got = 0; // it starts from the beginning
      size = got + Number(res.headers.get("content-length") || Infinity);
      type ||= res.headers.get("content-type") ?? "";
      const reader = res.body!.getReader();
      for (;;) {
        const { done, value } = await within(SILENT_MS, reader.read());
        if (done) break;
        chunks.push(value);
        held += value.length;
        if (held > FOLD) fold();
        pause = 1000;
        progress(job, before + got + held);
      }
      fold();
      if (size === Infinity) size = got; // the server didn't say, so this was all
    } catch {
      signal.throwIfAborted();
      fold(); // it goes on from here
    } finally {
      attempt.abort(); // a request that only got silent is still there
    }
    if (got >= size) return new Blob(pieces, { type });
    progress(job, before + got, true);
    await breather(pause, signal);
  }
}

// ---- a show ----

const lockName = (slug: string): string => `rozhlas:download:${slug}`;
const findSaved = async (slug: string): Promise<SavedShow | undefined> => (await savedShows()).find((s) => s.slug === slug);

/** Bring what isn't here yet. */
export async function download(show: ShowDetail): Promise<void> {
  const { slug } = show;
  if (jobs.has(slug)) return;
  const job: Job = { show, bytes: 0, total: 0, waiting: false, stop: new AbortController() };
  jobs.set(slug, job);
  changed(show, "start");
  stayAwake();
  void navigator.storage?.persist?.().catch(() => {}); // Firefox asks the listener, and nothing waits for the answer
  const { signal } = job.stop;
  const run = () => bringAll(job);
  let ending: Ending;
  try {
    // Another window may be at the same show. Then this one waits, and finds it here.
    ending = await (navigator.locks ? navigator.locks.request(lockName(slug), { signal }, run) : run());
  } catch (err) {
    ending = signal.aborted ? "cancelled" : (err as DOMException).name === "QuotaExceededError" ? "space" : "failed";
    if (ending !== "cancelled") console.error(err);
  }
  jobs.delete(slug);
  stayAwake();
  changed(show, ending);
}

async function bringAll(job: Job): Promise<Ending> {
  const { show } = job;
  const { slug, title, showName, artworkUrl, source, durationSec } = show;
  const { signal } = job.stop;
  const parts = showParts(show);
  const missing = new Set(missingParts(show, await findSaved(slug)).map((p) => p.partIdx));
  const bytesOf = (list: SavedPart[]) => list.reduce((sum, p) => sum + p.size, 0);
  job.total = bytesOf(parts);
  job.bytes = bytesOf(parts.filter((p) => !missing.has(p.partIdx)));
  const { quota = Infinity, usage = 0 } = (await navigator.storage?.estimate?.().catch(() => null)) ?? {};
  if (quota - usage < job.total - job.bytes) return "space";

  // The list of what is here changes with every díl, together with the file.
  const keep = (part?: SavedPart, blob?: Blob) =>
    updateShow(
      slug,
      (now) => {
        const all = parts.flatMap((p) => (p.partIdx === part?.partIdx ? part : (now?.parts.find((s) => String(s.partIdx) === String(p.partIdx)) ?? [])));
        // the cover changes together with its file (addExtras)
        const cover = now?.artworkUrl ?? artworkUrl;
        return withParts({ ...now, slug, title, showName, artworkUrl: cover, source, durationSec, detail: show, savedAt: Date.now(), unfinished: true }, all);
      },
      part && { key: part.cid, blob: blob! },
    );
  const brought = new Set<string>();
  let whole = true;
  try {
    await keep();
    await addExtras(show, signal); // fails when the device won't take even these
    const first = resumeStartIndex(slug, parts.map((p) => ({ idx: p.partIdx })));
    for (const part of [...parts.slice(first), ...parts.slice(0, first)]) {
      if (!missing.has(part.partIdx)) continue;
      const before = job.bytes;
      const blob = await bring(part.streamUrl, job);
      job.bytes = before + (blob ? part.size || blob.size : 0);
      if (!blob) {
        whole = false;
        continue;
      }
      await keep({ ...part, size: blob.size }, blob);
      brought.add(part.cid);
      await findLocal([part.streamUrl]); // from now on the player takes it from here
    }
    await addExtras(show, signal).catch(() => {}); // what didn't come the first time
    signal.throwIfAborted();
    return whole ? "done" : "failed";
  } finally {
    // Called off: what was here before stays, what came now goes.
    const called = signal.aborted;
    await updateShow(slug, (now) => {
      const left = now?.parts.filter((p) => !called || !brought.has(p.cid));
      return left?.length ? { ...withParts(now!, left), unfinished: false } : undefined;
    }).catch(() => {});
    if (called) await sweep().catch(() => {});
  }
}

/** The cover and the transcripts, also when there's another cover or more transcripts than the last
 *  time. When they don't come, the show plays without them too. */
async function addExtras(show: ShowDetail, signal?: AbortSignal): Promise<void> {
  const { slug, artworkUrl } = show;
  const saved = await findSaved(slug);
  const get = (url: string): Promise<Blob | null> =>
    within(SILENT_MS, fetch(url, { signal }).then((res) => (res.ok ? res.blob() : null))).catch(() => null);

  const cover = cidOf(artworkUrl);
  if (cover) {
    const here = await hasFile(cover); // it may have come with another show
    const blob = here ? null : await get(artworkUrl!);
    if (blob || (here && saved?.artworkUrl !== artworkUrl)) {
      await updateShow(slug, (now) => now && { ...now, artworkUrl }, blob ? { key: cover, blob } : undefined);
    }
  }

  const transcribed = [...show.parts.map((p) => p.audio), ...show.audio].filter((a) => a?.hasTranscript).length;
  const key = transcriptKey(slug);
  if (transcribed && !(saved?.transcribed === transcribed && (await hasFile(key)))) {
    const blob = await get(`${API_BASE}/api/shows/${encodeURIComponent(slug)}/transcript`);
    if (blob) await updateShow(slug, (now) => now && { ...now, transcribed }, { key, blob });
  }
  await findLocal([artworkUrl]);
}

/** Take a show off the device. The files stay for a moment: calling the result takes it back. */
export async function removeShow(slug: string): Promise<() => Promise<void>> {
  const show = await findSaved(slug);
  await updateShow(slug, () => undefined);
  setTimeout(() => void sweep().catch(() => {}), 30_000);
  return async () => {
    if (show && !(await putBack(show))) void download(savedDetail(show)); // too late, so once more
  };
}

/** At the start: throw out what belongs to no show, and tell which downloads were cut off when the
 *  app was closed. It tells only once. */
export async function cutDownloads(): Promise<SavedShow[]> {
  await sweep();
  const shows = await savedShows();
  await findLocal(shows.map((s) => s.artworkUrl));
  const running = (await navigator.locks?.query())?.held?.map((l) => l.name) ?? []; // in another window
  const cut = shows.filter((s) => s.unfinished && !running.includes(lockName(s.slug)));
  for (const s of cut) await updateShow(s.slug, (now) => now && { ...now, unfinished: false });
  return cut;
}

/** What older downloads don't have, the cover and the rest of the page, or what didn't come then. */
export async function completeDownloads(): Promise<void> {
  for (const s of await savedShows()) {
    const show = s.detail ?? (await api.show(s.slug).catch(orNull));
    if (!show) continue; // the archive hasn't got it any more
    if (!s.detail) await updateShow(s.slug, (now) => now && { ...now, detail: show });
    await addExtras(show);
  }
}
