// Persistent bottom player. A single <audio> lives in the app shell (Base.astro),
// OUTSIDE #app, so the SPA router's `app.innerHTML = …` never destroys it —
// playback continues while you click through other pages. Díl rows hand a track
// here via `.part__play` buttons (event-delegated, so re-rendered rows work).
//
// Progress (resume position + "listened") is handled by progress.ts: the shared
// <audio> carries `data-pkey="${slug}#${idx}"`, which its capture-phase listeners
// pick up — no extra wiring needed here.

import { api } from "./api.ts";
import { initPlayerDebug } from "./debug.ts";
import { attr, countParts, esc, formatDuration, ownPartTitle, splitTitle } from "./format.ts";
import { icon, setIcon } from "./icons.ts";
import { tint } from "./tint.ts";
import { fitScale } from "./scale.ts";
import { getProgress, keepPlace, resumeStartIndex } from "./progress.ts";
import { notice } from "./notice.ts";
import { getSavedShow, playUrl, savedCids, savedToDetail } from "./offline.ts";
import {
  initPlayerTranscript,
  closeTranscript,
  isTranscriptOpen,
  setTranscriptEnabled,
  transcriptOnTrackChange,
  transcriptOnTime,
} from "./player-transcript.ts";
import {
  clearQueue,
  enqueuePart,
  enqueueParts,
  getQueue,
  onQueueChange,
  queuedPartCount,
  removePart,
  shiftNext,
  takePart,
  type QueueItem,
  type QueuePart,
} from "./queue.ts";
import { logListen } from "./history.ts";
import { locked } from "./auth.ts";

interface Track {
  idx: string | number;
  title: string;
  streamUrl: string;
  durationSec: number | null;
  next?: string | number; // the díl after it, known also when it plays on its own from the queue
}
interface Queue {
  slug: string;
  showTitle: string;
  programme: string | null;
  artwork: string | null; // cover thumbnail shown at the left of the bar
  parts: Track[];
  index: number;
}

let q: Queue | null = null;
// Session back-stack of previously-played shows (in-memory; cleared on reload).
// "Previous" at the first díl pops this — the queue is consumed as it advances,
// so it can't provide the show we came from.
const back: Queue[] = [];
function pushBack(): void {
  if (q) {
    back.push(q);
    if (back.length > 50) back.shift();
  }
}

// Remember what's playing so a reload can re-open the bar at the same track.
const NOW_NS = "rozhlas:nowplaying:v1";

function rememberNow(): void {
  if (!q) return;
  try {
    localStorage.setItem(NOW_NS, JSON.stringify({ slug: q.slug, idx: q.parts[q.index]!.idx }));
  } catch {
    /* best-effort */
  }
}

/** The show in the player: the loaded one, or the one a reload is about to restore. */
export function currentSlug(): string | null {
  if (q) return q.slug;
  try {
    return (JSON.parse(localStorage.getItem(NOW_NS) || "null") as { slug?: string } | null)?.slug ?? null;
  } catch {
    return null;
  }
}

function forgetNow(): void {
  try {
    localStorage.removeItem(NOW_NS);
  } catch {
    /* best-effort */
  }
}

/** Streamable parts of a show as a play queue, in order. `saved` = CIDs downloaded on
 *  this device; their URLs are marked so the SW serves them from the stored blob. */
function buildParts(show: Awaited<ReturnType<typeof api.show>>, saved: Set<string>): Track[] {
  if (show.parts.length) {
    return show.parts
      .filter((p) => p.audio?.streamable && p.audio.streamUrl)
      .map((p, i, all) => ({
        idx: p.idx,
        title: p.title ?? `${p.idx}. díl`,
        streamUrl: playUrl(p.audio!.streamUrl!, saved),
        durationSec: p.durationSec ?? p.audio!.durationSec ?? null,
        next: all[i + 1]?.idx,
      }));
  }
  const a = show.audio.find((x) => x.streamable && x.streamUrl);
  return a
    ? [{ idx: "single", title: show.title, streamUrl: playUrl(a.streamUrl!, saved), durationSec: a.durationSec ?? null }]
    : [];
}

/** The show's streamable díly as queue parts (idx + label) — what "add all" enqueues. */
function buildQueueParts(show: Awaited<ReturnType<typeof api.show>>): QueuePart[] {
  if (show.parts.length) {
    return show.parts
      .filter((p) => p.audio?.streamable && p.audio.streamUrl)
      .map((p) => ({ idx: p.idx, title: p.title ?? `${p.idx}. díl` }));
  }
  const a = show.audio.find((x) => x.streamable && x.streamUrl);
  return a ? [{ idx: "single", title: show.title }] : [];
}

// Shell elements (resolved in initPlayer).
let bar: HTMLElement;
let audio: HTMLAudioElement;
let toggleBtn: HTMLButtonElement;
let prevBtn: HTMLButtonElement;
let nextBtn: HTMLButtonElement;
let back15: HTMLButtonElement;
let fwd15: HTMLButtonElement;
let titleLink: HTMLAnchorElement;
let artEl: HTMLElement;
let nowEl: HTMLElement;
let seek: HTMLInputElement;
let scaleEl: HTMLElement;
let posEl: HTMLElement;
let durEl: HTMLElement;
let queueToggle: HTMLButtonElement;
let queueBadge: HTMLElement;
let queuePanel: HTMLElement;
let seeking = false;
let shownSec = -1; // the second the clock shows, so it's written once a second, not on every tick
let listenLogged = false; // Historie: whether the current track's listen is recorded
let shownSlug = ""; // the show the bar shows, to tell another one from another díl
let onShow = (): void => {};

