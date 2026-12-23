// What the listener sees of downloads: the control on a show's page, the Stažené page, and what
// comes up instead of a page that can't be loaded. It's always drawn from what is on the device
// (offline.ts) and what is on its way (downloads.ts), so it's right wherever the listener has been
// in the meantime.

import type { ShowDetail } from "./api.ts";
import { locked } from "./auth.ts";
import { cancelDownload, completeDownloads, cutDownloads, download, downloadOf, initDownloads, removeShow, type Download, type Step } from "./downloads.ts";
import { online, within } from "./connection.ts";
import { refill } from "./focus.ts";
import { attr, countParts, countShows, splitTitle } from "./format.ts";
import { icon, tip } from "./icons.ts";
import { announce, notice } from "./notice.ts";
import { findLocal, findShow, fmtBytes, missingParts, playableShows, savedDetail, savedShow, savedShows, showParts, type SavedShow } from "./offline.ts";
import { factLine } from "./spoken.ts";
import { cover, emptyState, librarySwitch, playPill, showLink, TO_SHOWS, type ViewResult } from "./views.ts";

const nameOf = (s: { title: string }): string => splitTitle(s.title).name;
const partsOf = (here: number, all: number): string => `${here}\u00a0z\u00a0${all}\u00a0dílů`;

// ---- progress ----

function state(job: Download): { percent: number; text: string } {
  const percent = job.total ? Math.min(99, Math.floor((job.bytes / job.total) * 100)) : 0;
  return { percent, text: job.waiting ? `Čekám na připojení, staženo ${percent}\u00a0%` : `Stahuji ${percent}\u00a0%` };
}

function progressBar(show: { slug: string; title: string }, job: Download): string {
  const { percent, text } = state(job);
  return (
    `<div class="offline-progress" role="progressbar" aria-label="${attr(`Stahování: ${nameOf(show)}`)}" aria-valuenow="${percent}" aria-valuetext="${attr(text)}" data-progress="${attr(show.slug)}">` +
    `<span>${text}</span><div class="offline-progress__track"><div class="offline-progress__bar" style="width:${percent}%"></div></div></div>`
  );
}

function fill(bar: HTMLElement, job: Download): void {
  const { percent, text } = state(job);
  if (bar.getAttribute("aria-valuetext") === text) return;
  bar.setAttribute("aria-valuenow", String(percent));
  bar.setAttribute("aria-valuetext", text);
  bar.querySelector("span")!.textContent = text;
  bar.querySelector<HTMLElement>(".offline-progress__bar")!.style.width = `${percent}%`;
}

// ---- the show's page ----

let page: ShowDetail | undefined; // the show whose page is open

function control(show: ShowDetail, saved?: SavedShow): string {
  const job = downloadOf(show.slug);
  if (job) {
    return `<div class="offline-state">${progressBar(show, job)}<div class="offline-state__acts"><button class="btn offline-toggle" type="button" data-act="cancel">Zrušit<span class="vh"> stahování</span></button></div></div>`;
  }
  const missing = missingParts(show, saved);
  if (!saved?.parts.length) {
    if (!missing.length) return "";
    const size = fmtBytes(missing.reduce((sum, p) => sum + p.size, 0));
    const hint = `Stáhnout pro poslech offline${size && ` (${size})`}`;
    return `<button class="action offline-toggle" type="button" data-act="save" aria-label="${attr(hint)}">${tip(hint, `${icon("download")}<span>Stáhnout</span>`)}</button>`;
  }
  const what = missing.length ? `Staženo ${partsOf(saved.parts.length, saved.parts.length + missing.length)}` : "Staženo v tomto zařízení";
  return (
    `<div class="offline-state">${icon(missing.length ? "download" : "check", "icon--s")}<span>${what}, ${fmtBytes(saved.totalBytes)}</span><div class="offline-state__acts">` +
    (missing.length ? `<button class="btn offline-toggle" type="button" data-act="save">Stáhnout zbytek</button>` : "") +
    `<button class="btn offline-toggle" type="button" data-act="remove">Odebrat<span class="vh"> ze stažených</span></button></div></div>`
  );
}

