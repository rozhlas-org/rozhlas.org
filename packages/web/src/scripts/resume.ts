// "Rozposlouchané" on the home page: recordings started and not finished, the latest first. The
// list follows the player while the page is open: the show that leaves the player comes in, the
// one that starts playing goes out. A row can be swiped away, or all of them cleared; the places in
// the recordings stay, and playing one again brings its row back.

import { api } from "./api.ts";
import { locked } from "./auth.ts";
import { successor } from "./focus.ts";
import { attr, countShows, formatLength, splitTitle, titleHtml } from "./format.ts";
import { getHistory, type HistoryEntry } from "./history.ts";
import { icon, tip } from "./icons.ts";
import { calm } from "./motion.ts";
import { confirmed, notice } from "./notice.ts";
import { local } from "./offline.ts";
import { currentSlug } from "./player.ts";
import { lastPlayed, putAway } from "./progress.ts";
import { factLine } from "./spoken.ts";

const SHOWN = 6;

/** One show to go on with, or "" when it was heard to the end or put away. */
function row(e: HistoryEntry): string {
  const last = lastPlayed(e.slug);
  if (!last || last.away) return "";
  // that díl is finished: go on with the one after it
  const next = last.done && String(e.idx) === last.idx ? e.next : undefined;
  if (last.done && next == null) return "";
  const t = splitTitle(e.title);
  const left = last.dur ? `zbývá ${formatLength(last.dur - last.t)}` : `poslechnuto ${formatLength(last.t)}`;
  const place = next != null ? `${next}. díl` : factLine([last.idx !== "single" && `${last.idx}. díl`, left]);
  return (
    `<li class="resume__item" data-slug="${attr(e.slug)}"><span class="resume__under" aria-hidden="true">${icon("close", "icon--s")}Odebrat</span>` +
    `<div class="resume__row"><span class="cover">${e.artworkUrl ? `<img src="${attr(local(e.artworkUrl))}" alt="" />` : ""}</span>` +
    `<div class="resume__text"><a href="/show/${encodeURIComponent(e.slug)}">${titleHtml(e.title)}</a><p>${place}</p></div>` +
    `<button class="icon-btn resume__remove" type="button" aria-label="${attr(`Odebrat z rozposlouchaných: ${t.name}`)}">${tip("Odebrat z rozposlouchaných", icon("close", "icon--s"))}</button>` +
    `<button class="icon-btn show-card__badge" type="button" data-slug="${attr(e.slug)}"${next != null ? ` data-idx="${attr(String(next))}"` : ""} aria-label="${attr(`Pokračovat: ${t.name}`)}">${icon("play")}</button></div></li>`
  );
}

/** What there is to go on with: the shows and their rows. The one in the player is left out, it's
 *  already at hand there. */
function started(most: number): Map<string, string> {
  const seen = new Set([currentSlug()]);
  const out = new Map<string, string>();
  for (const e of getHistory()) {
    if (out.size === most) break;
    if (e.type !== "listen" || seen.has(e.slug)) continue;
    seen.add(e.slug);
    const html = row(e);
    if (html) out.set(e.slug, html);
  }
  return out;
}

const rows = (): string[] => [...started(SHOWN).values()];

/** Always in the home page, hidden while empty, so that it can fill up later. */
export function resumeSection(): string {
  if (locked()) return "";
  const items = rows();
  return (
    `<section class="resume-section" aria-label="Rozposlouchané"${items.length ? "" : " hidden"}>` +
    `<div class="head"><h2>Rozposlouchané</h2>` +
    `<button class="btn btn--quiet resume__clear" type="button"${items.length > 1 ? "" : " hidden"}>Odebrat vše<span class="vh"> z rozposlouchaných</span></button></div>` +
    `<ul class="resume" role="list">${items.join("")}</ul></section>`
  );
}