/** From here up the player is one bar; below it a compact row that opens to the full screen.
 *  The same width as in tokens.css. */
const wide = window.matchMedia("(min-width: 860px)");

/** Keep the end of the page clear of the fixed bar, which grows with the reader's text size.
 *  Usually the value in tokens.css is right and nothing is written: a write restyles the page. */
function watchBarHeight(): void {
  const root = document.documentElement;
  const row = bar.querySelector<HTMLElement>(".player__bar")!;
  new ResizeObserver(() => {
    const height = row.offsetHeight;
    if (!height || bar.classList.contains("is-open")) return; // locked, or a phone's full screen
    const style = getComputedStyle(root);
    const now = style.getPropertyValue("--player-h");
    const px = parseFloat(now) * (now.includes("rem") ? parseFloat(style.fontSize) : 1);
    if (Math.abs(height - px) > 1) root.style.setProperty("--player-h", `${height}px`);
  }).observe(row);
}

// ---- full screen (phone) ----

type Watcher = EventTarget & { destroy(): void };
let backWatcher: Watcher | null = null;
/** Let Android's back gesture close what covers the page on a phone, instead of leaving the
 *  page behind it (where the browser has CloseWatcher; elsewhere the buttons do). */
function watchBack(close: (() => void) | null): void {
  backWatcher?.destroy();
  backWatcher = null;
  const CloseWatcher = (window as unknown as { CloseWatcher?: new () => Watcher }).CloseWatcher;
  if (!close || !CloseWatcher || wide.matches) return;
  backWatcher = new CloseWatcher();
  backWatcher.addEventListener("close", close);
}

/** Everything behind the full screen is out of reach while it's open. */
function setBehind(inert: boolean): void {
  document.querySelectorAll<HTMLElement>(".site-header, .site-main, .site-footer, .tabbar").forEach((el) => (el.inert = inert));
}

function openPlayer(): void {
  if (wide.matches || bar.classList.contains("is-open")) return;
  bar.classList.add("is-open");
  document.documentElement.classList.add("has-sheet");
  setBehind(true);
  watchBack(() => closePlayer());
  document.getElementById("player-close")!.focus({ preventScroll: true });
}

export function closePlayer(returnFocus = true): void {
  if (!bar.classList.contains("is-open")) return;
  bar.classList.remove("is-open");
  document.documentElement.classList.remove("has-sheet");
  setBehind(false);
  watchBack(null);
  if (returnFocus) document.getElementById("player-open")!.focus({ preventScroll: true });
}

/** A panel covers the page on a phone: the tabs make room for it, the player row stays. */
function syncPanels(): void {
  const queue = queuePanelOpen();
  const open = queue || isTranscriptOpen();
  document.documentElement.classList.toggle("has-panel", open);
  watchBack(open ? () => (queue ? closeQueuePanel() : closeTranscript(true)) : null);
}

