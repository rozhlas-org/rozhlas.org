// Persistent bottom player. A single <audio> lives in the app shell (Base.astro),
// OUTSIDE #app, so the SPA router's `app.innerHTML = …` never destroys it —
// playback continues while you click through other pages. Díl rows hand a track
// here via `.part__play` buttons (event-delegated, so re-rendered rows work).
//
// Progress (resume position + "listened") is handled by progress.ts: the shared
// <audio> carries `data-pkey="${slug}#${idx}"`, which its capture-phase listeners
// pick up — no extra wiring needed here.

import { api, type ShowDetail } from "./api.ts";
import { fewTries, online, within } from "./connection.ts";
import { initPlayerDebug } from "./debug.ts";
import { successor } from "./focus.ts";
import { attr, countParts, dots, esc, formatDuration, ownPartTitle, splitTitle } from "./format.ts";
import { icon, setIcon, tip } from "./icons.ts";
import { tint } from "./tint.ts";
import { fitScale } from "./scale.ts";
import { aloud, sayTime, sayTimeFrom, spoken } from "./spoken.ts";
import { cutShort, getProgress, keepPlace, resumeStartIndex } from "./progress.ts";
import { announce, confirmed, notice } from "./notice.ts";
import { canPlay, findLocal, findShow, isLocal, local, playableShows, spareUrl } from "./offline.ts";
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
  inQueuePart,
  onQueueChange,
  queuedPartCount,
  removePart,
  type QueueItem,
  type QueuePart,
} from "./queue.ts";
import { logListen } from "./history.ts";
import { wireRescue, type Rescue } from "./rescue.ts";
import { playSilence, prepareSilence } from "./silence.ts";
import { locked } from "./auth.ts";