/** After the page is drawn. */
export function mountResume(): void {
  loadCovers();
  // A quick swipe looks like a flick of the page to Chrome, though nothing scrolls, and the next
  // tap ("Vrátit", play) would only stop it. Taking the moves prevents that. It has to be on the
  // list: on the whole document it would hold up all scrolling.
  document.querySelector<HTMLElement>(".resume")?.addEventListener(
    "touchmove",
    (e) => {
      if (e.cancelable && (e.target as Element).closest(".is-swiped")) e.preventDefault();
    },
    { passive: false },
  );
}

/** History from before covers were stored has none; look those few up. */
function loadCovers(): void {
  document.querySelectorAll<HTMLElement>(".resume__item").forEach(async (item) => {
    const el = item.querySelector(".cover:empty");
    if (!el) return;
    const show = await api.show(item.dataset.slug!).catch(() => null);
    if (show?.artworkUrl) el.innerHTML = `<img src="${attr(show.artworkUrl)}" alt="" />`;
  });
}

/** Bring the list on the screen up to date. Rows that stay are left alone. */
export function refreshResume(): void {
  const section = document.querySelector<HTMLElement>(".resume-section");
  if (!section) return; // another page is open, the list is made when home is
  const list = section.querySelector<HTMLElement>(".resume")!;
  const old = [...list.children] as HTMLElement[];
  const draft = document.createElement("template");
  draft.innerHTML = rows().join("");
  const now = ([...draft.content.children] as HTMLElement[]).map((el) => old.find((o) => o.dataset.slug === el.dataset.slug) ?? el);
  if (now.length === old.length && now.every((el, i) => el === old[i])) return;
  glide(section, () => {
    for (const el of old) if (!now.includes(el)) el.remove();
    now.forEach((el, i) => {
      if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
    });
    section.hidden = !now.length;
    section.querySelector<HTMLElement>(".resume__clear")!.hidden = now.length < 2; // one has its own ✕
  });
  loadCovers();
}

/** Another show is in the player. */
export function followPlayer(): void {
  const from = document.activeElement as HTMLElement | null;
  if (!from?.closest(".resume-section")) return refreshResume();
  refreshResume();
  // its row went to the player, and the keyboard goes with it
  if (!from.offsetParent) document.getElementById("player-toggle")!.focus({ preventScroll: true });
}

/** Change the list and let what moved slide over from its old place. When the list is out of
 *  sight above the screen, what's on the screen stays still instead. */