/** Skip ±15s within the current track (in-track seek, not a track/díl change). */
function skip(delta: number): void {
  if (locked()) return;
  if (!q || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  // Clamp below the very end so +15 can't trip `ended` → an accidental advanceQueue.
  audio.currentTime = Math.max(0, Math.min(audio.currentTime + delta, audio.duration - 0.5));
}

function clock(sec: number): string {
  return formatDuration(Math.max(0, Math.floor(sec || 0))) || "0:00";
}

/** Square cover; an empty one draws its own placeholder in CSS. */
function thumbHtml(url: string | null | undefined): string {
  return `<span class="cover">${url ? `<img src="${attr(url)}" alt="" loading="lazy" />` : ""}</span>`;
}

function setBarArt(url: string | null | undefined): void {
  artEl.innerHTML = url ? `<img src="${attr(url)}" alt="" />` : "";
  void tint(bar, url);
}

/** A play button turns into a pause button and back. */
function markPlaying(btn: HTMLElement, playing: boolean): void {
  setIcon(btn, playing ? "pause" : "play");
  btn.setAttribute("aria-label", playing ? "Pozastavit" : (btn.dataset.label ?? "Přehrát"));
}

/** Put the needle, the clock and the slider at `pos` of `dur` seconds. */
function showPosition(pos: number, dur: number): void {
  const at = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0;
  scaleEl.style.setProperty("--pos", `${(at * 100).toFixed(3)}%`);
  if (!seeking) seek.value = String(Math.round(at * 1000));
  const sec = Math.floor(pos);
  if (sec === shownSec) return;
  shownSec = sec;
  posEl.textContent = clock(pos);
  seek.setAttribute("aria-valuetext", `${clock(pos)} z ${clock(dur)}`);
}

/** A new recording: its length on the clock and on the scale. */
function showLength(dur: number): void {
  if (!Number.isFinite(dur)) return;
  shownSec = -1; // the slider's text includes the length
  durEl.textContent = clock(dur);
  fitScale(scaleEl, document.getElementById("player-labels")!, dur);
}

/** What is playing, in two lines: the work, and which part of it or who it is by. */
function trackLines(): { title: string; sub: string } {
  const t = q!.parts[q!.index]!;
  const show = splitTitle(q!.showTitle);
  // A queued díl is loaded on its own (one part), and still is "3. díl".
  const part = t.idx === "single" ? "" : q!.parts.length > 1 ? `${t.idx}. díl z ${q!.parts.length}` : `${t.idx}. díl`;
  return { title: show.name, sub: [part, part && ownPartTitle(q!.showTitle, t.title), show.by || q!.programme].filter(Boolean).join(" · ") };
}

/** Enable transport for the current state: play/next live only if a queue waits. */
function idleControls(): void {
  const hasQueue = getQueue().length > 0;
  toggleBtn.disabled = !hasQueue; // play can still start a waiting queue
  nextBtn.disabled = !hasQueue;
  prevBtn.disabled = true;
  back15.disabled = true; // in-track skip is meaningless with no track loaded
  fwd15.disabled = true;
  seek.disabled = true;
  nowEl.textContent = hasQueue ? `Ve frontě: ${countParts(getQueue().length)}` : "Vyberte si pořad";
}

/** Nothing loaded: neutral placeholder in the always-visible bar, transport dimmed. */
function setIdle(): void {
  titleLink.textContent = "Nic nehraje";
  titleLink.removeAttribute("href");
  setBarArt(null);
  markPlaying(toggleBtn, false);
  showLength(0);
  showPosition(0, 0);
  setTranscriptEnabled(false); // nothing playing → no transcript (also closes it)
  idleControls();
}

function pkey(slug: string, idx: string | number): string {
  return `${slug}#${idx}`;
}

/** Fetch a show, falling back to the offline-saved copy when the API is unreachable
 *  (so a downloaded show plays with no network). */
async function resolveShow(slug: string): Promise<Awaited<ReturnType<typeof api.show>> | null> {
  const live = await api.show(slug).catch(() => null);
  if (live) return live;
  const saved = await getSavedShow(slug);
  return saved ? savedToDetail(saved) : null;
}

/** Build a play queue from a show and start at the given díl id. */
// Set by a deep-link (e.g. a transcript hit) so load() seeks once metadata loads.
let pendingSeek: number | null = null;

// Bounded stall recovery. How many times in a row recover() has reloaded at the same
// stuck position with no real progress. Reset on genuine playback progress or a fresh
// user/auto play intent; once it exceeds the cap we stop looping and pause honestly.
let recoverTries = 0;
let recoverPos = -1;
function resetRecover(): void {
  recoverTries = 0;
  recoverPos = -1;
}
// Wired in initPlayer (the stall machinery lives there). cancelRecovery: drop an
// in-flight recovery reload, so a track change can't have the old díl's pending
// re-seek land on the new one. reloadAndPlay: reload the current src at its position
// and play — what a manual play does on an element that errored or was given up on.
let cancelRecovery = (): void => {};
let reloadAndPlay = (): void => {};

/** User/OS play intent: fresh recovery budget; an element that errored or that
 *  recover() gave up on won't come back from play() alone, so reload it first. */
function resume(): void {
  const stuck = !!audio.error || recoverTries > 3;
  resetRecover();
  if (stuck) reloadAndPlay();
  else play();
}

/** Sentinel `idx` for playFromSlug → smart "resume the show" (a control char can't
 *  collide with a real part idx, which is a positive number or "single"). */
export const RESUME = "\0resume";

export async function playFromSlug(
  slug: string,
  idx: string | number,
  seekSec?: number,
): Promise<boolean> {
  if (locked()) return false; // gate: no playback without unlock (belt; load() also guards)
  const wantSeek = seekSec != null && Number.isFinite(seekSec) ? seekSec : null;
  // RESUME sentinel ("resume the show"): if THIS show is already loaded, resolve the
  // target against the live queue (no refetch) so the toggle short-circuit can match —
  // a badge click on the already-playing resume target should toggle, not restart.
  let want = idx;
  if (idx === RESUME && q && q.slug === slug) {
    want = q.parts[resumeStartIndex(slug, q.parts)]?.idx ?? q.parts[q.index]?.idx ?? "";
  }
  // Same track already loaded → seek if asked, else just toggle.
  if (q && q.slug === slug && String(q.parts[q.index]?.idx) === String(want)) {
    if (wantSeek != null) {
      try {
        audio.currentTime = wantSeek;
      } catch {
        /* not seekable yet */
      }
      play();
    } else {
      toggle();
    }
    return true;
  }
  const [show, saved] = await Promise.all([resolveShow(slug), savedCids()]);
  const parts = show ? buildParts(show, saved) : [];
  if (!show || !parts.length) {
    notice(show ? "Tohle zatím přehrát nejde." : "Přehrát se nepovedlo. Zkontrolujte připojení.", { show: true });
    return false;
  }

  // RESUME → smart start (last-played part, or advance past a finished one); else the named díl.
  let start = idx === RESUME ? resumeStartIndex(slug, parts) : parts.findIndex((p) => String(p.idx) === String(idx));
  if (start < 0) start = 0;
  pendingSeek = wantSeek;
  if (q && q.slug !== slug) pushBack(); // leaving a different show → remember it
  q = { slug, showTitle: show.title, programme: show.showName, artwork: show.artworkUrl, parts, index: start };
  load(true);
  return true;
}

/**
 * Play a single queued díl: fetch its show, load just that díl as the now-playing
 * track. The rest of the Fronta stays queued and is pulled one díl at a time as this
 * one ends. Returns false if the díl isn't playable. Pushes the outgoing track onto
 * the back-stack so ⏮ can step back through played díly.
 */
async function playQueuePart(item: QueueItem): Promise<boolean> {
  const [show, saved] = await Promise.all([resolveShow(item.slug), savedCids()]);
  if (!show) return false;
  const track = buildParts(show, saved).find((t) => String(t.idx) === String(item.idx));
  if (!track) return false;
  pushBack(); // remember whatever we were on so ⏮ can return to it
  q = { slug: item.slug, showTitle: show.title, programme: show.showName, artwork: show.artworkUrl, parts: [track], index: 0 };
  load(true);
  return true;
}

/** Play the next queued díl, skipping any that can't be played. */
async function advanceQueue(): Promise<void> {
  let item = shiftNext();
  while (item) {
    if (await playQueuePart(item)) return;
    item = shiftNext(); // dead/unstreamable díl — skip to the next
  }
  forgetNow(); // queue exhausted — nothing left to restore
}

/**
 * Reopen the bar on the last-played track after a reload — paused, parked at
 * where the listener left off (progress.ts seeks the <audio> on first play).
 */
async function restoreNowPlaying(): Promise<void> {
  let saved: { slug: string; idx: string | number } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(NOW_NS) || "null");
  } catch {
    saved = null;
  }
  if (!saved?.slug) return;
  const [show, cids] = await Promise.all([resolveShow(saved.slug), savedCids()]);
  if (!show) return;
  const parts = buildParts(show, cids);
  if (!parts.length) return;
  let start = parts.findIndex((p) => String(p.idx) === String(saved!.idx));
  if (start < 0) start = 0;
  q = { slug: saved.slug, showTitle: show.title, programme: show.showName, artwork: show.artworkUrl, parts, index: start };
  load(false); // no autoplay — just show where we left off (bar is always visible)
}