async function drawControl(): Promise<void> {
  const show = page;
  if (!show || locked()) return;
  const saved = await savedShow(show.slug);
  const el = document.querySelector<HTMLElement>(`.offline[data-slug="${CSS.escape(show.slug)}"]`);
  if (el && show === page) refill(el, control(show, saved));
}

/** After a show's page is drawn. */
export function mountOffline(show?: ShowDetail): void {
  page = show;
  void drawControl();
}

// ---- Stažené ----

/** One downloaded show. `manage`: with the buttons to complete and to remove it. */
function savedCard(s: SavedShow, manage: boolean): string {
  const name = nameOf(s);
  const job = downloadOf(s.slug);
  const show = savedDetail(s);
  const here = s.parts.length;
  const left = missingParts(show, s).length;
  const button = (act: string, hint: string, ico: string) =>
    `<button class="icon-btn offline-toggle" type="button" data-act="${act}" data-slug="${attr(s.slug)}" aria-label="${attr(`${hint}: ${name}`)}">${tip(hint, ico)}</button>`;
  const tools = job
    ? button("cancel", "Zrušit stahování", icon("close"))
    : (left ? button("save", "Stáhnout zbytek", icon("download")) : "") + button("remove", "Odebrat ze stažených", icon("close"));
  const facts = [
    splitTitle(s.title).by,
    s.showName,
    !here ? !job && "Zatím nestaženo" : left ? partsOf(here, here + left) : here > 1 && countParts(here),
    fmtBytes(s.totalBytes),
  ];
  const now = online() ? showParts(show) : s.parts; // what the button can play
  const length = now.reduce((sum, p) => sum + (p.durationSec ?? 0), 0) || s.durationSec;
  const play = playPill({ ...s, durationSec: length }, now.length, now.map((p) => String(p.partIdx)));
  return (
    `<li class="show-card">${cover(s.artworkUrl, "show-card__art")}` +
    `<div class="show-card__text"><h2 class="show-card__title">${showLink(s)}</h2><p class="show-card__meta">${factLine(facts)}</p>` +
    `${job ? progressBar(s, job) : ""}</div>` +
    `<div class="show-card__tools">${play || `<span class="show-card__len"></span>`}${manage ? tools : ""}</div></li>`
  );
}

const savedList = (shows: SavedShow[], manage: boolean): string =>
  `<ul class="show-grid saved-list" role="list">${shows.map((s) => savedCard(s, manage)).join("")}</ul>`;

// In a browser on an iPhone or iPad (it's defined only there) downloads don't last, and the app on
// the home screen has a storage of its own.
const IOS_BROWSER = (navigator as { standalone?: boolean }).standalone === false;
const IOS_HINT =
  `<p class="muted">Než začnete stahovat, přidejte si rozhlas.org na plochu: Sdílet, Přidat na plochu. ` +
  `Co stáhnete v prohlížeči, zmizí, když ho týden neotevřete, a aplikace na ploše to nevidí.</p>`;

/** "Stažené": what is on this device and plays without a connection. */
export async function savedShowsView(): Promise<ViewResult> {
  const shows = await within(5000, savedShows());
  await findLocal(shows.map((s) => s.artworkUrl));
  const total = shows.reduce((sum, s) => sum + s.totalBytes, 0);
  return {
    title: "Stažené",
    html:
      `<section>${librarySwitch("/stazene")}<div class="head head--library"><h1>Stažené</h1>${shows.length ? `<span class="muted">${factLine([countShows(shows.length), fmtBytes(total)])}</span>` : ""}</div>` +
      (IOS_BROWSER ? IOS_HINT : "") +
      (shows.length
        ? savedList(shows, true)
        : emptyState("Zatím nic staženého", "Na stránce pořadu zvolte Stáhnout a přehrajete si ho i bez připojení.", TO_SHOWS)) +
      `</section>`,
  };
}