interface Track {
  idx: string | number;
  title: string;
  streamUrl: string; // on the gateway; load() takes it from the device when it's there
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

/** Streamable parts of a show as a play queue, in order. */
function buildParts(show: ShowDetail): Track[] {
  if (show.parts.length) {
    return show.parts
      .filter((p) => p.audio?.streamable && p.audio.streamUrl)
      .map((p, i, all) => ({
        idx: p.idx,
        title: p.title ?? `${p.idx}. díl`,
        streamUrl: p.audio!.streamUrl!,
        durationSec: p.durationSec ?? p.audio!.durationSec ?? null,
        next: all[i + 1]?.idx,
      }));
  }
  const a = show.audio.find((x) => x.streamable && x.streamUrl);
  return a
    ? [{ idx: "single", title: show.title, streamUrl: a.streamUrl!, durationSec: a.durationSec ?? null }]
    : [];
}

/** The show's streamable díly as queue parts (idx + label) — what "add all" enqueues. */
function buildQueueParts(show: ShowDetail): QueuePart[] {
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
let saidSec = -Infinity; // the second the slider's words are about
const SAY_EVERY_SEC = 10;
let listenLogged = false; // Historie: whether the current track's listen is recorded
let shownSlug = ""; // the show the bar shows, to tell another one from another díl
let onShow = (): void => {};

/** From here up the player is one bar; below it a compact row that opens to the full screen.
 *  The same width as in tokens.css. */
const wide = window.matchMedia("(min-width: 53.75em)");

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

/** On a phone the full screen and the panels cover the page: everything behind is out of reach. */
function syncBehind(): void {
  const covered = !wide.matches && (bar.classList.contains("is-open") || queuePanelOpen() || isTranscriptOpen());
  document.querySelectorAll<HTMLElement>(".skip, .site-header, .site-main, .site-footer, .tabbar").forEach((el) => (el.inert = covered));
}

/** The title leads to the show's page. Not in the compact row: the button that opens the full screen
 *  lies over it there, and would take the taps of those who found the link without seeing it. */
function linkTitle(): void {
  if (q && (wide.matches || bar.classList.contains("is-open"))) titleLink.href = `/show/${encodeURIComponent(q.slug)}`;
  else titleLink.removeAttribute("href");
}

function openPlayer(): void {
  if (wide.matches || bar.classList.contains("is-open")) return;
  bar.classList.add("is-open");
  bar.setAttribute("role", "dialog");
  document.documentElement.classList.add("has-sheet");
  linkTitle();
  syncBehind();
  watchBack(() => closePlayer());
  document.getElementById("player-close")!.focus({ preventScroll: true });
}

export function closePlayer(returnFocus = true): void {
  if (!bar.classList.contains("is-open")) return;
  bar.classList.remove("is-open");
  bar.removeAttribute("role");
  document.documentElement.classList.remove("has-sheet");
  linkTitle();
  syncBehind();
  watchBack(null);
  if (returnFocus) document.getElementById("player-open")!.focus({ preventScroll: true });
}

/** A panel covers the page on a phone: the tabs make room for it, the player row stays. */
function syncPanels(): void {
  const queue = queuePanelOpen();
  const open = queue || isTranscriptOpen();
  document.documentElement.classList.toggle("has-panel", open);
  syncBehind();
  watchBack(open ? closePanel : null);
}

const closePanel = (): void => (queuePanelOpen() ? closeQueuePanel() : closeTranscript(true));

/** Skip ±15s within the current track (in-track seek, not a track/díl change). */
function skip(delta: number): void {
  if (locked()) return;
  if (!q || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  // Clamp below the very end so +15 can't trip `ended` → an accidental advanceQueue.
  const to = Math.max(0, Math.min(rescue.at() + delta, audio.duration - 0.5));
  goTo(to);
  if (audio.paused) announce(sayTime(to)); // there's no sound to tell
}

function clock(sec: number): string {
  return formatDuration(Math.max(0, Math.floor(sec || 0))) || "0:00";
}

/** Square cover; an empty one draws its own placeholder in CSS. */
function thumbHtml(url: string | null | undefined): string {
  return `<span class="cover">${url ? `<img src="${attr(local(url))}" alt="" loading="lazy" />` : ""}</span>`;
}

function setBarArt(url: string | null | undefined): void {
  artEl.innerHTML = url ? `<img src="${attr(local(url))}" alt="" />` : "";
  void tint(bar, url);
}

/** A play button turns into a pause button and back. Its name goes on saying what it plays. */
function markPlaying(btn: HTMLElement, playing: boolean): void {
  setIcon(btn, playing ? "pause" : "play");
  const label = btn.dataset.label ?? "Přehrát";
  btn.setAttribute("aria-label", playing ? label.replace(/^\p{L}+/u, "Pozastavit") : label);
}

/** The button of what is in the player, playing or not. */
function markCurrent(btn: HTMLElement, mine: boolean): void {
  if (mine) btn.setAttribute("aria-current", "true");
  else btn.removeAttribute("aria-current");
}

/** `disabled` drops the focus, so a button that has it only says that it does nothing now. */
function enable(btn: HTMLButtonElement, on: boolean): void {
  const held = !on && btn === document.activeElement;
  btn.disabled = !on && !held;
  if (held) btn.setAttribute("aria-disabled", "true");
  else btn.removeAttribute("aria-disabled");
}

/** Put the needle, the clock and the slider at `pos` of `dur` seconds.
 *  A slider that has the focus is left alone, a screen reader would talk over the recording with
 *  every change; and for the rest its words change only now and then. */
function showPosition(pos: number, dur: number): void {
  const at = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0;
  scaleEl.style.setProperty("--pos", `${(at * 100).toFixed(3)}%`);
  const sec = Math.floor(pos);
  if (sec === shownSec) return;
  shownSec = sec;
  posEl.textContent = clock(pos);
  if (seek === document.activeElement || seeking) return;
  seek.value = String(sec);
  if (Math.abs(sec - saidSec) >= SAY_EVERY_SEC) sayPosition(sec, dur);
}

/** The slider's value in words. The length is left out while it's being moved. */
function sayPosition(sec: number, dur?: number): void {
  saidSec = sec;
  seek.setAttribute("aria-valuetext", sayTime(sec) + (dur ? ` z ${sayTimeFrom(dur)}` : ""));
}

let length = 0;
/** A new recording: its length on the clock, the slider and the scale. */
function showLength(dur: number): void {
  if (!Number.isFinite(dur)) return;
  length = dur;
  shownSec = -1;
  saidSec = -Infinity; // the slider's words include the length
  durEl.textContent = clock(dur);
  seek.max = String(Math.max(1, Math.floor(dur)));
  fitScale(scaleEl, document.getElementById("player-labels")!, dur);
}

/** What is playing, in two lines: the work, and which part of it or who it is by. */
function trackLines(): { title: string; sub: string } {
  const t = q!.parts[q!.index]!;
  const show = splitTitle(q!.showTitle);
  // A queued díl is loaded on its own (one part), and still is "3. díl".
  const part = t.idx === "single" ? "" : q!.parts.length > 1 ? `${t.idx}. díl z ${q!.parts.length}` : `${t.idx}. díl`;
  return { title: show.name, sub: dots([part, part && ownPartTitle(q!.showTitle, t.title), show.by || q!.programme]) };
}

/** What came up after "previous" or "next". A díl that starts by itself introduces itself. */
function sayTrack(): void {
  const { title, sub } = trackLines();
  announce(aloud(dots([title, sub])));
}

/** Enable transport for the current state: play/next live only if a queue waits. */
function idleControls(): void {
  const hasQueue = getQueue().length > 0;
  enable(toggleBtn, hasQueue); // play can still start a waiting queue
  enable(nextBtn, hasQueue);
  enable(prevBtn, false);
  enable(back15, false); // in-track skip is meaningless with no track loaded
  enable(fwd15, false);
  seek.disabled = true;
  nowEl.textContent = hasQueue ? `Ve frontě: ${countParts(getQueue().length)}` : "Vyberte si pořad";
}

/** Nothing loaded: neutral placeholder in the always-visible bar, transport dimmed. */
function setIdle(): void {
  titleLink.textContent = "Nic nehraje";
  linkTitle();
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

/** Go to a place in the recording, also in one that hasn't come yet or has stopped coming. */
function goTo(sec: number): void {
  const again = wanted && isOver(); // what follows is still on its way
  rescue.moveTo(sec);
  keepPlace(audio, sec);
  if (audio.duration) showPosition(sec, audio.duration); // a recording that broke down doesn't tell
  if (again) play();
}

// The listener wants it to play. The element's own `paused` doesn't tell: it's also true when a
// recording broke down or is being loaded again (rescue.ts).
let wanted = false;
let rescue: Rescue; // wired in initPlayer

/** The listener wants it to play. */
function resume(): void {
  if (locked() || !q) return;
  choice = null;
  wanted = true;
  if (rescue.needed() && played) rescue.start();
  else {
    if (rescue.needed()) unlock(); // a rescue takes longer than the tap that it has to start in
    play();
  }
  syncPlayState();
}

const isOver = () => audio.ended && !cutShort(audio);
/** Play was pressed, on the bar or on the lock screen. When nothing is loaded, or it's over, the queue
 *  goes on. If it can't, what is loaded plays once more. */
function playOn(): void {
  if ((!q || isOver()) && getQueue().length) void advanceQueue().then((plays) => plays === false && resume());
  else resume();
}

/** …and wants it to stop. There may be nothing to pause, only a wait for a connection to end. */
function pause(): void {
  choice = null;
  ranOn = 0;
  playSilence(false); // before the recording: Chrome keeps on the lock screen what is paused last
  audio.pause();
  halt();
}

/** It's silent now, whoever has stopped it, and won't start by itself. */
function halt(): void {
  wanted = false;
  rescue.stop();
  syncPlayState();
}

/** Where the recording in the player can be had now, or null. Every try takes another way: from this
 *  page's database, through the service worker, which has its own access to it, from the gateway.
 *  Whether a way leads anywhere, one byte tells. */
async function reachable(tries: number, signal: AbortSignal): Promise<string | null> {
  const url = q!.parts[q!.index]!.streamUrl;
  await findLocal([url], true); // it may have been downloaded since, or its address has gone bad
  if (isLocal(url) && !tries) return local(url);
  const way = !online() || (isLocal(url) && tries === 1) ? spareUrl(url) : url;
  try {
    const res = await within(8000, fetch(way, { headers: { Range: "bytes=0-0" }, cache: "no-store", signal }));
    return res.ok ? way : null;
  } catch {
    return null;
  }
}

/** What was chosen or was to follow won't play. If the recording before it is over, that's the end. */
function letGo(): void {
  choice = null;
  if (isOver()) halt();
  else coverGap();
}

/** A button was pressed and nothing plays. `known`: there is such a recording, it just isn't ready. */
function cantPlay(known = false): void {
  letGo();
  if (!online()) notice("Bez připojení hraje jen to, co je stažené.");
  else notice(known ? "Tohle zatím přehrát nejde." : "Přehrát se nepovedlo. Zkontrolujte připojení.");
}

let played = false; // the <audio>, since the app was opened
/** An iPhone lets a script start a recording only during a tap, or once the element has been loaded
 *  during one. Finding the show takes longer than a tap, so this goes first. */
function unlock(): void {
  if (!played) audio.load();
}

// What was chosen and is still on its way. That can take long on a weak signal, and what was pressed
// last counts, not what comes last: another choice, a pause, or going on calls this one off.
let choice: object | null = null;
function choose(): object {
  unlock();
  prepareSilence(silenced);
  choice = {};
  coverGap();
  return choice;
}

/** Sentinel `idx` for playFromSlug → smart "resume the show" (a control char can't
 *  collide with a real part idx, which is a positive number or "single"). */
export const RESUME = "\0resume";

export async function playFromSlug(slug: string, idx: string | number, seekSec?: number): Promise<void> {
  if (locked()) return; // gate: no playback without unlock (belt; load() also guards)
  const from = Number.isFinite(seekSec) ? seekSec! : null;
  // The show in the player needs no looking up, and pressing what plays stops it. Except for a díl
  // from the queue that is over: it's there alone, and the show goes on with another one.
  const alone = q?.parts.length === 1 && q.parts[0]!.idx !== "single";
  if (q?.slug === slug && !(alone && isOver() && idx === RESUME)) {
    const current = q.parts[q.index]!;
    const now = q.parts.filter((p) => canPlay(p.streamUrl) || (p === current && audio.readyState > 2 && !audio.error));
    const want = idx !== RESUME ? idx : wanted ? current.idx : now[resumeStartIndex(slug, now)]?.idx;
    if (String(want) === String(current.idx)) {
      if (from != null) goTo(from);
      if (wanted && from == null) pause();
      else resume();
      return;
    }
  }
  const mine = choose();
  const show = await findShow(slug).catch(() => undefined);
  if (mine !== choice) return;
  choice = null;
  const parts = show ? buildParts(show) : [];
  // RESUME → smart start (last-played part, or advance past a finished one), among those that play
  // now, as the button says; else the named díl. The rest of the show follows when it can be had.
  const now = parts.filter((p) => canPlay(p.streamUrl));
  const track = idx === RESUME ? now[resumeStartIndex(slug, now)] : (parts.find((p) => String(p.idx) === String(idx)) ?? parts[0]);
  if (!show || !track || !now.includes(track)) return cantPlay(show !== undefined);

  if (q && q.slug !== slug) pushBack(); // leaving a different show → remember it
  q = { slug, showTitle: show.title, programme: show.showName, artwork: show.artworkUrl, parts, index: parts.indexOf(track) };
  load(true, from);
}

/**
 * Play a single queued díl: fetch its show, load just that díl as the now-playing track and take it
 * out of the Fronta. The rest stays queued and is pulled one díl at a time as this one ends. Pushes
 * the outgoing track onto the back-stack so ⏮ can step back through played díly.
 * "away": it can't be had now. "gone": there is no such recording any more. "off": something else
 * was pressed meanwhile.
 */
async function playQueued(item: QueueItem, mine = choose()): Promise<"plays" | "away" | "gone" | "off"> {
  const show = await findShow(item.slug).catch(() => undefined);
  if (mine !== choice) return "off";
  if (!inQueuePart(item.slug, item.idx)) return "gone"; // taken out meanwhile
  const track = show && buildParts(show).find((t) => String(t.idx) === String(item.idx));
  if (!track) return show === undefined || !online() ? "away" : "gone";
  if (!canPlay(track.streamUrl)) return "away";
  choice = null;
  removePart(item.slug, item.idx);
  pushBack(); // remember whatever we were on so ⏮ can return to it
  q = { slug: item.slug, showTitle: show.title, programme: show.showName, artwork: show.artworkUrl, parts: [track], index: 0 };
  load(true);
  return "plays";
}

/** Play the next queued díl. What can't be had without a connection keeps its place in the queue,
 *  and something further on that is on this device plays instead. False when there is nothing to
 *  play, undefined when it was called off. */
async function advanceQueue(): Promise<boolean | undefined> {
  const mine = choose();
  const here = new Set((await playableShows()).flatMap((s) => s.parts.map((p) => pkey(s.slug, p.partIdx))));
  let away = !online();
  let left = false;
  for (const item of getQueue()) {
    const result = away && !here.has(pkey(item.slug, item.idx)) ? "away" : await playQueued(item, mine);
    if (result === "plays") return true;
    if (result === "off") return;
    if (result === "gone") removePart(item.slug, item.idx);
    else away = left = true; // one long wait for an answer is enough
  }
  if (mine !== choice) return;
  if (left) cantPlay();
  else {
    letGo();
    forgetNow(); // queue exhausted — nothing left to restore
  }
  return false;
}

/**
 * Reopen the bar on the last-played track after a reload — paused, parked at
 * where the listener left off. False when the show couldn't be reached.
 */
async function restoreNowPlaying(): Promise<boolean> {
  let saved: { slug: string; idx: string | number } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(NOW_NS) || "null");
  } catch {
    saved = null;
  }
  if (q || !saved?.slug) return true;
  const show = await findShow(saved.slug).catch(() => undefined);
  if (show === undefined) return false;
  const parts = show ? buildParts(show) : [];
  if (!show || !parts.length || q) return true; // or something has started meanwhile
  let start = parts.findIndex((p) => String(p.idx) === String(saved!.idx));
  if (start < 0) start = 0;
  q = { slug: saved.slug, showTitle: show.title, programme: show.showName, artwork: show.artworkUrl, parts, index: start };
  load(false); // no autoplay — just show where we left off (bar is always visible)
  return true;
}

/** Reflect the current track on the OS lock screen / media notification. */
function setMediaMetadata(title: string): void {
  if (!("mediaSession" in navigator) || !q) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist: q.programme ?? "Český rozhlas",
      album: q.showTitle,
      artwork: q.artwork ? [{ src: local(q.artwork), sizes: "400x400", type: "image/webp" }] : [],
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
  set("play", playOn);
  set("pause", pause);
  set("previoustrack", () => prev());
  set("nexttrack", () => next());
  set("seekbackward", () => skip(-15));
  set("seekforward", () => skip(15));
  set("seekto", (d) => d.seekTime != null && goTo(d.seekTime));
}

const RATE_NS = "rozhlas:rate:v1";
/** How fast it's played, kept for the next time. */
function initSpeed(): void {
  const pick = document.getElementById("player-speed") as HTMLSelectElement;
  const set = () => (audio.defaultPlaybackRate = audio.playbackRate = Number(pick.value)); // the default is what the next recording starts with
  try {
    const kept = localStorage.getItem(RATE_NS);
    if (kept && [...pick.options].some((o) => o.value === kept)) pick.value = kept;
  } catch {
    /* storage blocked: the usual speed */
  }
  set();
  pick.addEventListener("change", () => {
    set();
    try {
      localStorage.setItem(RATE_NS, pick.value);
    } catch {
      /* only for now, then */
    }
  });
}

/** Reflect on the bar, in the page and on the lock screen whether it plays. The icon is normally
 *  driven by `play`/`pause` events, but a *blocked* autoplay attempt (mobile background
 *  auto-advance) fires `play` first and then never truly plays, and a recording that broke down
 *  fires nothing. */
function syncPlayState(): void {
  markPlaying(toggleBtn, wanted);
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = wanted ? "playing" : "paused";
  syncNowPlaying();
  syncBuffering();
}

/** It should play, and doesn't yet or for the moment. */
const buffering = () => wanted && (audio.paused || audio.readyState < 3 || nowEl.dataset.waiting === "1");

/** Is there something to go on with when this one is over? */
const hasNext = () => !!q && (q.index < q.parts.length - 1 || getQueue().length > 0);

const LAST_SEC = 60;
/** With the screen off silence plays whenever nothing else would, so that the phone doesn't close the
 *  app: while a recording is on its way or has broken off, and from the last minute of one that
 *  another will follow. */
function coverGap(): void {
  const endsSoon = audio.duration - audio.currentTime < LAST_SEC * audio.playbackRate; // or it's over
  playSilence(document.hidden && (!!choice || (buffering() && !isOver()) || (wanted && endsSoon && hasNext())));
}
/** The phone has paused the silence, so nothing is to follow it. */
const silenced = () => void ((choice || buffering()) && pause());

let slowLoad: ReturnType<typeof setTimeout> | undefined;
/** Show that it's still loading, and say it if it takes long: a pause icon over silence looks broken. */
function syncBuffering(): void {
  coverGap();
  const on = buffering();
  if (on === bar.classList.contains("is-buffering")) return;
  bar.classList.toggle("is-buffering", on);
  clearTimeout(slowLoad);
  if (on) slowLoad = setTimeout(() => announce("Nahrávka se načítá"), 2000);
}

/** The single guarded resume point — every raw audio.play() routes through here so the
 *  gate can't be bypassed (Media Session, toggle, stall recovery, autoplay). */
function play(): void {
  if (locked()) return;
  prepareSilence(silenced);
  wanted = true;
  // On mobile background auto-advance the (gesture-less) play() can be rejected; the
  // `play` event may have already flipped the icon to "playing", so re-sync to reality.
  audio.play().catch((err: DOMException) => {
    if (err.name === "NotAllowedError") halt(); // only a tap can start it
    else syncPlayState();
  });
}

let ranOn = 0; // when a díl ended and the next one took over
const SOON_MS = 5000;
/** When one díl runs into the next, the first play() goes without a user gesture and, on a
 *  backgrounded mobile PWA, can be dropped: the díl switches but never plays. So it's tried once
 *  again as soon as there are data. Not when they take long: the silence may be somebody's wish. */
function playAgain(): void {
  if (!ranOn) return;
  const soon = Date.now() - ranOn < SOON_MS;
  ranOn = 0;
  if (soon && audio.paused) play();
  syncPlayState();
}

/** Put the current díl in the player. `from`: the second to start at, if not where it was left. */
function load(autoplay: boolean, from: number | null = null): void {
  if (locked()) return; // gate: no track ever loads/plays for a locked visitor
  if (!q) return;
  const t = q.parts[q.index]!;
  listenLogged = false; // Historie: log this díl only after it actually plays ~6s
  if (played) keepPlace(audio, rescue.at()); // in the recording this one replaces
  audio.dataset.pkey = pkey(q.slug, t.idx); // progress.ts keys off this
  // The shell's <audio> is preload="none". Auto-advance can fire while the PWA is
  // backgrounded on mobile, where a lazy element won't fetch until foregrounded → the
  // next díl shows "playing" but never buffers. Buffer eagerly whenever we mean to play.
  if (autoplay) {
    audio.preload = "auto";
    wanted = true;
    playSilence(document.hidden); // before what plays now is taken out
  }
  ranOn = 0;
  const left = getProgress(audio.dataset.pkey);
  const start = from ?? (left && !left.done ? left.t : 0); // where it was left
  rescue.put(local(t.streamUrl), start);
  const lines = trackLines();
  titleLink.textContent = lines.title;
  nowEl.innerHTML = spoken(lines.sub);
  setBarArt(q.artwork);
  setMediaMetadata(t.title); // OS lock-screen / media controls
  linkTitle();
  enable(toggleBtn, true);
  seek.disabled = false;
  enable(prevBtn, true); // prev always at least restarts the díl
  enable(back15, true);
  enable(fwd15, true);
  syncNext();
  rememberNow(); // survive a reload
  if (q.slug !== shownSlug) {
    shownSlug = q.slug;
    onShow();
  }
  const dur = t.durationSec ?? 0;
  showLength(dur);
  showPosition(start, dur); // it may take long to come
  if (autoplay) {
    play();
    void api.recordPlay(q.slug); // count a play per track start (knows the slug)
  }
  syncNowPlaying();
  if (queuePanelOpen()) renderQueuePanel(); // refresh the "Nyní hraje" row
  setTranscriptEnabled(true); // a track is loaded → the Přepis button is live
  transcriptOnTrackChange(); // refresh the panel for this díl if it's open
}

/** "Next" does nothing only at a true dead end. */
function syncNext(): void {
  enable(nextBtn, hasNext());
}

function toggle(): void {
  if (wanted) pause();
  else playOn();
}

function prev(): void {
  if (!q) return;
  choice = null;
  coverGap();
  if (rescue.at() > 3) return goTo(0); // restart the current díl (standard 3s rule)
  if (q.index > 0) {
    q.index--; // previous díl within this show
    load(true);
    return sayTrack();
  }
  const prevShow = back.pop(); // first díl → the previously-played show
  if (prevShow) {
    q = prevShow;
    load(true);
    sayTrack();
  } else goTo(0); // nothing behind → just restart
}

function next(): void {
  if (q && q.index < q.parts.length - 1) {
    choice = null;
    q.index++; // next díl within this show
    load(true);
    return sayTrack();
  }
  if (getQueue().length) void advanceQueue().then((plays) => plays && sayTrack()); // last díl → next queued show
  else letGo();
}

/**
 * Reflect the now-playing track in whatever the router just rendered into #app: the díl's row,
 * the page's main button and any card of the same show. Call after every render and on track
 * change.
 */
export function syncNowPlaying(): void {
  const playing = !!q && wanted;
  const idx = q ? String(q.parts[q.index]!.idx) : "";
  document.querySelectorAll<HTMLElement>(".part").forEach((row) => {
    const mine = !!q && row.dataset.slug === q.slug && row.dataset.idx === idx;
    row.classList.toggle("part--playing", mine);
    const btn = row.querySelector<HTMLElement>(".part__play");
    if (!btn) return;
    markPlaying(btn, mine && playing);
    markCurrent(btn, mine);
  });
  document.querySelectorAll<HTMLElement>(".show-card__badge").forEach((btn) => {
    const mine = !!q && btn.dataset.slug === q.slug && (btn.dataset.idx == null || btn.dataset.idx === idx);
    btn.dataset.label ??= btn.getAttribute("aria-label") ?? "";
    btn.classList.toggle("is-current", mine);
    markPlaying(btn, mine && playing);
    markCurrent(btn, mine);
  });
  document.querySelectorAll<HTMLElement>(".show-detail__badge").forEach((btn) => {
    const mine = !!q && btn.dataset.slug === q.slug;
    // once it has played, the place written on the button at render time is out of date
    if (mine && rescue.at() > 1) btn.dataset.label = "Pokračovat";
    setIcon(btn, mine && playing ? "pause" : "play");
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
  queueBadge.innerHTML = spoken(String(n), `(${aloud(countParts(n))})`);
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
  const sub = dots(single ? [t.by || it.showName] : [`${it.idx}. díl`, ownPartTitle(it.showTitle, it.partTitle), t.by]);
  return (
    `<li class="qrow" data-slug="${attr(it.slug)}" data-idx="${attr(String(it.idx))}">` +
    thumbHtml(it.artworkUrl) +
    `<button class="qrow__play" type="button"><span class="vh">Přehrát teď: </span>` +
    `<span class="qrow__title" title="Přehrát teď">${esc(t.name)}</span> <span class="qrow__sub">${sub && spoken(sub, `(${aloud(sub)})`)}</span></button>` +
    `<button class="icon-btn" data-act="remove-part" type="button" aria-label="${attr(`Odebrat z fronty: ${t.name}${single ? "" : `, ${it.idx}. díl`}`)}">${tip("Odebrat z fronty", icon("close", "icon--s"))}</button></li>`
  );
}

function renderQueuePanel(): void {
  const items = getQueue();
  const now = q ? trackLines() : null;
  const nowRow = now
    ? `<h4>Nyní hraje</h4><div class="qrow">${thumbHtml(q!.artwork)}<div class="qrow__play"><span class="qrow__title">${esc(now.title)}</span>` +
      `<span class="qrow__sub">${spoken(now.sub)}</span></div></div>`
    : "";
  const list = items.length
    ? `<h4>Dál ve frontě (${items.length})</h4><ol role="list">${items.map(renderQueueRow).join("")}</ol>`
    : `<p class="panel__empty">Fronta je prázdná. Celý pořad i jednotlivé díly do ní přidáte tlačítkem se znaménkem plus.</p>`;
  const clear = items.length ? `<button class="btn btn--danger queue__clear" type="button">Vymazat</button>` : "";
  const scrolled = queuePanel.querySelector(".panel__body")?.scrollTop ?? 0;
  queuePanel.innerHTML =
    `<div class="panel__head"><h3>Fronta</h3>${clear}<button class="icon-btn queue__close" type="button" aria-label="Zavřít frontu">${tip("Zavřít frontu", icon("close"))}</button></div>` +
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
  if (q) syncNext();
  else idleControls(); // no track: play/next live only while a queue is waiting
}

/** A tick (and for a labelled button a word) for a moment after adding `n` díly. */
function flashAdd(btn: HTMLButtonElement, n: number): void {
  const text = n ? "Přidáno" : "Už ve frontě";
  const label = btn.querySelector<HTMLElement>(".queue-add__label");
  if (label) {
    label.dataset.idle ??= label.textContent ?? "";
    label.textContent = text;
  }
  btn.classList.add("is-added");
  setIcon(btn, "check");
  announce(n > 1 ? `Do fronty přidáno: ${aloud(countParts(n))}` : n ? "Přidáno do fronty" : "Už je ve frontě");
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
 * its streamable díly, and report how many were *newly* added. During the fetch the button
 * is only busy: disabling it would take the focus away.
 */
async function addAllToQueue(btn: HTMLButtonElement, slug: string): Promise<void> {
  if (btn.getAttribute("aria-busy") === "true") return;
  btn.setAttribute("aria-busy", "true");
  try {
    const show = await findShow(slug).catch(() => null);
    const parts = show ? buildQueueParts(show) : [];
    if (!parts.length) {
      notice("Přidat do fronty se nepovedlo. Zkontrolujte připojení.");
      return;
    }
    const added = enqueueParts(
      slug,
      { showTitle: show!.title, showName: show!.showName, artworkUrl: show!.artworkUrl },
      parts,
    );
    flashAdd(btn, added);
    if (added > 0) bumpBadge();
    surfaceBarForQueue();
  } finally {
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
  wide.addEventListener("change", () => {
    closePlayer(false);
    linkTitle();
    syncPanels();
  });
  // Where the browser has no CloseWatcher. On a wide screen the panels don't cover anything and
  // stay until their own button closes them.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || wide.matches) return;
    if (bar.classList.contains("is-open")) closePlayer();
    else if (queuePanelOpen() || isTranscriptOpen()) closePanel();
  });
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

  // A place found in a transcript → play the show's díl from there.
  document.addEventListener("click", (e) => {
    const hit = (e.target as HTMLElement).closest<HTMLElement>("[data-seek]");
    if (!hit) return;
    e.preventDefault();
    const slug = hit.dataset.slug;
    const part = hit.dataset.part; // "single" or a díl idx
    const seek = Number(hit.dataset.seek);
    if (slug && part != null) void playFromSlug(slug, part, Number.isFinite(seek) ? seek : undefined);
  });

  initMediaSession(); // OS lock-screen / media-key controls
  initSpeed();

  // ---- live transcript panel ("Přepis") ----
  initPlayerTranscript({
    at: () => rescue.at(),
    getCurrent: () => (q ? { slug: q.slug, partIdx: q.parts[q.index]!.idx } : null),
    seekTo: goTo,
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
      flashAdd(btn, added ? 1 : 0);
      if (added) bumpBadge();
      surfaceBarForQueue();
    } else {
      // "Add all" — fetch the show and queue every streamable díl.
      void addAllToQueue(btn, slug);
    }
  });

  // Panel actions (play-now / remove / clear). On the document, or a screen reader would call
  // the whole panel clickable.
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (!queuePanel.contains(t)) return;
    if (t.closest(".queue__close")) {
      closeQueuePanel();
      return;
    }
    const clearBtn = t.closest<HTMLButtonElement>(".queue__clear");
    if (clearBtn) {
      if (!confirmed(e, clearBtn)) return;
      clearQueue();
      announce("Fronta je prázdná");
      queuePanel.querySelector<HTMLElement>(".queue__close")!.focus();
      return;
    }
    const row = t.closest<HTMLElement>(".qrow[data-slug]");
    if (!row) return;
    const slug = row.dataset.slug!;
    const idx = row.dataset.idx;
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "remove-part") {
      const at = [...queuePanel.querySelectorAll(".qrow[data-slug]")].indexOf(row);
      removePart(slug, idx!);
      announce("Odebráno z fronty");
      // a keyboard goes on from the row that took its place
      (successor("#player-queue [data-act=remove-part]", at) ?? queuePanel.querySelector<HTMLElement>(".queue__close")!).focus({ preventScroll: true });
    } else if (t.closest(".qrow__play")) {
      // Play this díl now; every other queued díl stays put.
      const item = getQueue().find((i) => i.slug === slug && String(i.idx) === idx);
      if (item) void playQueued(item).then((result) => (result === "away" || result === "gone") && cantPlay(result === "gone"));
      closeQueuePanel();
    }
  });