/** Reflect the current track on the OS lock screen / media notification. */
function setMediaMetadata(title: string): void {
  if (!("mediaSession" in navigator) || !q) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist: q.programme ?? "Český rozhlas",
      album: q.showTitle,
      artwork: q.artwork ? [{ src: q.artwork, sizes: "400x400", type: "image/webp" }] : [],
    });
  } catch {
    /* MediaMetadata unsupported */
  }
}

/** Wire hardware/lock-screen media keys to the player (once, at startup). */
function initMediaSession(): void {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const set = (a: MediaSessionAction, h: MediaSessionActionHandler) => {
    try {
      ms.setActionHandler(a, h);
    } catch {
      /* this action is unsupported by the browser */
    }
  };
  set("play", resume); // OS "play" → fresh recovery budget (may retry a stalled position)
  set("pause", () => audio.pause());
  set("previoustrack", () => prev());
  set("nexttrack", () => next());
  set("seekbackward", () => skip(-15));
  set("seekforward", () => skip(15));
  set("seekto", (d) => {
    if (d.seekTime != null) {
      try {
        audio.currentTime = d.seekTime;
      } catch {
        /* not seekable yet */
      }
    }
  });
}

/** Reflect the real <audio>.paused state onto the toggle icon + Media Session. The
 *  icon is normally driven by `play`/`pause` events, but a *blocked* autoplay attempt
 *  (mobile background auto-advance) fires `play` first and then never truly plays — this
 *  re-syncs so the bar can't lie (a pause icon showing while nothing is playing). */
function syncPlayState(): void {
  const playing = !audio.paused;
  markPlaying(toggleBtn, playing);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
}

/** The single guarded resume point — every raw audio.play() routes through here so the
 *  gate can't be bypassed (Media Session, toggle, stall recovery, autoplay). */
function play(): void {
  if (locked()) return;
  // On mobile background auto-advance the (gesture-less) play() can be rejected; the
  // `play` event may have already flipped the icon to "playing", so re-sync to reality.
  audio.play().catch(() => syncPlayState());
}

/** After an auto-advance (`ended` → next díl), the first play() runs without a user
 *  gesture and, on a backgrounded mobile PWA, can be dropped or stall before any bytes
 *  arrive — the díl switches but never plays. Once the new díl actually has data, retry
 *  the play once, then reflect the true state on the bar. */
function resumeAfterAdvance(): void {
  audio.addEventListener(
    "canplay",
    () => {
      if (!locked() && audio.paused) play();
      syncPlayState();
    },
    { once: true },
  );
}

function load(autoplay: boolean): void {
  if (locked()) return; // gate: no track ever loads/plays for a locked visitor
  if (!q) return;
  const t = q.parts[q.index]!;
  listenLogged = false; // Historie: log this díl only after it actually plays ~6s
  cancelRecovery(); // the previous díl's pending recovery must not touch this one
  resetRecover(); // new track → fresh stall-recovery budget
  keepPlace(audio); // in the recording this one replaces
  audio.dataset.pkey = pkey(q.slug, t.idx); // progress.ts keys off this
  // The shell's <audio> is preload="none". Auto-advance can fire while the PWA is
  // backgrounded on mobile, where a lazy element won't fetch until foregrounded → the
  // next díl shows "playing" but never buffers. Buffer eagerly whenever we mean to play.
  if (autoplay) audio.preload = "auto";
  audio.src = t.streamUrl;
  audio.load();
  // Deep-link seek (transcript hit): jump to the timestamp once metadata loads,
  // overriding progress.ts's resume seek for this one navigation.
  if (pendingSeek != null) {
    const target = pendingSeek;
    pendingSeek = null;
    audio.addEventListener(
      "loadedmetadata",
      () => {
        try {
          audio.currentTime = target;
        } catch {
          /* not seekable */
        }
      },
      { once: true },
    );
  }
  const lines = trackLines();
  titleLink.textContent = lines.title;
  nowEl.textContent = lines.sub;
  setBarArt(q.artwork);
  setMediaMetadata(t.title); // OS lock-screen / media controls
  titleLink.href = `/show/${encodeURIComponent(q.slug)}`;
  toggleBtn.disabled = false;
  seek.disabled = false;
  prevBtn.disabled = false; // prev always at least restarts the díl
  back15.disabled = false;
  fwd15.disabled = false;
  nextBtn.disabled = q.index >= q.parts.length - 1 && getQueue().length === 0; // true dead-end only
  rememberNow(); // survive a reload
  if (q.slug !== shownSlug) {
    shownSlug = q.slug;
    onShow();
  }
  const dur = t.durationSec ?? 0;
  showLength(dur);
  if (autoplay) {
    showPosition(0, dur);
    play();
    void api.recordPlay(q.slug); // count a play per track start (knows the slug)
  } else {
    // Restored after a reload: reflect the saved resume position right away.
    const saved = getProgress(pkey(q.slug, t.idx));
    const pos = saved && !saved.done ? saved.t : 0;
    showPosition(pos, dur);
  }
  syncNowPlaying();
  if (queuePanelOpen()) renderQueuePanel(); // refresh the "Nyní hraje" row
  setTranscriptEnabled(true); // a track is loaded → the Přepis button is live
  transcriptOnTrackChange(); // refresh the panel for this díl if it's open
}

