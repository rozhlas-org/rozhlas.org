// Live transcript in the player: the text of the díl that's playing, with the words being spoken
// marked and kept in view. Clicking the text, or a time in it, plays from there.
//
// Following stops once the reader goes elsewhere in the text, and starts again only when asked to:
// somebody who reads slowly, by keyboard or with a screen reader, mustn't be pulled back.
// The queue and the transcript are never open together (player.ts sees to that).

import type { ShowTranscriptPart } from "./api.ts";
import { icon, tip } from "./icons.ts";
import { calm } from "./motion.ts";
import { findTranscript } from "./offline.ts";
import { clickedSec, mark, piecesOf, transcriptHtml, type Piece } from "./paragraphs.ts";

interface Deps {
  audio: HTMLAudioElement;
  /** The currently-loaded track, or null when idle. */
  getCurrent: () => { slug: string; partIdx: string | number } | null;
  seekTo: (sec: number) => void;
  /** Close the queue panel and the phone's full screen. */
  onBeforeOpen: () => void;
  /** The panel was opened or closed. */
  onToggled: () => void;
}

let d: Deps;
let toggleBtn: HTMLButtonElement;
let panel: HTMLElement;
let body: HTMLElement;

const cache = new Map<string, ShowTranscriptPart[]>();
let pieces: Piece[] = [];
let active = -1;
let renderToken = 0;

export function initPlayerTranscript(deps: Deps): void {
  d = deps;
  toggleBtn = document.getElementById("player-transcript-toggle") as HTMLButtonElement;
  panel = document.getElementById("player-transcript")!;
  toggleBtn.addEventListener("click", () => {
    if (isTranscriptOpen()) closeTranscript(true);
    else openTranscript();
  });
  // On the document, or a screen reader would call the whole panel clickable.
  document.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (!panel.contains(t)) return;
    if (t.closest(".transcript__close")) return closeTranscript(true);
    if (t.closest(".follow")) {
      pieces[active]?.p.querySelector("button")!.focus({ preventScroll: true });
      return follow();
    }
    const sec = clickedSec(e);
    if (sec == null) return;
    d.seekTo(sec);
    follow();
  });
}

export function isTranscriptOpen(): boolean {
  return !panel.hidden;
}

/** Enable/disable the toggle (a track is/ isn't loaded); disabling also closes it. */
export function setTranscriptEnabled(on: boolean): void {
  toggleBtn.disabled = !on;
  if (!on) closeTranscript(false);
}

export function closeTranscript(returnFocus = false): void {
  if (panel.hidden) return;
  panel.hidden = true;
  toggleBtn.setAttribute("aria-expanded", "false");
  mark("tx-now");
  d.onToggled();
  // On a phone the toggle is inside the (now closed) full screen; its compact row opens it.
  if (returnFocus) (toggleBtn.offsetParent ? toggleBtn : document.getElementById("player-open"))?.focus();
}

function openTranscript(): void {
  d.onBeforeOpen();
  panel.innerHTML =
    `<div class="panel__head"><h3>Přepis</h3>` +
    `<button class="icon-btn transcript__close" type="button" aria-label="Zavřít přepis">${tip("Zavřít přepis", icon("close"))}</button></div>` +
    `<button class="btn follow" type="button">${icon("arrow-down", "icon--s")}Na aktuální místo</button><div class="panel__body"></div>`;
  body = panel.querySelector(".panel__body")!;
  for (const type of ["wheel", "touchmove", "focusin"]) body.addEventListener(type, stray, { passive: true });
  body.addEventListener("scroll", () => performance.now() > ownScrollUntil && stray(), { passive: true });
  panel.hidden = false;
  toggleBtn.setAttribute("aria-expanded", "true");
  d.onToggled();
  panel.querySelector<HTMLElement>(".transcript__close")!.focus({ preventScroll: true });
  void renderCurrent();
}

/** Re-render for the now-current part if open (called from player load()). */
export function transcriptOnTrackChange(): void {
  if (isTranscriptOpen()) void renderCurrent();
}

// ---- following the voice ----

let following = true;
let ownScrollUntil = 0; // a scroll before this moment is our own, not the reader's

/** Mark the words being spoken (called from timeupdate). */
export function transcriptOnTime(t: number): void {
  if (!isTranscriptOpen() || !pieces.length) return;
  let i = Math.max(active, 0);
  while (i + 1 < pieces.length && pieces[i + 1]!.sec <= t) i++;
  while (i > 0 && pieces[i]!.sec > t) i--;
  if (i === active) return;
  const [was, now] = [pieces[active]?.p, pieces[i]!.p];
  active = i;
  mark("tx-now", pieces[i]!.range);
  if (was !== now) {
    was?.querySelector("button")!.removeAttribute("aria-current");
    now.querySelector("button")!.setAttribute("aria-current", "true");
  }
  if (following) toActive();
}

function toActive(): void {
  const piece = pieces[active];
  if (!piece) return;
  const [at, view] = [piece.range.getBoundingClientRect(), body.getBoundingClientRect()];
  const by = at.top - view.top - (view.height - at.height) / 2;
  const far = Math.abs(by) > view.height; // gliding over pages of text takes long and says nothing
  ownScrollUntil = performance.now() + 1000;
  body.scrollBy({ top: by, behavior: far || calm.matches ? "instant" : "smooth" });
}

function follow(): void {
  following = true;
  panel.classList.add("is-following"); // hides the button that starts it, until a keyboard gets to it
  toActive();
}

function stray(): void {
  following = false;
  panel.classList.remove("is-following");
}

// ---- the text ----

function pickPart(parts: ShowTranscriptPart[], partIdx: string | number): ShowTranscriptPart | undefined {
  if (String(partIdx) === "single") return parts.find((p) => p.partIdx == null) ?? parts[0];
  return parts.find((p) => String(p.partIdx) === String(partIdx));
}

async function renderCurrent(): Promise<void> {
  const mine = ++renderToken;
  const cur = d.getCurrent();
  const fill = (html: string) => {
    ownScrollUntil = performance.now() + 1000;
    // a keyboard in the old text goes back to the top of the panel
    if (body.contains(document.activeElement)) panel.querySelector<HTMLElement>(".transcript__close")!.focus();
    body.innerHTML = html;
  };
  const say = (text: string) => fill(`<p class="panel__empty">${text}</p>`);
  pieces = [];
  active = -1;
  mark("tx-now");
  if (!cur) return say("Nic nehraje.");
  panel.querySelector("h3")!.textContent = String(cur.partIdx) === "single" ? "Přepis" : `Přepis, ${cur.partIdx}. díl`;
  say("Načítám…");
  try {
    let parts = cache.get(cur.slug);
    if (!parts) {
      parts = await findTranscript(cur.slug);
      cache.set(cur.slug, parts);
    }
    if (mine !== renderToken) return; // a track change superseded this render
    const part = pickPart(parts, cur.partIdx);
    if (!part || !(part.segments.length || part.text.trim())) return say("Tahle nahrávka zatím přepis nemá.");
    fill(transcriptHtml(part));
    pieces = [...body.querySelectorAll<HTMLElement>(".tx")].flatMap(piecesOf);
    following = true;
    panel.classList.add("is-following");
    transcriptOnTime(d.audio.currentTime); // from where the playback is now
  } catch {
    if (mine === renderToken) say("Přepis se nepodařilo načíst. Zavřete ho a otevřete znovu.");
  }
}