  onQueueChange(onQueueChanged);
  onQueueChanged(); // initial badge from any persisted queue

  // The slider, in seconds. The recording moves ONCE, when the slider stops: every write to
  // currentTime is a new range request, and a drag or a held key would fire a storm of them that
  // can wedge the streamed <audio>. Until then only the needle and the clock move.
  let dragged = false;
  let of = ""; // the recording that is being moved; it may end under the finger
  let settle: ReturnType<typeof setTimeout> | undefined;
  const place = () => (seeking ? Number(seek.value) : rescue.at());
  const slide = (sec: number) => {
    if (!seeking) of = audio.dataset.pkey!;
    seeking = true;
    const to = Math.max(0, Math.min(sec, audio.duration - 0.5)); // the very end would start the next díl
    seek.value = String(Math.round(to));
    showPosition(to, audio.duration);
    sayPosition(Math.round(to));
  };
  const land = () => {
    clearTimeout(settle);
    if (audio.duration && of === audio.dataset.pkey) goTo(Math.min(Number(seek.value), audio.duration - 0.5));
    seeking = false;
  };
  const landSoon = () => {
    clearTimeout(settle);
    settle = setTimeout(land, 400);
  };
  seek.addEventListener("pointerdown", () => (dragged = true));
  seek.addEventListener("input", () => audio.duration && slide(Number(seek.value)));
  seek.addEventListener("change", () => {
    if (dragged) land();
    else landSoon(); // a screen reader on a phone moves it with flicks, each one a change
    dragged = false;
  });
  // Its own steps on keys: a second, the default one, is no way through half an hour. A flick
  // can come as an arrow too, so with a finger the steps are longer.
  const step = window.matchMedia("(pointer: coarse)").matches ? 30 : 5;
  seek.addEventListener("keydown", (e) => {
    if (!audio.duration || e.ctrlKey || e.metaKey || e.altKey) return;
    const at = place();
    const to = {
      ArrowRight: at + step, ArrowUp: at + step, ArrowLeft: at - step, ArrowDown: at - step,
      PageUp: at + 60, PageDown: at - 60, Home: 0, End: audio.duration,
    }[e.key];
    if (to == null) return;
    e.preventDefault();
    slide(to);
    landSoon();
  });
  seek.addEventListener("focus", () => audio.duration && sayPosition(Math.floor(rescue.at()), audio.duration));