function toggle(): void {
  if (!q) {
    void advanceQueue(); // nothing loaded but a queue exists → start it
    return;
  }
  if (audio.paused) resume(); // user tapped play → fresh recovery budget
  else audio.pause();
}

function prev(): void {
  if (!q) return;
  if (audio.currentTime > 3) {
    audio.currentTime = 0; // restart the current díl (standard 3s rule)
    return;
  }
  if (q.index > 0) {
    q.index--; // previous díl within this show
    load(true);
    return;
  }
  const prevShow = back.pop(); // first díl → the previously-played show
  if (prevShow) {
    q = prevShow;
    load(true);
  } else {
    audio.currentTime = 0; // nothing behind → just restart
  }
}

function next(): void {
  if (!q) return;
  if (q.index < q.parts.length - 1) {
    q.index++; // next díl within this show
    load(true);
    return;
  }
  if (getQueue().length) void advanceQueue(); // last díl → next queued show
}

/**
 * Reflect the now-playing track in whatever the router just rendered into #app: the díl's row,
 * the page's main button and any card of the same show. Call after every render and on track
 * change.
 */
export function syncNowPlaying(): void {
  const playing = !!q && !audio.paused;
  const idx = q ? String(q.parts[q.index]!.idx) : "";
  document.querySelectorAll<HTMLElement>(".part").forEach((row) => {
    const mine = !!q && row.dataset.slug === q.slug && row.dataset.idx === idx;
    row.classList.toggle("part--playing", mine);
    const btn = row.querySelector<HTMLElement>(".part__play");
    if (btn) markPlaying(btn, mine && playing);
  });
  document.querySelectorAll<HTMLElement>(".show-card__badge").forEach((btn) => {
    const mine = !!q && btn.dataset.slug === q.slug && (btn.dataset.idx == null || btn.dataset.idx === idx);
    btn.dataset.label ??= btn.getAttribute("aria-label") ?? "";
    btn.classList.toggle("is-current", mine);
    markPlaying(btn, mine && playing);
  });
  document.querySelectorAll<HTMLElement>(".show-detail__badge").forEach((btn) => {
    const mine = !!q && btn.dataset.slug === q.slug;
    // once it has played, the place written on the button at render time is out of date
    if (mine && audio.currentTime > 1) btn.dataset.label = "Pokračovat";
    markPlaying(btn, mine && playing);
    btn.querySelector("span")!.textContent = mine && playing ? "Pozastavit" : btn.dataset.label!;
  });
}

// ---- queue panel ("Fronta") ----

function queuePanelOpen(): boolean {
  return !!queuePanel && !queuePanel.hidden;
}

function renderQueueBadge(): void {
  if (!queueBadge) return;
  const n = queuedPartCount();
  queueBadge.textContent = String(n);
  queueBadge.hidden = n === 0;
}

function bumpBadge(): void {
  queueBadge.classList.remove("badge--bump");
  void queueBadge.offsetWidth; // reflow so the animation restarts
  queueBadge.classList.add("badge--bump");
}

/**
 * One queued díl as a flat row (no show grouping): cover, work and díl, remove. Multi-part
 * "add all" therefore lists each díl as its own regular row.
 */
function renderQueueRow(it: QueueItem): string {
  const single = String(it.idx) === "single";
  const t = splitTitle(it.showTitle);
  const sub = single ? [t.by || it.showName] : [`${it.idx}. díl`, ownPartTitle(it.showTitle, it.partTitle), t.by];
  return (
    `<li class="qrow" data-slug="${attr(it.slug)}" data-idx="${attr(String(it.idx))}">` +
    thumbHtml(it.artworkUrl) +
    `<button class="qrow__play" type="button" title="Přehrát teď">` +
    `<span class="qrow__title">${esc(t.name)}</span>` +
    `<span class="qrow__sub">${esc(sub.filter(Boolean).join(" · "))}</span></button>` +
    `<button class="icon-btn" data-act="remove-part" type="button" aria-label="${attr(`Odebrat z fronty: ${t.name}${single ? "" : `, ${it.idx}. díl`}`)}" title="Odebrat z fronty">${icon("close", "icon--s")}</button></li>`
  );
}