/** Instead of a page that couldn't be loaded: what still plays. `data-stale`: it's drawn again when
 *  the connection is back (app.ts). */
export async function failureView(): Promise<ViewResult> {
  const shows = locked() ? [] : await playableShows();
  await findLocal(shows.map((s) => s.artworkUrl));
  const [title, text] = online()
    ? ["Nepodařilo se načíst data", "Zkontrolujte připojení a zkuste to znovu."]
    : ["Jste bez připojení", "Stránka se načte sama, jakmile se připojíte."];
  return {
    title,
    html:
      `<section data-stale>${emptyState(title, text, { href: location.pathname + location.search, label: "Zkusit znovu" }, "h1")}</section>` +
      (shows.length ? `<section><div class="head"><h2>Hraje i bez připojení</h2></div>${savedList(shows, false)}</section>` : ""),
  };
}

// ---- what happens ----

let refresh = (): void => {};
let removed = (_btn: HTMLElement): void => {};
const onSavedPage = (): boolean => location.pathname.startsWith("/stazene");

const FAILED: Partial<Record<Step, string>> = {
  space: "V zařízení není dost místa",
  failed: "Stažení se nepovedlo, zkuste to později",
};

function onStep(show: ShowDetail, step: Step): void {
  const job = downloadOf(show.slug);
  if (step === "progress") {
    if (job) document.querySelectorAll<HTMLElement>(`[data-progress="${CSS.escape(show.slug)}"]`).forEach((bar) => fill(bar, job));
    return;
  }
  void drawControl();
  if (onSavedPage()) refresh();
  if (step === "done") announce(`Staženo: ${nameOf(show)}`);
  else if (step === "cancelled") announce("Stahování zrušeno");
  else if (FAILED[step]) notice(FAILED[step]);
}

async function act(btn: HTMLElement): Promise<void> {
  const slug = btn.closest<HTMLElement>("[data-slug]")!.dataset.slug!;
  if (btn.dataset.act === "cancel") return cancelDownload(slug);
  if (btn.dataset.act === "save") {
    const show = page?.slug === slug ? page : await findShow(slug).catch(() => null);
    return void (show && showParts(show).length ? download(show) : notice("Stáhnout to teď nejde. Zkontrolujte připojení."));
  }
  const takeBack = await removeShow(slug).catch(() => null);
  if (!takeBack) return notice("Odebrat se to nepovedlo, zkuste to později");
  const redraw = () => {
    void drawControl();
    if (onSavedPage()) refresh();
  };
  if (onSavedPage()) removed(btn);
  else redraw();
  notice("Odebráno ze stažených", { label: "Vrátit", run: () => void takeBack().then(redraw, () => notice("Vrátit se to nepovedlo")) });
}

/** Once at the start. `onRefresh` draws the page again in its place, `onRemoved` does so after `btn`
 *  took its card out of the list. */
export function initOffline(onRefresh: () => void, onRemoved: (btn: HTMLElement) => void): void {
  refresh = onRefresh;
  removed = onRemoved;
  initDownloads(onStep);
  document.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>(".offline-toggle");
    if (btn) void act(btn);
  });
  if (!locked()) setTimeout(() => void tidy().catch(() => {}), 2000); // the page goes first
}

async function tidy(): Promise<void> {
  const cut = await cutDownloads();
  if (!online()) await new Promise((back) => window.addEventListener("online", back, { once: true }));
  if (cut.length) {
    notice(`Stahování se přerušilo${cut.length > 1 ? ` (${countShows(cut.length)})` : ""}`, {
      label: "Pokračovat",
      run: () => cut.forEach((s) => void download(savedDetail(s))),
    });
  }
  await completeDownloads();
}
