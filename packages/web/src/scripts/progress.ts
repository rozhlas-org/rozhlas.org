// Per-díl playback progress, persisted in localStorage so it survives reloads
// and SPA navigation. Two things are remembered per part, keyed by
// `${slug}#${idx}`:
//   • the resume position (seconds) while a part is in progress, and
//   • a "listened" flag once a part has played to the end.
// Audio media events (loadedmetadata/timeupdate/pause/ended) don't bubble, so we
// listen in the capture phase on document — that also covers <audio> elements the
// router renders after this runs, without re-wiring on every navigation.

const NS = "rozhlas:progress:v1";
const SAVE_EVERY_MS = 5000;
const DONE_LEAD_SEC = 60; // count a part "listened" this many seconds before the end
const PKEY = "pkey"; // dataset key → data-pkey attribute

export interface PartProgress {
  t: number; // last position in seconds (0 once finished)
  done: boolean; // listened to the end
  at?: number; // epoch ms of the last save — picks the most-recently-played part (legacy entries: 0)
  dur?: number; // the recording's length in seconds (absent in older entries)
  away?: true; // taken out of "Rozposlouchané"; the next save, so playing it again, drops this
}

type Store = Record<string, PartProgress>;

function readAll(): Store {
  try {
    return JSON.parse(localStorage.getItem(NS) || "{}") as Store;
  } catch {
    return {};
  }
}

function writeAll(s: Store): void {
  try {
    localStorage.setItem(NS, JSON.stringify(s));
  } catch {
    /* private mode / quota exceeded — progress is best-effort */
  }
}

export function getProgress(key: string): PartProgress | undefined {
  return readAll()[key];
}

export interface LastPlayed extends PartProgress {
  idx: string; // the díl, or "single"
  finished: number; // how many of the show's parts were heard to the end
}
let lastRaw = "";
let lastBySlug = new Map<string, LastPlayed>();
/** The part of a show that was played last. Lists ask once per card, so the store is parsed
 *  only when it has changed. */
export function lastPlayed(slug: string): LastPlayed | undefined {
  let raw = "{}";
  try {
    raw = localStorage.getItem(NS) || "{}";
  } catch {
    /* storage blocked: nothing was saved either */
  }
  if (raw !== lastRaw) {
    lastRaw = raw;
    lastBySlug = new Map();
    for (const [key, p] of Object.entries(readAll())) {
      const cut = key.lastIndexOf("#");
      const slug = key.slice(0, cut);
      const seen = lastBySlug.get(slug);
      const finished = (seen?.finished ?? 0) + (p.done ? 1 : 0);
      if (!seen || (p.at ?? 0) > (seen.at ?? 0)) lastBySlug.set(slug, { ...p, idx: key.slice(cut + 1), finished });
      else seen.finished = finished;
    }
  }
  return lastBySlug.get(slug);
}

/** Take shows out of "Rozposlouchané", or put them back. The places in them stay. */
export function putAway(slugs: string[], away: boolean): void {
  const s = readAll();
  for (const slug of slugs) {
    const p = s[`${slug}#${lastPlayed(slug)?.idx}`];
    if (!p) continue;
    if (away) p.away = true;
    else delete p.away;
  }
  writeAll(s);
}

/** True if any of a show's parts has saved progress (drives the "Pokračovat" affordance). */
export function showHasProgress(slug: string, parts: { idx: string | number }[]): boolean {
  const s = readAll();
  return parts.some((p) => s[`${slug}#${p.idx}`] != null);
}

/**
 * Pick the start index into an ordered (streamable) parts list for a smart "resume the
 * show" play: the most-recently-played part if it's unfinished; if that part is finished,
 * the first not-yet-finished part; if nothing's been played or everything's finished, the
 * first part. Position within the chosen part is restored separately (loadedmetadata resume).
 */