function renderQueuePanel(): void {
  const items = getQueue();
  const now = q ? trackLines() : null;
  const nowRow = now
    ? `<h3>Nyní hraje</h3><div class="qrow">${thumbHtml(q!.artwork)}<div class="qrow__play"><span class="qrow__title">${esc(now.title)}</span>` +
      `<span class="qrow__sub">${esc(now.sub)}</span></div></div>`
    : "";
  const list = items.length
    ? `<h3>Dál ve frontě (${items.length})</h3><ol>${items.map(renderQueueRow).join("")}</ol>`
    : `<p class="panel__empty">Fronta je prázdná. Celý pořad i jednotlivé díly do ní přidáte tlačítkem se znaménkem plus.</p>`;
  const clear = items.length ? `<button class="btn btn--danger queue__clear" type="button">Vymazat</button>` : "";
  const scrolled = queuePanel.querySelector(".panel__body")?.scrollTop ?? 0;
  queuePanel.innerHTML =
    `<div class="panel__head"><h2>Fronta</h2>${clear}<button class="icon-btn queue__close" type="button" aria-label="Zavřít frontu" title="Zavřít frontu">${icon("close")}</button></div>` +
    `<div class="panel__body">${nowRow}${list}</div>`;
  queuePanel.querySelector(".panel__body")!.scrollTop = scrolled; // removing a row keeps your place
}

function openQueuePanel(): void {
  closePlayer(false); // on a phone the panel sits above the compact row, not over the full screen
  queuePanel.hidden = false;
  queueToggle.setAttribute("aria-expanded", "true");
  renderQueuePanel();
  syncPanels();
  queuePanel.querySelector<HTMLElement>(".queue__close")?.focus();
}

function closeQueuePanel(returnFocus = true): void {
  queuePanel.hidden = true;
  queueToggle.setAttribute("aria-expanded", "false");
  syncPanels();
  if (returnFocus) (wide.matches ? queueToggle : document.getElementById("player-open")!).focus();
}

/** Re-render badge (always) + panel (if open) whenever the queue changes. */
function onQueueChanged(): void {
  renderQueueBadge();
  if (queuePanelOpen()) renderQueuePanel();
  // The queue draining/filling can flip the "next" dead-end state.
  if (q) nextBtn.disabled = q.index >= q.parts.length - 1 && getQueue().length === 0;
  else idleControls(); // no track: play/next live only while a queue is waiting
}

/** A tick (and for a labelled button a word) for a moment after adding. */
function flashAdd(btn: HTMLButtonElement, text: string): void {
  const label = btn.querySelector<HTMLElement>(".queue-add__label");
  if (label) {
    label.dataset.idle ??= label.textContent ?? "";
    label.textContent = text;
  }
  btn.classList.add("is-added");
  setIcon(btn, "check");
  notice(text);
  setTimeout(() => {
    btn.classList.remove("is-added");
    setIcon(btn, "plus");
    if (label) label.textContent = label.dataset.idle!;
  }, 1300);
}

/** The bar is always visible; just make sure play can start a freshly-added queue. */
function surfaceBarForQueue(): void {
  if (!q) idleControls();
}

/**
 * "Add all díly" — the card only knows the count, so fetch the show once, queue all
 * its streamable díly, and report how many were *newly* added. The button is disabled
 * during the fetch, then flashes the result; resets on error.
 */
async function addAllToQueue(btn: HTMLButtonElement, slug: string): Promise<void> {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  try {
    const show = await resolveShow(slug);
    const parts = show ? buildQueueParts(show) : [];
    if (!parts.length) {
      notice("Přidat do fronty se nepovedlo. Zkontrolujte připojení.", { show: true });
      return;
    }
    const added = enqueueParts(
      slug,
      { showTitle: show!.title, showName: show!.showName, artworkUrl: show!.artworkUrl },
      parts,
    );
    flashAdd(btn, added > 0 ? "Přidáno" : "Už ve frontě");
    if (added > 0) bumpBadge();
    surfaceBarForQueue();
  } finally {
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
  }
}

/** Wire the shell player once at startup. `showChanged` is called whenever another show gets
 *  into the player. */