function glide(section: HTMLElement, change: () => void): void {
  const moving = () => [...section.querySelectorAll<HTMLElement>(".resume__item"), ...document.querySelectorAll<HTMLElement>(".resume-section ~ section")];
  const below = section.nextElementSibling!;
  const was = new Map(moving().map((el) => [el as Element, el.getBoundingClientRect()]));
  const top = was.get(below)!.top;
  const root = document.documentElement;
  root.style.overflowAnchor = "none"; // or some browsers would make up for the same shift again
  change();
  if (top <= 0) scrollBy({ top: below.getBoundingClientRect().top - top, behavior: "instant" });
  requestAnimationFrame(() => root.style.removeProperty("overflow-anchor"));
  if (top <= 0 || calm.matches) return;
  for (const el of moving()) {
    const from = was.get(el);
    const to = el.getBoundingClientRect();
    if (!from) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
    else if (from.x !== to.x || from.y !== to.y) {
      el.animate([{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` }, { transform: "none" }], { duration: 250, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    }
  }
}

/** Take shows out of the list and offer to put them back. */
function takeOut(slugs: string[], said: string): void {
  const move = (away: boolean) => {
    putAway(slugs, away);
    refreshResume();
  };
  move(true);
  notice(said, {
    label: "Vrátit",
    run: () => {
      move(false);
      document.querySelector<HTMLElement>(`.resume__item[data-slug="${CSS.escape(slugs[0]!)}"] a`)?.focus({ preventScroll: true });
    },
  });
}

function remove(item: HTMLElement): void {
  const at = [...item.parentElement!.children].indexOf(item);
  const focused = item.contains(document.activeElement);
  takeOut([item.dataset.slug!], "Odebráno z rozposlouchaných");
  if (focused) (successor(".resume__remove", at) ?? undoButton())?.focus({ preventScroll: true });
}

/** All of them, with those that didn't fit in the list, or they would come up in it now. */
function removeAll(press: Event, btn: HTMLButtonElement): void {
  const slugs = [...started(Infinity).keys()];
  if (!confirmed(press, btn, `Odebrat ${countShows(slugs.length)}?`)) return;
  const focused = btn === document.activeElement;
  takeOut(slugs, "Vše odebráno. Pořady příště navážou tam, kde jste skončili.");
  if (focused) undoButton()?.focus({ preventScroll: true });
}

const undoButton = (): HTMLElement | null => document.querySelector("#player-notice button");

const SLOP = 10; // px a finger moves before it's a swipe and not a tap
const FAR = 0.35; // of the row's width
const FLICK = 0.4; // px per ms over the last RECENT_MS, a finger slows down before it lifts
const RECENT_MS = 100;

/** A finger moving sideways takes the row along. Let go far enough, or with a flick, and it's
 *  gone; otherwise it returns. Up and down still scrolls (touch-action in styles.css). */
function wireSwipe(): void {
  let item: HTMLElement | null = null;
  let [startX, startY, dx] = [0, 0, 0];
  let trail: { t: number; dx: number }[] = [];
  const recent = (now: number) => trail.filter((p) => now - p.t < RECENT_MS);
  const far = (el: HTMLElement) => Math.abs(dx) > el.offsetWidth * FAR;

  document.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) return;
    item = e.pointerType === "mouse" ? null : (e.target as Element).closest<HTMLElement>(".resume__item");
    [startX, startY, dx, trail] = [e.clientX, e.clientY, 0, []];
  });
  document.addEventListener("pointermove", (e) => {
    if (!item || !e.isPrimary) return;
    const x = e.clientX - startX;
    if (!item.classList.contains("is-swiped")) {
      if (Math.abs(x) < SLOP) return;
      if (Math.abs(x) < Math.abs(e.clientY - startY)) return void (item = null);
      item.classList.add("is-swiped");
      startX += Math.sign(x) * SLOP; // so that the row starts from its place
    }
    dx = e.clientX - startX;
    trail = [...recent(e.timeStamp), { t: e.timeStamp, dx }];
    item.querySelector<HTMLElement>(".resume__row")!.style.transform = `translateX(${dx}px)`;
    item.classList.toggle("is-right", dx > 0);
    item.classList.toggle("is-armed", far(item));
  });
  const end = (e: PointerEvent) => {
    const el = item;
    if (!el || !e.isPrimary) return;
    item = null;
    if (!el.classList.contains("is-swiped")) return;
    const from = recent(e.timeStamp)[0];
    const speed = from && e.timeStamp > from.t ? (dx - from.dx) / (e.timeStamp - from.t) : 0;
    // a flick decides by its direction, so a row can also be flicked back
    const gone = e.type === "pointerup" && (Math.abs(speed) > FLICK ? speed * dx > 0 : far(el));
    const moved = el.querySelector<HTMLElement>(".resume__row")!;
    const settle = () => {
      if (!el.isConnected) return; // meanwhile it started playing
      if (gone) return remove(el);
      moved.style.removeProperty("transform");
      el.classList.remove("is-swiped", "is-right", "is-armed");
    };
    if (calm.matches) return settle();
    const to = gone ? Math.sign(dx) * el.offsetWidth : 0;
    moved.animate([{ transform: `translateX(${dx}px)` }, { transform: `translateX(${to}px)` }], { duration: 180, easing: "ease-out", fill: "forwards" })
      .finished.then((a) => {
        settle();
        a.cancel();
      });
  };
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
}

/** Install the delegated handlers once at startup. */
export function wireResume(): void {
  wireSwipe();
  document.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>(".resume__remove, .resume__clear");
    if (btn?.matches(".resume__clear")) removeAll(e, btn);
    else if (btn) remove(btn.closest<HTMLElement>(".resume__item")!);
  });
}