  rescue = wireRescue(audio, {
    wanted: () => wanted,
    source: reachable,
    play,
    onWaiting: (on) => {
      if (!q || on === (nowEl.dataset.waiting === "1")) return;
      nowEl.dataset.waiting = on ? "1" : "";
      nowEl.innerHTML = on ? "Čekám na připojení" : spoken(trackLines().sub);
      if (on) announce("Čekám na připojení");
      syncBuffering();
    },
    onGiveUp: (reached) => {
      pause();
      notice(reached ? "Nahrávka se nenačítá. Zkuste ji za chvíli pustit znovu." : "Připojení se nevrátilo. Až bude, pusťte nahrávku znovu.");
    },
  });
  for (const ev of ["waiting", "playing", "canplay", "emptied", "error"]) audio.addEventListener(ev, syncBuffering);
  audio.addEventListener("canplay", playAgain);

  // The catalogue's length can be a few seconds off. The file itself knows, in WebKit a bit later.
  const trueLength = () => audio.duration > 1 && audio.duration !== length && showLength(audio.duration);
  audio.addEventListener("loadedmetadata", trueLength);
  document.addEventListener("visibilitychange", coverGap);
  audio.addEventListener("timeupdate", () => {
    trueLength();
    coverGap();
    const at = rescue.at();
    if (!seeking && audio.duration) showPosition(at, audio.duration);
    transcriptOnTime(at); // highlight + follow the speaking line
    if ("mediaSession" in navigator && audio.duration && Number.isFinite(audio.duration)) {
      try {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          position: Math.min(at, audio.duration),
          playbackRate: audio.playbackRate || 1,
        });
      } catch {
        /* setPositionState unsupported */
      }
    }
    // Historie: count a listen once the track has actually played ~6s (skips
    // scrubs/skips; restored-but-not-played tracks never reach this, and neither
    // does one that never came, which has a place all the same).
    if (q && !listenLogged && audio.currentTime > 6) {
      listenLogged = true;
      const t = q.parts[q.index]!;
      logListen({ slug: q.slug, title: q.showTitle, showName: q.programme, idx: t.idx, partTitle: t.title, next: t.next, artworkUrl: q.artwork });
    }
  });
  let broke = -Infinity;
  audio.addEventListener("error", (e) => (broke = e.timeStamp));
  // Also when it wasn't our button: headphones pulled out, a call, the browser's own controls.
  audio.addEventListener("play", () => {
    played = wanted = true;
    syncPlayState();
  });
  audio.addEventListener("pause", (e) => {
    // Chrome pauses what broke down. Nobody has asked for silence then, so it isn't over.
    if (cutShort(audio) || e.timeStamp - broke < 100) return syncPlayState();
    // Something else takes over. A phone that is told of a pause in between lets the app go.
    if (audio.ended && (choice || hasNext())) return syncPlayState();
    choice = null;
    halt();
  });
  // Auto-advance to the next díl; also mark the finished one done in the live DOM.
  audio.addEventListener("ended", () => {
    if (q && !cutShort(audio)) {
      const t = q.parts[q.index]!;
      document
        .querySelector(`.part--playable[data-slug="${CSS.escape(q.slug)}"][data-idx="${CSS.escape(String(t.idx))}"]`)
        ?.classList.add("part--played");
      if (q.index < q.parts.length - 1) {
        q.index++;
        load(true);
        ranOn = Date.now();
      } else if (!choice) {
        // last díl done → the next queued show, or stop: then there's nothing left to restore
        if (getQueue().length) void advanceQueue().then((plays) => plays && (ranOn = Date.now()));
        else forgetNow();
      }
    }
  });

  // The bar is part of the shell and always on screen. Start in the idle state,
  // then restore the last track (if any) over it.
  setIdle();
  void fewTries(restoreNowPlaying); // reopen the bar where we left off before a reload
  window.addEventListener("online", () => fewTries(restoreNowPlaying));
}