export function initPlayer(showChanged: () => void): void {
  onShow = showChanged;
  bar = document.getElementById("player")!;
  audio = document.getElementById("player-audio") as HTMLAudioElement;
  toggleBtn = document.getElementById("player-toggle") as HTMLButtonElement;
  prevBtn = document.getElementById("player-prev") as HTMLButtonElement;
  nextBtn = document.getElementById("player-next") as HTMLButtonElement;
  back15 = document.getElementById("player-back15") as HTMLButtonElement;
  fwd15 = document.getElementById("player-fwd15") as HTMLButtonElement;
  titleLink = document.getElementById("player-title") as HTMLAnchorElement;
  artEl = document.getElementById("player-art")!;
  nowEl = document.getElementById("player-now")!;
  seek = document.getElementById("player-seek") as HTMLInputElement;
  scaleEl = document.getElementById("player-scale")!;
  posEl = document.getElementById("player-pos")!;
  durEl = document.getElementById("player-dur")!;
  queueToggle = document.getElementById("player-queue-toggle") as HTMLButtonElement;
  queueBadge = document.getElementById("player-queue-badge")!;
  queuePanel = document.getElementById("player-queue")!;
  if (!bar || !audio) return;
  initPlayerDebug(audio); // no-op unless ?debug=1 — captures the auto-advance trace on real devices

  toggleBtn.addEventListener("click", toggle);
  back15.addEventListener("click", () => skip(-15));
  fwd15.addEventListener("click", () => skip(15));
  prevBtn.addEventListener("click", prev);
  nextBtn.addEventListener("click", next);
  document.getElementById("player-open")!.addEventListener("click", openPlayer);
  document.getElementById("player-close")!.addEventListener("click", () => closePlayer());
  titleLink.addEventListener("click", () => closePlayer(false)); // it leads to the show's page
  wide.addEventListener("change", () => closePlayer(false));
  watchBarHeight();

  // The play button of a card or of the show's page.
  const BADGE_SEL = ".show-card__badge, .show-detail__badge";
  const playBadge = (badge: HTMLElement) => {
    const slug = badge.dataset.slug;
    // data-idx set (a selection díl card) → play that pinned díl; else → smart resume
    // (last-played part of the show, or fresh from díl 1).
    if (slug) void playFromSlug(slug, badge.dataset.idx ?? RESUME);
  };
  document.addEventListener("click", (e) => {
    const badge = (e.target as HTMLElement).closest<HTMLElement>(BADGE_SEL);
    if (badge) playBadge(badge);
  });

  // Delegated: a click anywhere on a playable row (button, title, duration…)
  // plays that díl. Covers re-rendered rows since it's bound to document.
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest(".queue-add")) return; // the per-díl ＋ enqueues, doesn't play
    const row = target.closest<HTMLElement>(".part--playable");
    if (!row) return;
    e.preventDefault();
    const slug = row.dataset.slug;
    const idx = row.dataset.idx;
    if (slug && idx != null) void playFromSlug(slug, idx);
  });

  // Transcript hit (search result) or segment (detail-page přepis) → play the
  // show's díl at that timestamp.
  document.addEventListener("click", (e) => {
    const hit = (e.target as HTMLElement).closest<HTMLElement>(".tx-hit, .tx-seg");
    if (!hit) return;
    e.preventDefault();
    const slug = hit.dataset.slug;
    const part = hit.dataset.part; // "single" or a díl idx
    const seek = Number(hit.dataset.seek);
    if (slug && part != null) void playFromSlug(slug, part, Number.isFinite(seek) ? seek : undefined);
  });

  initMediaSession(); // OS lock-screen / media-key controls

  // ---- live transcript panel ("Přepis") ----
  initPlayerTranscript({
    audio,
    getCurrent: () => (q ? { slug: q.slug, partIdx: q.parts[q.index]!.idx } : null),
    seekTo: (s) => {
      try {
        audio.currentTime = s;
      } catch {
        /* not seekable yet */
      }
    },
    onBeforeOpen: () => {
      closeQueuePanel(false); // transcript + queue are mutually exclusive
      closePlayer(false);
    },
    onToggled: syncPanels,
  });

  // ---- queue ("Fronta") wiring ----
  // Once open, the panel stays open until the ✕ (or its toggle) — no auto-close
  // on outside clicks or Escape, so interacting elsewhere can't collapse it.
  queueToggle.addEventListener("click", () => {
    if (queuePanelOpen()) closeQueuePanel();
    else {
      closeTranscript(); // mutually exclusive with the transcript panel
      openQueuePanel();
    }
  });

  // "Add to queue" buttons on cards / detail (inside #app — delegated on document).
  document.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".queue-add");
    if (!btn) return;
    e.preventDefault();
    const slug = btn.dataset.slug;
    if (!slug) return;
    const meta = {
      showTitle: btn.dataset.title ?? slug,
      showName: btn.dataset.showname || null,
      artworkUrl: btn.dataset.artwork || null,
    };
    if (btn.dataset.idx != null) {
      // Single díl — all data is on the button, no fetch.
      const added = enqueuePart(slug, meta, {
        idx: btn.dataset.idx,
        title: btn.dataset.parttitle ?? `${btn.dataset.idx}. díl`,
      });
      flashAdd(btn, added ? "Přidáno" : "Už ve frontě");
      if (added) bumpBadge();
      surfaceBarForQueue();
    } else {
      // "Add all" — fetch the show and queue every streamable díl.
      void addAllToQueue(btn, slug);
    }
  });

  // Panel actions (play-now / reorder / remove / clear) — delegated on the panel.
  queuePanel.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest(".queue__close")) {
      closeQueuePanel();
      return;
    }
    const clearBtn = t.closest<HTMLButtonElement>(".queue__clear");
    if (clearBtn) {
      if (clearBtn.dataset.confirm === "1") clearQueue();
      else {
        clearBtn.dataset.confirm = "1"; // two-step confirm
        clearBtn.textContent = "Opravdu vymazat?";
      }
      return;
    }
    const row = t.closest<HTMLElement>(".qrow[data-slug]");
    if (!row) return;
    const slug = row.dataset.slug!;
    const idx = row.dataset.idx;
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "remove-part") removePart(slug, idx!);
    else if (t.closest(".qrow__play")) {
      // Play this díl now; every other queued díl stays put.
      const item = takePart(slug, idx!);
      if (item) {
        void playQueuePart(item);
        closeQueuePanel(false);
      }
    }
  });

  onQueueChange(onQueueChanged);
  onQueueChanged(); // initial badge from any persisted queue

  // Seek bar (0..1000 fraction of duration). Commit the seek ONCE, on release.
  // A type=range fires `input` continuously while dragging; writing currentTime on
  // every event fires a storm of range-request seeks that can wedge the streamed
  // <audio>. So during the drag we only preview the time, and seek on `change`.
  const seekPos = () => (audio.duration ? (Number(seek.value) / 1000) * audio.duration : 0);
  seek.addEventListener("input", () => {
    seeking = true;
    if (audio.duration) showPosition(seekPos(), audio.duration);
  });
  seek.addEventListener("change", () => {
    if (audio.duration) audio.currentTime = seekPos();
    seeking = false;
  });

  // Stall safeguard: if playback hangs (slow/aborted range request after a seek)
  // with no progress for a while, reload the src and restore the position so the
  // element self-heals — instead of needing a manual track switch to reset it.
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let recovering = false;
  let onMeta: (() => void) | null = null; // the in-flight reload's metadata handler
  let reloadGuard: ReturnType<typeof setTimeout> | undefined;
  const clearStall = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = undefined;
  };
  const endReload = () => {
    if (onMeta) audio.removeEventListener("loadedmetadata", onMeta);
    onMeta = null;
    if (reloadGuard) clearTimeout(reloadGuard);
    reloadGuard = undefined;
    recovering = false;
  };
  /** Reload the src and restore `pos` once metadata is back (then play if asked). If the
   *  reload itself never yields metadata, `recovering` would otherwise stay set forever
   *  and silence every later stall/error recovery — so a guard ends it and counts a try. */
  const reloadAt = (pos: number, thenPlay: boolean) => {
    endReload();
    clearStall();
    recovering = true;
    const handler = () => {
      endReload();
      try {
        if (pos > 0 && audio.duration) audio.currentTime = Math.min(pos, audio.duration - 0.5);
      } catch {
        /* not seekable yet */
      }
      if (thenPlay) play();
    };
    onMeta = handler;
    audio.addEventListener("loadedmetadata", handler);
    reloadGuard = setTimeout(() => {
      if (onMeta !== handler) return;
      endReload();
      if (thenPlay) recover();
    }, 15_000);
    audio.load();
  };
  cancelRecovery = () => {
    clearStall();
    endReload();
  };
  reloadAndPlay = () => reloadAt(audio.currentTime, true);
  const recover = () => {
    if (recovering || !audio.src) return;
    const pos = audio.currentTime;
    // Count consecutive recoveries stuck at the same position. If the source can't buffer
    // past this point (e.g. a slow IPFS-gateway range request after a seek/auto-advance),
    // reloading in a loop just aborts each play() ("interrupted by a new load") and
    // re-stalls — leaving a "playing" icon over silent audio (the reported mobile bug).
    // After a few no-progress tries, stop and pause honestly so the bar + OS reflect
    // reality; the stall is often intermittent and a later user/OS retry succeeds.
    if (Math.abs(pos - recoverPos) < 1) recoverTries++;
    else {
      recoverTries = 1;
      recoverPos = pos;
    }
    if (recoverTries > 3) {
      clearStall();
      audio.pause(); // real pause → the `pause` handler restores the icon + Media Session "paused"
      return;
    }
    reloadAt(pos, !audio.paused);
  };
  const armStall = () => {
    if (recovering) return;
    clearStall();
    // Only fire if playback truly makes no progress (timeupdate/playing clear it).
    stallTimer = setTimeout(() => { if (!audio.paused) recover(); }, 12_000);
  };
  audio.addEventListener("waiting", armStall);
  audio.addEventListener("stalled", armStall);
  audio.addEventListener("playing", clearStall);
  audio.addEventListener("pause", clearStall);
  // A failed load mid-recovery ends that recovery (its metadata will never come) and
  // counts as another try, so errors stay bounded instead of being ignored.
  audio.addEventListener("error", () => {
    endReload();
    recover();
  });

  // Show that it's still loading: a pause icon over silence looks broken.
  const syncBuffering = () => bar.classList.toggle("is-buffering", !audio.paused && audio.readyState < 3);
  for (const ev of ["play", "waiting", "playing", "canplay", "pause", "emptied", "error"]) audio.addEventListener(ev, syncBuffering);

  audio.addEventListener("timeupdate", () => {
    clearStall(); // real progress → not stuck
    // Clear the stall-recovery budget only on a genuine advance PAST the stuck point —
    // not the re-seek recover() itself performs (that also fires timeupdate, and would
    // otherwise reset the counter every cycle so it could never give up).
    if (audio.currentTime > recoverPos + 1) resetRecover();
    if (!seeking && audio.duration) showPosition(audio.currentTime, audio.duration);
    transcriptOnTime(audio.currentTime); // highlight + follow the speaking line
    if ("mediaSession" in navigator && audio.duration && Number.isFinite(audio.duration)) {
      try {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          position: Math.min(audio.currentTime, audio.duration),
          playbackRate: audio.playbackRate || 1,
        });
      } catch {
        /* setPositionState unsupported */
      }
    }
    // Historie: count a listen once the track has actually played ~6s (skips
    // scrubs/skips; restored-but-not-played tracks never reach this).
    if (q && !listenLogged && audio.currentTime > 6) {
      listenLogged = true;
      const t = q.parts[q.index]!;
      logListen({ slug: q.slug, title: q.showTitle, showName: q.programme, idx: t.idx, partTitle: t.title, next: t.next, artworkUrl: q.artwork });
    }
  });
  // The catalogue's length can be a few seconds off; the file itself knows.
  audio.addEventListener("loadedmetadata", () => showLength(audio.duration));
  audio.addEventListener("play", () => {
    markPlaying(toggleBtn, true);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    syncNowPlaying();
  });
  audio.addEventListener("pause", () => {
    markPlaying(toggleBtn, false);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    syncNowPlaying();
  });
  // Auto-advance to the next díl; also mark the finished one done in the live DOM.
  audio.addEventListener("ended", () => {
    if (q) {
      const t = q.parts[q.index]!;
      document
        .querySelector(`.part--playable[data-slug="${CSS.escape(q.slug)}"][data-idx="${CSS.escape(String(t.idx))}"]`)
        ?.classList.add("part--played");
      if (q.index < q.parts.length - 1) {
        q.index++;
        load(true);
        resumeAfterAdvance(); // ensure the next díl actually starts (mobile background)
      } else {
        void advanceQueue(); // last díl done → play the next queued show (or stop)
      }
    }
  });

  // The bar is part of the shell and always on screen. Start in the idle state,
  // then restore the last track (if any) over it.
  setIdle();
  void restoreNowPlaying(); // reopen the bar where we left off before a reload
}