export function resumeStartIndex(slug: string, parts: { idx: string | number }[]): number {
  const s = readAll();
  // most-recently-saved part with progress (legacy entries: at=0; strict > keeps earliest on ties)
  let bestPos = -1;
  let bestAt = -Infinity;
  for (let i = 0; i < parts.length; i++) {
    const p = s[`${slug}#${parts[i]!.idx}`];
    if (!p) continue;
    const a = p.at ?? 0;
    if (bestPos < 0 || a > bestAt) {
      bestPos = i;
      bestAt = a;
    }
  }
  if (bestPos < 0) return 0; // never played → first part
  if (!s[`${slug}#${parts[bestPos]!.idx}`]!.done) return bestPos; // resume where they were
  // last-played part finished → first not-done part (ordered); all done → restart at 0
  for (let i = 0; i < parts.length; i++) {
    if (!s[`${slug}#${parts[i]!.idx}`]?.done) return i;
  }
  return 0;
}

function save(key: string, p: PartProgress): void {
  const s = readAll();
  s[key] = p;
  writeAll(s);
}

const lastSave = new WeakMap<HTMLAudioElement, number>();

function tracked(t: EventTarget | null): t is HTMLAudioElement {
  return t instanceof HTMLAudioElement && t.dataset[PKEY] != null;
}

function savePlace(a: HTMLAudioElement, at: number): void {
  const dur = Number.isFinite(a.duration) ? Math.round(a.duration) : undefined;
  save(a.dataset[PKEY]!, { t: a.currentTime, done: false, at, dur });
}

/** Save the place at once: on a pause, and when another recording takes over the player. */
export function keepPlace(a: HTMLAudioElement): void {
  if (!tracked(a) || getProgress(a.dataset[PKEY]!)?.done) return;
  const nearEnd = a.duration > 0 && a.currentTime >= a.duration - 1;
  if (a.currentTime > 1 && !nearEnd) savePlace(a, Date.now());
}

function markDone(a: HTMLAudioElement): void {
  save(a.dataset[PKEY]!, { t: 0, done: true, at: Date.now() });
  const li = a.closest(".part");
  if (li) {
    li.classList.add("part--played");
    li.querySelector(".part__resume")?.remove();
  }
}

/** Firefox also says that a recording is over when it broke down and what was in store has run out. */
export const cutShort = (a: HTMLAudioElement): boolean => a.ended && !!a.error;

/** Install the capture-phase listeners. Call once at startup. */
export function wireAudioProgress(): void {
  // Resume: seek to the saved position as soon as metadata is available.
  document.addEventListener(
    "loadedmetadata",
    (e) => {
      const a = e.target;
      if (!tracked(a)) return;
      const p = getProgress(a.dataset[PKEY]!);
      if (p && !p.done && p.t > 1 && a.currentTime < 1) {
        const dur = a.duration || p.t;
        try {
          a.currentTime = Math.min(p.t, dur - 1);
        } catch {
          /* not seekable yet — leave at 0 */
        }
      }
    },
    true,
  );

  // Persist position periodically while playing.
  document.addEventListener(
    "timeupdate",
    (e) => {
      const a = e.target;
      if (!tracked(a) || cutShort(a)) return;
      const now = Date.now();
      if (now - (lastSave.get(a) ?? 0) < SAVE_EVERY_MS) return;
      lastSave.set(a, now);
      if (getProgress(a.dataset[PKEY]!)?.done) return;
      // Count it listened once within ~1 min of the end — the listener needn't reach
      // the very last second. For short parts fall back to ~90% so a brief clip isn't
      // marked done almost at the start.
      if (a.duration > 0 && a.currentTime >= Math.max(a.duration - DONE_LEAD_SEC, a.duration * 0.9)) {
        markDone(a);
        return;
      }
      if (a.currentTime > 1) savePlace(a, now);
    },
    true,
  );

  // Persist immediately on pause (covers navigating away mid-part).
  document.addEventListener("pause", (e) => keepPlace(e.target as HTMLAudioElement), true);

  // Mark a part listened once it finishes.
  document.addEventListener(
    "ended",
    (e) => {
      if (tracked(e.target) && !cutShort(e.target)) markDone(e.target);
    },
    true,
  );
}
