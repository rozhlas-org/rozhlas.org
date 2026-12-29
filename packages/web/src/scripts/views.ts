// View renderers. Each exported view is async: it fetches from the API and returns an HTML
// string (plus the document <title>). The router in app.ts swaps the result into #app.

import { api, orNull, type CategoryGroup, type Credits, type ListedPerson, type ListResult, type Period, type Person, type RecommendationItem, type Related, type Role, type Selection, type ShowDetail, type ShowListItem, type SortKey, type TranscriptHit } from "./api.ts";
import {
  attr, countOf, countParts, countShows, esc, excerpt, formatCount, formatDate, formatDay, formatDuration,
  formatLength, formatTime, ownPartTitle, plural, splitTitle, stripHtml, titleHtml,
} from "./format.ts";
import { icon, tip } from "./icons.ts";
import { getProgress, lastPlayed, resumeStartIndex, showHasProgress } from "./progress.ts";
import { getHistory, logView, type HistoryEntry } from "./history.ts";
import { getFavourites, isFavourite, refreshFavourite, type FavItem } from "./favourites.ts";
import { canPlay, findShow, local, showParts } from "./offline.ts";
import { resumeSection } from "./resume.ts";
import { rememberSearch, searchedBefore } from "./searches.ts";
import { shareRow } from "./transcript.ts";
import { announce } from "./notice.ts";
import { aloud, factLine, sayTimeFrom, spoken } from "./spoken.ts";
import { tint } from "./tint.ts";
import { locked, isAuthed, clearAuthed } from "./auth.ts";

export interface ViewResult {
  title: string;
  /** After a search the focus goes to the heading in the part marked `data-focus`. */
  html: string;
  /** What sorting or a filter led to, said while the focus stays on the control. */
  say?: string;
  /** The show whose page it is. */
  show?: ShowDetail;
}

const DAY = 86_400_000;

// ---- small shared pieces ----

/** When to load a cover: before anything else, with the page, or when it comes near the screen. */
type Load = "first" | "now" | "lazy";

/** Square cover. An empty one draws its own placeholder in CSS. */
export function cover(url: string | null | undefined, cls = "", load: Load = "lazy"): string {
  const how = { first: ` fetchpriority="high"`, now: "", lazy: ` loading="lazy"` }[load];
  const img = url ? `<img src="${attr(local(url))}" alt="" width="400" height="400" decoding="async"${how} />` : "";
  return `<span class="cover${cls ? ` ${cls}` : ""}">${img}</span>`;
}

/** The tuning scale with the needle between stations: nothing on air here. */
const EMPTY_ART =
  `<svg class="empty__art" viewBox="0 0 160 64" fill="none" stroke-linecap="round" aria-hidden="true">` +
  `<path stroke="var(--faint)" stroke-width="2" d="${Array.from({ length: 20 }, (_, i) => `M${4 + i * 8} ${i % 5 ? 26 : 18}v${i % 5 ? 12 : 28}`).join("")}"/>` +
  `<path stroke="var(--action)" stroke-width="3" d="M96 6v52"/></svg>`;

/** Empty, missing or failed: what happened and the one thing to do about it. */
export function emptyState(title: string, text: string, action?: { href: string; label: string }, level: "h1" | "h2" = "h2"): string {
  return (
    `<div class="empty">${EMPTY_ART}<${level}>${esc(title)}</${level}><p>${text}</p>` +
    (action ? `<a class="btn" href="${attr(action.href)}">${esc(action.label)}</a>` : "") +
    `</div>`
  );
}

export const TO_SHOWS = { href: "/", label: "Procházet pořady" };

function notFound(title: string, action = TO_SHOWS): ViewResult {
  return { title: "Nenalezeno", html: `<section>${emptyState(title, "Odkaz je možná starý nebo neúplný.", action, "h1")}</section>` };
}

/** Links that switch between a few views of one page. With `stay` they only change what's below
 *  them, and the router keeps the page in place. `name` says what they switch. */
function segments(name: string, items: { label: string; href: string; active: boolean }[], opts: { cls?: string; stay?: boolean } = {}): string {
  const { cls, stay } = opts;
  const links = items
    .map((i) => `<a href="${attr(i.href)}"${stay ? " data-stay" : ""}${i.active ? ` class="is-active" aria-current="true"` : ""}>${esc(i.label)}</a>`)
    .join("");
  return `<div class="seg${cls ? ` ${cls}` : ""}" role="group" aria-label="${attr(name)}">${links}</div>`;
}

/**
 * Add-to-queue button. player.ts reads the data attributes:
 *   - no `data-idx`  → "add all": fetch the show and queue every streamable díl.
 *   - with `data-idx`→ add just that one díl (`data-parttitle` is its row label).
 * `data-title`/`data-showname` carry the show meta for the queue entry, `data-artwork` its
 * thumbnail. The tick replaces the plus for a moment after adding (.is-added).
 */
function queueAddBtn(
  s: { slug: string; title: string; showName: string | null; artworkUrl: string | null },
  opts: { hint: string; cls?: string; label?: string; idx?: string | number; partTitle?: string },
): string {
  const idxAttr = opts.idx != null ? ` data-idx="${attr(String(opts.idx))}"` : "";
  const ptAttr = opts.partTitle != null ? ` data-parttitle="${attr(opts.partTitle)}"` : "";
  const artAttr = s.artworkUrl ? ` data-artwork="${attr(s.artworkUrl)}"` : "";
  return (
    `<button class="queue-add ${opts.cls ?? "icon-btn"}" type="button" data-slug="${attr(s.slug)}"` +
    ` data-title="${attr(s.title)}" data-showname="${attr(s.showName ?? "")}"${idxAttr}${ptAttr}${artAttr}` +
    ` aria-label="${attr(opts.hint)}">` +
    tip(opts.hint, icon("plus") + (opts.label ? `<span class="queue-add__label">${esc(opts.label)}</span>` : "")) +
    `</button>`
  );
}

/** Adding a show queues all its díly, so a multi-part one says how many. In a list of shows it also
 *  says which one, as every button there does: out of the card "Přidat do fronty" means nothing. */
const queueHint = (n: number, name?: string): string => `Přidat do fronty${name ? `: ${name}` : ""}${n > 1 ? ` (${countParts(n)})` : ""}`;

/** Fields a favourite toggle needs to render a card later — a subset of ShowListItem. */
type FavCardData = Omit<FavItem, "addedAt">;

/** What pressing the star will do, for a mouse. */
export const favHint = (saved: boolean): string => (saved ? "Odebrat z oblíbených" : "Přidat do oblíbených");

/**
 * "Oblíbené" save toggle. Carries every card field on `data-*` so favourites.ts can store the
 * show without refetching. Its name stays the same and `aria-pressed` tells the state; app.ts
 * flips it in place.
 */
function favBtn(f: FavCardData, opts: { cls: string; label?: string; name?: string }): string {
  const saved = isFavourite(f.slug);
  const star = icon(saved ? "star-on" : "star");
  return (
    `<button class="fav-toggle ${opts.cls}" type="button" aria-pressed="${saved}"` +
    ` data-slug="${attr(f.slug)}" data-title="${attr(f.title)}" data-showname="${attr(f.showName ?? "")}"` +
    ` data-source="${attr(f.source)}" data-artwork="${attr(f.artworkUrl ?? "")}"` +
    ` data-durationsec="${attr(f.durationSec == null ? "" : String(f.durationSec))}" data-publishedat="${attr(f.publishedAt ?? "")}"` +
    ` data-plays="${attr(String(f.plays))}" data-displays="${attr(String(f.displays))}"` +
    ` data-streamable="${f.streamable ? "1" : "0"}" data-streamableparts="${attr(String(f.streamablePartCount))}"` +
    (opts.label ? `>${star}<span>${esc(opts.label)}</span>` : ` aria-label="${attr(`Oblíbené: ${opts.name}`)}">${tip(favHint(saved), star)}`) +
    `</button>`
  );
}

/** The link that covers a whole card. */
export function showLink(s: { slug: string; title: string }): string {
  return `<a class="show-card__link" href="/show/${encodeURIComponent(s.slug)}">${titleHtml(s.title)}</a>`;
}

/** A place in the recording where the searched words are spoken. The button lies over the whole of
 *  it and player.ts plays from there; the words are ordinary text, so that they can be read. */
function txHit(s: { slug: string; title: string }, h: { startSec: number; partIdx: number | null }, snippet: string): string {
  const at = formatDuration(h.startSec) || "0:00";
  const dil = h.partIdx == null ? "" : `${h.partIdx}. díl`;
  const what = `Přehrát od ${at}: ${splitTitle(s.title).name}${dil && `, ${dil}`}`;
  return (
    `<button type="button" data-slug="${attr(s.slug)}" data-part="${h.partIdx ?? "single"}" data-seek="${h.startSec}" aria-label="${attr(what)}">${icon("play", "icon--s")}${at}</button>` +
    `<p class="tx-hit__text">${dil && `<span class="tx-hit__dil">${dil} </span>`}${excerpt(snippet)}</p>`
  );
}

/** The button that plays a show from a list, or "" when it can't be played. It says what it will
 *  really play: the whole thing, the díl you're on, the one after it, or the rest of a started
 *  recording, with the part already heard filled in. `n`: how many recordings there are to play;
 *  `among`: which ones, when it needn't be all of them. */
export function playPill(s: Pick<ShowListItem, "slug" | "title" | "durationSec" | "partIdx">, n: number, among?: string[]): string {
  if (!n || locked()) return "";
  const isPart = s.partIdx != null;
  const played = isPart ? undefined : lastPlayed(s.slug);
  const last = played && among && !among.includes(played.idx) ? undefined : played;
  const unfinished = last && !last.done && last.t > 1;
  const started = unfinished || (last && last.finished < n);
  const left = unfinished && n === 1 && s.durationSec ? s.durationSec - last.t : 0;
  const label =
    started && n > 1
      ? unfinished ? `${last!.idx}. díl` : "Další díl"
      : formatLength(left > 60 ? left : s.durationSec) || "Přehrát";
  const heard = left > 60 ? ` style="--heard:${Math.round((last!.t / s.durationSec!) * 100)}%"` : "";
  // the name says it all and contains what is written on the button
  const what = [
    `${started ? "Pokračovat" : "Přehrát"}: ${splitTitle(s.title).name}`,
    isPart && `${s.partIdx}. díl`,
    heard ? `zbývá ${label}` : label !== "Přehrát" && label.toLowerCase(),
  ].filter(Boolean).join(", ");
  return (
    `<button class="pill show-card__badge" type="button" data-slug="${attr(s.slug)}"${isPart ? ` data-idx="${attr(String(s.partIdx))}"` : ""}${heard}` +
    ` aria-label="${attr(what)}">${icon("play")}<span>${esc(label)}</span></button>`
  );
}

interface CardOpts {
  /** Say how often it was played, in the period if it was; the list is sorted by it. */
  plays?: boolean;
  /** The editor's reason to listen. */
  note?: string | null;
  load?: Load;
  /** One level below the heading over the list. */
  heading?: "h2" | "h3";
}

/** One show in a list: cover, what it is, and a row to play it, queue it or save it. */
function showCard(s: ShowListItem, opts: CardOpts = {}): string {
  // Multi-part shows keep audio on their parts, so show-level `streamable` is false for them;
  // count streamable parts to decide whether it can be played.
  const n = (s.streamablePartCount ?? 0) || (s.streamable ? 1 : 0);
  const gated = locked();
  const t = splitTitle(s.title);
  // Selection items can pin a specific díl: play and queue act on that díl, and there is no
  // star (favourites are per whole show).
  const isPart = s.partIdx != null;
  const programme = s.showName && !s.title.startsWith(s.showName) ? s.showName : "";
  const plays = opts.plays ? s.periodPlays || s.plays : 0;
  const meta = factLine([
    isPart && `${s.partIdx}. díl`,
    t.by,
    programme,
    formatDay(s.publishedAt),
    !isPart && n > 1 && countParts(n),
    plays > 0 && `${formatCount(plays)}\u00a0přehrání`,
  ]);

  const length = formatLength(s.durationSec);
  const play = playPill(s, n) || (length ? `<span class="show-card__len">${spoken(length)}</span>` : "");
  const queue =
    n > 0 && !gated
      ? queueAddBtn(s, isPart ? { hint: `Přidat do fronty: ${t.name}, ${s.partIdx}. díl`, idx: s.partIdx!, partTitle: s.partTitle ?? `${s.partIdx}. díl` } : { hint: queueHint(n, t.name) })
      : "";
  // Transcripts are licence-gated: a locked visitor doesn't get the spoken words.
  const hit = s.transcriptHit
    ? gated ? "" : `<div class="tx-hit">${txHit(s, s.transcriptHit, s.transcriptHit.snippet)}</div>`
    : s.snippet ? `<p class="show-card__snippet">${excerpt(s.snippet)}</p>` : "";
  const h = opts.heading ?? "h3";
  return (
    `<li class="show-card">` +
    cover(s.artworkUrl, "show-card__art", opts.load) +
    `<div class="show-card__text"><${h} class="show-card__title">${showLink(s)}</${h}>` +
    `<p class="show-card__meta">${meta}</p>` +
    (opts.note ? `<p class="show-card__note">${esc(opts.note)}</p>` : "") +
    `</div>${hit}` +
    `<div class="show-card__tools">${play || `<span class="show-card__len"></span>`}${queue}${isPart ? "" : favBtn(s, { cls: "icon-btn show-card__fav", name: t.name })}</div>` +
    `</li>`
  );
}

function showGrid(items: ShowListItem[], opts: CardOpts = {}, cls = "show-grid"): string {
  if (!items.length) return emptyState("Tady zatím nic není", "Zkuste jiný výběr nebo hledání.", { href: "/omnisearch", label: "Hledat pořad" });
  return `<ul class="${cls}" role="list">${items.map((s, i) => showCard(s, { load: i < 6 ? "now" : "lazy", ...opts })).join("")}</ul>`;
}

/** Pages of one list differ in the browser's history and among its tabs. */
const paged = (title: string, page: number): string => (page > 1 ? `${title}, strana ${page}` : title);

/** `base` ends with "&" or "?" — e.g. "/?q=foo&" or "/kategorie/pohadky?". */
function pagination(page: number, pageSize: number, total: number, base: string): string {
  const pages = Math.ceil(total / pageSize);
  if (pages <= 1) return "";
  const link = (to: number, rel: "prev" | "next", inner: string) =>
    to >= 1 && to <= pages
      ? `<a class="btn" href="${attr(`${base}page=${to}`)}" rel="${rel}">${inner}</a>`
      : `<span class="btn" aria-disabled="true">${inner}</span>`;
  return (
    `<nav class="pagination" aria-label="Stránkování">` +
    link(page - 1, "prev", `${icon("left", "icon--s")}<span>Předchozí<span class="vh"> strana</span></span>`) +
    `<span class="pagination__status">${spoken(`${formatCount(page)} z ${formatCount(pages)}`, `Strana ${page} z ${pages}`)}</span>` +
    link(page + 1, "next", `<span>Další<span class="vh"> strana</span></span>${icon("right", "icon--s")}`) +
    `</nav>`
  );
}

/** `say` when the title alone wouldn't tell a screen reader which page it is. */
function pageHead(title: string, opts: { say?: string; lead?: string; back?: { href: string; label: string }; picture?: string | null; extra?: string } = {}): string {
  const text = `<h1>${opts.say ? spoken(title, opts.say) : esc(title)}</h1>${opts.lead ? `<p class="lead">${esc(opts.lead)}</p>` : ""}${opts.extra ?? ""}`;
  return (
    `<header class="page-head">` +
    (opts.back ? `<a class="back" href="${attr(opts.back.href)}">${icon("left", "icon--s")}${esc(opts.back.label)}</a>` : "") +
    (opts.picture ? `<div class="page-head__pictured">${cover(opts.picture, "", "first")}<div>${text}</div></div>` : text) +
    `</header>`
  );
}

/** `name` tells the page's search areas apart. */
function searchField(q: string, opts: { action: string; name: string; label: string; button?: boolean }): string {
  return (
    `<form action="${opts.action}" method="get" role="search" aria-label="${attr(opts.name)}"><div class="field"><label>${icon("search")}` +
    `<input type="search" name="q" value="${attr(q)}" placeholder="${attr(opts.label)}" aria-label="${attr(opts.label)}" enterkeyhint="search" autocomplete="off" /></label>` +
    (opts.button ? `<button class="btn btn--strong" type="submit">Hledat</button>` : "") +
    `</div></form>`
  );
}

// ---- Pořady (home and the plain list) ----

/** What the most played are counted from: the first is what you get, the others can be picked. */
const PERIODS: [Period, string, string][] = [
  ["24h", "24 hodin", "za 24 hodin"],
  ["7d", "7 dní", "za 7 dní"],
  ["30d", "Měsíc", "za měsíc"],
  ["all", "Celkem", "celkem"],
];

/** The list's address with some params changed, from its first page. */
function listHref(params: URLSearchParams, change: Record<string, string | null>): string {
  const p = new URLSearchParams(params);
  for (const [key, val] of Object.entries({ ...change, page: null })) val === null ? p.delete(key) : p.set(key, val);
  const qs = p.toString();
  return `/${qs ? `?${qs}` : ""}`;
}

function sortControl(current: SortKey, params: URLSearchParams): string {
  return segments(
    "Řazení",
    [
      { label: "Nejnovější", href: listHref(params, { sort: null, period: null }), active: current === "added" },
      { label: "Nejposlouchanější", href: listHref(params, { sort: "plays" }), active: current === "plays" },
    ],
    { stay: true },
  );
}

function periodControl(current: Period, params: URLSearchParams): string {
  const chips = PERIODS.map(([key, label], i) => {
    const on = key === current;
    return `<a class="chip${on ? " is-active" : ""}" data-stay href="${attr(listHref(params, { period: i ? key : null }))}"${on ? ` aria-current="true"` : ""}>${label}</a>`;
  });
  return `<div class="chips" role="group" aria-label="Období">${chips.join("")}</div>`;
}

export async function browseView(params: URLSearchParams): Promise<ViewResult> {
  const q = params.get("q") ?? undefined;
  const programme = params.get("programme") ?? undefined;
  const source = params.get("source") ?? undefined;
  const byPlays = params.get("sort") === "plays";
  const [period, , when] = PERIODS.find(([key]) => key === params.get("period")) ?? PERIODS[0]!;
  const page = params.get("page") ? Number(params.get("page")) : 1;
  // What to listen to next belongs on the bare main page only (no filter/search/paging).
  const isHome = !q && !programme && !source && page === 1;
  const [data, sels, recs] = await Promise.all([
    api.shows({ q, programme, source, sort: byPlays ? "plays" : "added", period: byPlays ? period : undefined, page }),
    isHome ? api.selections().catch(() => []) : Promise.resolve([]),
    isHome ? api.recommendations({ limit: 5 }).catch(() => null) : Promise.resolve(null),
  ]);

  const qs = new URLSearchParams();
  if (q) qs.set("q", q);
  if (programme) qs.set("programme", programme);
  if (source) qs.set("source", source);
  const sorting: [string, string][] = byPlays ? [["sort", "plays"]] : [];
  if (byPlays && period !== "24h") sorting.push(["period", period]);
  for (const [key, val] of sorting) qs.set(key, val);
  const base = `/?${qs.toString()}${qs.toString() ? "&" : ""}`;

  const level = isHome ? "h2" : "h1";
  const sorted = byPlays ? `Nejposlouchanější ${when}` : "Nejnovější pořady";
  const heading = programme ?? (q ? `Názvy s „${q}“` : sorted);
  const listed = countShows(byPlays ? data.played! : data.total); // the period's own shows, the rest is under its own heading
  const filter =
    `<form class="filter${q ? " is-open" : ""}" id="filter" action="/" method="get" role="search" aria-label="Filtrovat názvy">` +
    `<label class="field field--s">${icon("search", "icon--s")}<input type="search" name="q" value="${attr(q ?? "")}" placeholder="Filtrovat názvy" aria-label="Filtrovat pořady podle názvu" enterkeyhint="search" autocomplete="off" /></label>` +
    (source ? `<input type="hidden" name="source" value="${attr(source)}" />` : "") +
    sorting.map(([key, val]) => `<input type="hidden" name="${key}" value="${val}" />`).join("") +
    `</form>`;
  const cards: CardOpts = { plays: byPlays, heading: isHome ? "h3" : "h2" };
  if (recs?.items.length || sels.length) cards.load = "lazy"; // the list starts low on the screen, the covers above it go first
  const list = data.items.length
    ? (byPlays ? mostPlayed(data, period, when, cards) : showGrid(data.items, cards)) + pagination(data.page, data.pageSize, data.total, base)
    : emptyState("Žádný název neodpovídá", "Hledání projde i popisy a přepisy pořadů.", q ? { href: `/omnisearch?q=${encodeURIComponent(q)}`, label: `Hledat „${q}“ všude` } : TO_SHOWS);
  return {
    title: paged(programme ?? "Pořady", page),
    say: aloud(`${sorted}, ${listed}`),
    html:
      (isHome ? `<h1 class="vh">Pořady</h1><section class="narrow-only">${searchField("", { action: "/omnisearch", name: "Hledat pořad", label: "Název, autor nebo téma" })}</section>` : "") +
      (isHome ? resumeSection() + recommendationsSection(recs?.items ?? [], recs?.total ?? 0) : "") +
      sels.map((s, i) => selectionSection(s, !i && !recs?.items.length)).join("") +
      `<section><div class="head"><${level}>${esc(heading)}</${level}><span class="muted">${spoken(heading === sorted ? listed : countShows(data.total))}</span></div>` +
      `<div class="toolbar">${sortControl(byPlays ? "plays" : "added", params)}` +
      `<button class="icon-btn filter-toggle" type="button" aria-label="Filtrovat názvy" aria-expanded="${q ? "true" : "false"}" aria-controls="filter">${tip("Filtrovat názvy", icon("search"))}</button>${byPlays ? periodControl(period, params) : ""}${filter}</div>` +
      `${list}</section>`,
  };
}

/** What was played in the period, and under it all the others: sorting doesn't hide anything. */
function mostPlayed(data: ListResult, period: Period, when: string, cards: CardOpts): string {
  const n = data.items.filter((s) => s.periodPlays).length;
  const rest = data.items.slice(n);
  const all = period === "all";
  const below: CardOpts = { ...cards, heading: "h3" };
  if (n) below.load = "lazy";
  return (
    (data.played ? "" : `<p class="muted">Nikdo tu ${all ? "zatím" : when} nic neposlouchal.</p>`) +
    (n ? showGrid(data.items.slice(0, n), cards) : "") +
    (rest.length ? `<h2 class="subhead">${all ? "Ostatní pořady" : "Nejposlouchanější celkem"}</h2>${showGrid(rest, below)}` : "")
  );
}

/** Picks on the home page: side by side, swiped on a phone. `top`: nothing with covers is above them. */
function rail(items: (ShowListItem & { description?: string | null })[], top: boolean): string {
  return `<ul class="rail" role="list">${items.map((s, i) => showCard(s, { note: s.description, load: top && i < 2 ? "first" : "lazy" })).join("")}</ul>`;
}

/** "Co k poslechu" home section — the first of the editor's picks. Hidden when there are none. */
function recommendationsSection(items: RecommendationItem[], total: number): string {
  if (!items.length) return "";
  return (
    `<section aria-label="Co k poslechu"><div class="head"><h2>Co k poslechu</h2>` +
    (total > items.length ? `<a href="/co-k-poslechu">Všechna doporučení</a>` : "") +
    `</div>${rail(items, true)}</section>`
  );
}

/** A few shows, to be played right there, under a name that leads to all of them. `total` when there
 *  are more. */
function rowSection(name: string, href: string, items: ShowListItem[], opts: { total?: number; about?: string; top?: boolean }): string {
  const { total = 0, about, top = false } = opts;
  const all = `${plural(total, "", "Všechny", "Všech")} ${countShows(total)}`;
  return (
    `<section aria-label="${attr(name)}"><div class="head"><h2><a href="${attr(href)}">${esc(name)}${icon("right", "icon--s")}</a></h2>` +
    (total ? `<a href="${attr(href)}" aria-label="${attr(`${all}: ${name}`)}">${all}</a>` : "") +
    `</div>${about ? `<p class="lead">${esc(about)}</p>` : ""}${rail(items, top)}</section>`
  );
}

/** A selection on the home page. */
const selectionSection = (s: Selection, top: boolean): string =>
  rowSection(s.title, `/vyber/${encodeURIComponent(s.slug)}`, s.items, {
    total: s.itemCount > s.items.length ? s.itemCount : 0, about: stripHtml(s.description), top,
  });

/** Cover, name and count of a category group. */
function tile(g: CategoryGroup): string {
  return (
    `<li class="tile">${cover(g.thumbnailUrl)}<h2><a href="${attr(`/kategorie/${encodeURIComponent(g.slug)}`)}">${esc(g.title)}</a></h2>` +
    `${g.description ? `<p>${esc(g.description)}</p>` : ""}<p>${spoken(countShows(g.showCount))}</p></li>`
  );
}

/** /co-k-poslechu — all recommendations, in the editor's order as on the home page. */
export async function recommendationsAllView(params: URLSearchParams): Promise<ViewResult> {
  const page = params.get("page") ? Number(params.get("page")) : 1;
  const title = "Co k poslechu";
  const res = await api.recommendations({ page });
  if (!res.items.length) {
    return { title, html: `<section>${pageHead(title)}${emptyState("Zatím žádná doporučení", "Až nějaké přibude, najdete ho tady.", TO_SHOWS)}</section>` };
  }
  const cards = res.items.map((it, i) => showCard(it, { note: it.description, heading: "h2", load: i < 6 ? "now" : "lazy" })).join("");
  return {
    title: paged(title, page),
    html: `<section>${pageHead(title)}<ul class="show-grid" role="list">${cards}</ul>${pagination(res.page, res.pageSize, res.total, "/co-k-poslechu?")}</section>`,
  };
}

/** Dedicated page for one selection — its shows in the usual card grid. */
export async function selectionView(slug: string): Promise<ViewResult> {
  const sel = await api.selection(slug).catch(orNull);
  if (!sel) return notFound("Výběr nenalezen");
  const length = sel.items.reduce((sec, s) => sec + (s.durationSec ?? 0), 0);
  const head = pageHead(sel.title, {
    back: { href: "/", label: "Pořady" },
    picture: sel.thumbnailUrl,
    lead: stripHtml(sel.description),
    extra: `<p class="page-head__facts">${factLine([countShows(sel.items.length), formatLength(length)])}</p>`,
  });
  return { title: sel.title, html: `<section>${head}${showGrid(sel.items, { heading: "h2" })}</section>` };
}

// ---- Kategorie ----

const CATEGORIES = { href: "/programmes", label: "Kategorie" };
const AUTHORS = { href: "/autori", label: "Autoři" };
const PERFORMERS = { href: "/ucinkujici", label: "Účinkující" };

/** What the archive can be browsed by. */
const browseSwitch = (active: string): string =>
  segments("Procházet podle", [{ ...CATEGORIES, label: "Pořady" }, AUTHORS, PERFORMERS].map((i) => ({ ...i, active: i.href === active })), { stay: true });

/** A name in an index, with how many shows are behind it. */
const indexRow = (href: string, name: string, count: number): string =>
  `<li><a href="${attr(href)}">${esc(name)}<span>${spoken(formatCount(count), `(${aloud(countShows(count))})`)}</span></a></li>`;

function pagedShows(data: ListResult, base: string): string {
  return showGrid(data.items, { heading: "h2" }) + pagination(data.page, data.pageSize, data.total, base);
}

export async function programmeView(name: string): Promise<ViewResult> {
  const page = Number(new URLSearchParams(location.search).get("page")) || 1;
  const data = await api.shows({ programme: name, page });
  return {
    title: paged(name, page),
    html:
      `<section>${pageHead(name, { back: CATEGORIES, lead: countShows(data.total) })}` +
      `${pagedShows(data, `/programme/${encodeURIComponent(name)}?`)}</section>`,
  };
}

export async function programmesView(): Promise<ViewResult> {
  const [programmes, groups] = await Promise.all([api.programmes(), api.categoryGroups().catch((): CategoryGroup[] => [])]);
  const tiles = groups.map(tile).join("");
  // Alphabetical: people come here with a name in mind, the size is only a hint.
  const items = programmes
    .filter((p) => p.programme)
    .sort((a, b) => a.programme!.localeCompare(b.programme!, "cs"))
    .map((p) => indexRow(`/programme/${encodeURIComponent(p.programme!)}`, p.programme!, p.count));
  return {
    title: "Kategorie",
    say: `Pořady, ${aloud(countOf(items.length, "název", "názvy", "názvů"))}`,
    html:
      `<section>${pageHead("Kategorie", { extra: browseSwitch(CATEGORIES.href) })}` +
      (tiles ? `<ul class="tiles" role="list">${tiles}</ul><h2 class="subhead">Všechny pořady podle názvu</h2>` : "") +
      `<ul class="programme-list" role="list">${items.join("")}</ul></section>`,
  };
}

/** /autori and /ucinkujici: everybody with more shows than one by surname, with letters to jump to. */
export async function peopleView(role: "author" | "performer"): Promise<ViewResult> {
  const list = role === "author" ? AUTHORS : PERFORMERS;
  const people = await api.people(role);
  const letters = new Map<string, ListedPerson[]>();
  for (const p of people) letters.set(p.letter, [...(letters.get(p.letter) ?? []), p]);
  const row = (p: ListedPerson) => indexRow(personHref(p), `${p.surname}, ${p.name.slice(0, -p.surname.length).trim()}`, p.count);
  return {
    title: list.label,
    say: `${list.label}, ${aloud(countOf(people.length, "jméno", "jména", "jmen"))}`,
    html:
      `<section>${pageHead("Kategorie", { say: `Kategorie: ${list.label}`, extra: browseSwitch(list.href) })}` +
      `<nav class="letters" aria-label="Písmena">${[...letters.keys()].map((l) => `<a href="#od-${attr(l)}">${esc(l)}</a>`).join("")}</nav>` +
      [...letters].map(([l, all]) => `<h2 id="od-${attr(l)}">${esc(l)}</h2><ul class="programme-list" role="list">${all.map(row).join("")}</ul>`).join("") +
      `</section>`,
  };
}

const personHref = (p: { slug: string }): string => `/osoba/${encodeURIComponent(p.slug)}`;
const ROLE_NAMES: Record<Role, string> = { author: "Autorství", performer: "Účinkování", director: "Režie" };

/** Everything somebody wrote, performs in or directed. */
export async function personView(slug: string, params: URLSearchParams): Promise<ViewResult> {
  const person = await api.person(slug, { role: params.get("role") ?? undefined, page: Number(params.get("page")) || 1 }).catch(orNull);
  if (!person) return notFound("Osoba nenalezena", { href: AUTHORS.href, label: "Všichni autoři" });
  // A chip narrows the list to one role, a second tap takes it off.
  const chips = person.roles.map(({ role, count }) => {
    const on = role === person.role;
    return `<a class="chip${on ? " is-active" : ""}" data-stay href="${attr(personHref(person) + (on ? "" : `?role=${role}`))}"${on ? ` aria-current="true"` : ""}>${ROLE_NAMES[role]} ${formatCount(count)}</a>`;
  });
  const mostly = person.roles.reduce((a, b) => (b.count > a.count ? b : a)).role;
  return {
    title: paged(person.name, person.page),
    say: aloud(countShows(person.total)),
    html:
      `<section>${pageHead(person.name, {
        back: { author: AUTHORS, performer: PERFORMERS, director: CATEGORIES }[mostly],
        lead: countShows(person.count),
        extra: chips.length > 1 ? `<div class="chips" role="group" aria-label="Zobrazit jen">${chips.join("")}</div>` : "",
      })}${pagedShows(person, `${personHref(person)}?${person.role ? `role=${person.role}&` : ""}`)}</section>`,
  };
}

/** Dedicated page for one category group — its shows across the grouped programmes. */
export async function categoryGroupView(slug: string, params: URLSearchParams): Promise<ViewResult> {
  const page = params.get("page") ? Number(params.get("page")) : 1;
  const grp = await api.categoryGroup(slug, page).catch(orNull);
  if (!grp) return notFound("Kategorie nenalezena", { ...CATEGORIES, label: "Všechny kategorie" });
  const chips = grp.programmes.map((p) => `<a class="chip" href="/programme/${encodeURIComponent(p)}">${esc(p)}</a>`).join("");
  return {
    title: paged(grp.title, page),
    html:
      `<section>${pageHead(grp.title, {
        back: CATEGORIES,
        lead: stripHtml(grp.description),
        extra: chips ? `<div class="chips">${chips}</div>` : "",
      })}${pagedShows(grp, `/kategorie/${encodeURIComponent(slug)}?`)}</section>`,
  };
}

// ---- Moje: Naposledy, Oblíbené, Stažené ----

/** On a phone the three live under one tab; wide screens list them in the header. */
export function librarySwitch(active: string): string {
  const items = [
    { label: "Naposledy", href: "/historie" },
    { label: "Oblíbené", href: "/oblibene" },
    { label: "Stažené", href: "/stazene" },
  ];
  return segments("Moje", items.map((i) => ({ ...i, active: i.href === active })), { cls: "seg--wide narrow-only" });
}

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dayHeading(at: number): string {
  const today = startOfToday();
  if (at >= today) return "Dnes";
  if (at >= today - DAY) return "Včera";
  return formatDate(at);
}

function historyRow(e: HistoryEntry): string {
  const listened = e.type === "listen";
  const t = splitTitle(e.title);
  const own = listened && e.idx !== "single" ? ownPartTitle(e.title, e.partTitle) : "";
  const sub = factLine([listened && e.idx != null && e.idx !== "single" && `${e.idx}. díl`, own, t.by, e.showName]);
  const at = formatTime(e.at);
  return (
    `<li class="hist${listened ? " hist--listen" : ""}">${icon(listened ? "headphones" : "eye")}` +
    `<div><a href="/show/${encodeURIComponent(e.slug)}">${titleHtml(e.title)}</a><p>${sub}</p></div>` +
    `<span class="hist__at">${spoken(at, `${listened ? "poslechnuto" : "zobrazeno"}, ${at}`)}</span></li>`
  );
}

export async function historyView(params: URLSearchParams): Promise<ViewResult> {
  const all = getHistory();
  const type = params.get("type"); // "view" | "listen" | null(=vše)
  const range = params.get("range"); // "today" | "7d" | null(=vše)
  const since = range === "today" ? startOfToday() : range === "7d" ? Date.now() - 7 * DAY : 0;
  const items = all.filter((e) => e.at >= since && (type === "view" || type === "listen" ? e.type === type : true));

  // A chip narrows the list by one param and keeps the other; a second tap takes it off.
  const chip = (key: string, val: string, label: string) => {
    const on = params.get(key) === val;
    const p = new URLSearchParams(params);
    if (on) p.delete(key);
    else p.set(key, val);
    const qs = p.toString();
    return `<a class="chip${on ? " is-active" : ""}" data-stay href="${attr(`/historie${qs ? `?${qs}` : ""}`)}"${on ? ` aria-current="true"` : ""}>${label}</a>`;
  };

  let list: string;
  if (!all.length) {
    list = emptyState("Zatím tu nic není", "Co si pustíte nebo otevřete, to se tu objeví.", TO_SHOWS);
  } else if (!items.length) {
    list = emptyState("Tomu filtru nic neodpovídá", "Některý z filtrů nahoře vypněte.", { href: "/historie", label: "Zobrazit vše" });
  } else {
    const days = new Map<string, HistoryEntry[]>();
    for (const e of items) {
      const day = dayHeading(e.at);
      days.set(day, [...(days.get(day) ?? []), e]);
    }
    list = [...days].map(([day, rows]) => `<h2 class="hist__day">${esc(day)}</h2><ol role="list">${rows.map(historyRow).join("")}</ol>`).join("");
  }
  return {
    title: "Naposledy",
    say: aloud(countOf(items.length, "záznam", "záznamy", "záznamů")),
    html:
      `<section>${librarySwitch("/historie")}<div class="head head--library"><h1>Naposledy</h1></div>` +
      (all.length
        ? `<div class="chips" role="group" aria-label="Zobrazit jen">${chip("type", "listen", "Poslechnuté")}${chip("type", "view", "Zobrazené")}` +
          `${chip("range", "today", "Dnes")}${chip("range", "7d", "7 dní")}</div>`
        : "") +
      `<div class="hist-list">${list}${localNote(all.length > 0, "Vymazat historii", "history-clear")}</div></section>`,
  };
}

/** Where this data lives, and the way to delete it. */
function localNote(canClear: boolean, label: string, cls: string): string {
  return `<div class="privacy"><p>Ukládá se jen v tomto prohlížeči.</p>${canClear ? `<button class="btn btn--danger ${cls}" type="button">${label}</button>` : ""}</div>`;
}

export async function favouritesView(): Promise<ViewResult> {
  const favs = getFavourites();
  const body = favs.length
    ? showGrid(favs.map((f) => ({ ...f, streamUrl: null })), { heading: "h2" })
    : emptyState("Zatím nic oblíbeného", "Pořady si uložíte hvězdičkou v seznamu nebo na stránce pořadu.", TO_SHOWS);
  return {
    title: "Oblíbené",
    html:
      `<section>${librarySwitch("/oblibene")}<div class="head head--library"><h1>Oblíbené</h1>${favs.length ? `<span class="muted">${spoken(countShows(favs.length))}</span>` : ""}</div>` +
      `${body}${localNote(favs.length > 0, "Vymazat oblíbené", "fav-clear")}</section>`,
  };
}

// ---- Hledat ----

/** The two things to search; the second one is hidden while the site is locked. */
function searchHead(q: string, mode: "shows" | "transcripts"): string {
  const qs = q ? `?q=${encodeURIComponent(q)}` : "";
  const field =
    mode === "shows"
      ? searchField(q, { action: "/omnisearch", name: "Hledat pořad", label: "Název, autor nebo téma", button: true })
      : searchField(q, { action: "/transcripts", name: "Hledat v přepisech", label: "Co v pořadu zaznělo", button: true });
  return (
    `<section class="search-hero"><h1>Hledat</h1>` +
    (locked()
      ? ""
      : segments("Kde hledat", [
          { label: "Pořady", href: `/omnisearch${qs}`, active: mode === "shows" },
          { label: "V přepisech", href: `/transcripts${qs}`, active: mode === "transcripts" },
        ])) +
    field +
    (q ? "" : searchedBefore(mode === "shows" ? "/omnisearch" : "/transcripts") || suggestions(mode)) +
    `</section>`
  );
}

/** Examples that show what a query can look like, until there are searches of one's own. */
function suggestions(mode: "shows" | "transcripts"): string {
  const [path, items] =
    mode === "shows"
      ? ["/omnisearch", ["Karel Čapek", "detektivka na večer", "pohádka o princezně", "příběhy z druhé světové války"]]
      : ["/transcripts", ["konec světa", "vánoční stromeček", "první láska", "emigrace"]];
  return `<div class="chips" role="group" aria-label="Například">${items.map((i) => `<a class="chip" href="${path}?q=${encodeURIComponent(i)}">${esc(i)}</a>`).join("")}</div>`;
}

/** Those whose name was searched for, above the shows. */
function foundPeople(people: Person[] = []): string {
  const rows = people.map((p) => `<li><a href="${attr(personHref(p))}">${icon("user")}<span>${esc(p.name)}</span><span>${spoken(countShows(p.count), `(${aloud(countShows(p.count))})`)}</span>${icon("right", "icon--s")}</a></li>`);
  return rows.length ? `<ul class="found-people" role="list">${rows.join("")}</ul>` : "";
}

/** The heading over results. It gets the focus, so it says how many there are as well. */
const resultsHead = (text: string, n: number): string =>
  `<div class="head"><h2>${spoken(text, `${text}, ${aloud(countShows(n))}`)}</h2><span class="muted" aria-hidden="true">${countShows(n)}</span></div>`;

export async function omnisearchView(params: URLSearchParams): Promise<ViewResult> {
  const q = (params.get("q") ?? "").trim();
  const result = q ? await api.omnisearch(q) : null;
  if (result?.items.length) rememberSearch(q);
  let results = "";
  if (result?.items.length) {
    results =
      `<section class="omni" data-focus>${resultsHead(`Výsledky pro „${q}“`, result.total)}${foundPeople(result.people)}${showGrid(result.items, {}, "show-rows")}` +
      (result.hasMore
        ? `<div class="load-more"><button type="button" class="btn btn--l" data-omni-more data-q="${attr(q)}" data-offset="${result.items.length}">Načíst další</button></div>`
        : "") +
      `</section>`;
  } else if (result) {
    results = `<section data-focus>${emptyState(`Pro „${q}“ jsme nic nenašli`, "Zkuste jiná slova, jméno autora nebo jen část názvu.", { href: "/programmes", label: "Projít kategorie" })}</section>`;
  }
  return { title: q ? `Hledání: ${q}` : "Vyhledávání", html: searchHead(q, "shows") + results };
}

let omniMoreWired = false;
/** "Load more" for omnisearch — append the next page of cards in place (the play/queue/favourite
 *  handlers are delegated, so appended cards work). Installed once at startup. */
export function wireOmniMore(): void {
  if (omniMoreWired) return;
  omniMoreWired = true;
  document.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest("[data-omni-more]") as HTMLButtonElement | null;
    if (!btn) return;
    const q = btn.dataset.q ?? "";
    const offset = Number(btn.dataset.offset) || 0;
    const grid = btn.closest(".omni")?.querySelector(".show-rows");
    if (!q || !grid || btn.getAttribute("aria-busy") === "true") return;
    const label = btn.textContent;
    btn.setAttribute("aria-busy", "true"); // disabling it would take the focus away
    btn.textContent = "Načítám…";
    try {
      const res = await api.omnisearch(q, offset);
      // Each page is a separate retrieval, so a boundary item can rarely repeat —
      // dedup against what's already on screen so the user never sees a duplicate.
      const shown = new Set(
        Array.from(grid.querySelectorAll<HTMLAnchorElement>("a.show-card__link")).map((a) => a.getAttribute("href")),
      );
      const fresh = res.items.filter((s) => !shown.has(`/show/${encodeURIComponent(s.slug)}`));
      const at = grid.children.length;
      grid.insertAdjacentHTML("beforeend", fresh.map((s) => showCard(s)).join(""));
      grid.children[at]?.querySelector<HTMLElement>(".show-card__link")!.focus({ preventScroll: true });
      announce(`Načteno: ${aloud(countShows(fresh.length))}`);
      if (res.hasMore) {
        btn.dataset.offset = String(offset + res.items.length);
        btn.textContent = label;
      } else {
        btn.closest(".load-more")?.remove();
      }
    } catch {
      btn.textContent = "Nepovedlo se, zkusit znovu";
      announce(btn.textContent);
    } finally {
      btn.removeAttribute("aria-busy");
    }
  });
}

/** One transcript-search result: the show and the places where the words are spoken. */
function txResult(it: { show: ShowListItem; hits: TranscriptHit[] }): string {
  const s = it.show;
  const t = splitTitle(s.title);
  return (
    `<li><h3><a class="tx-result__title" href="/show/${encodeURIComponent(s.slug)}">${titleHtml(s.title)}</a></h3>` +
    `<p class="show-card__meta">${factLine([t.by, s.showName, formatDay(s.publishedAt)])}</p>` +
    `<ul class="tx-hits" role="list">${it.hits.map((h) => `<li class="tx-hit">${txHit(s, h, h.snippet)}</li>`).join("")}</ul></li>`
  );
}

/** "Hledat v přepisech" — full-text + semantic search inside the spoken content. */
export async function transcriptSearchView(params: URLSearchParams): Promise<ViewResult> {
  const title = "Hledat v přepisech";
  // Transcripts are licence-gated the same as playback — don't search or render
  // spoken content for a locked visitor who reaches /transcripts directly.
  if (locked()) {
    return { title, html: `<section>${emptyState("Přepisy tu nejsou dostupné", "Hledat můžete v názvech a popisech pořadů.", { href: "/omnisearch", label: "Hledat pořad" }, "h1")}</section>` };
  }
  const q = (params.get("q") ?? "").trim();
  const result = q ? await api.transcriptSearch(q) : null;
  if (result?.items.length) rememberSearch(q);
  const body = !result
    ? `<section><p class="lead">Prohledá, co v pořadech opravdu zaznělo. Klepnutím na úryvek se přehraje přesně to místo.</p></section>`
    : result.items.length
      ? `<section data-focus>${resultsHead(`Kde zaznělo „${q}“`, result.items.length)}<ul class="tx-results" role="list">${result.items.map(txResult).join("")}</ul></section>`
      : `<section data-focus>${emptyState(`„${q}“ v přepisech není`, "Přepsaná je zatím jen část archivu. Zkuste hledat v názvech a popisech.", { href: `/omnisearch?q=${encodeURIComponent(q)}`, label: "Hledat v pořadech" })}</section>`;
  return { title, html: searchHead(q, "transcripts") + body };
}

// ---- show page ----

// When playback is gated, link out to the show on mujRozhlas (search by title — we don't
// store a canonical URL).
const MUJROZHLAS_SEARCH = "https://www.mujrozhlas.cz/vyhledavani?q=";
function mujRozhlasLink(title: string): string {
  return (
    `<a class="btn btn--l btn--strong" href="${attr(MUJROZHLAS_SEARCH + encodeURIComponent(title))}" target="_blank" rel="noopener noreferrer">` +
    `<span>Najít na mujRozhlas<span class="vh"> (otevře se nové okno)</span></span>${icon("external")}</a>`
  );
}

/** The page's main button: plays the show, or goes on where the listener stopped. */
function mainPlayBtn(show: ShowDetail, parts: { idx: string | number }[]): string {
  let label = "Přehrát";
  if (showHasProgress(show.slug, parts)) {
    const next = parts[resumeStartIndex(show.slug, parts)]!.idx;
    const p = getProgress(`${show.slug}#${next}`);
    const at = p && !p.done && p.t > 1 ? formatDuration(p.t) : "";
    label = next === "single" ? (at ? `Pokračovat od ${at}` : "Přehrát znovu") : `Pokračovat, ${next}. díl${at ? ` od ${at}` : ""}`;
  }
  return `<button class="btn btn--l btn--play show-detail__badge" type="button" data-slug="${attr(show.slug)}" data-label="${attr(label)}">${icon("play")}<span>${esc(label)}</span></button>`;
}

/** A fact that stands apart from the one before it on the screen, and after a comma when it's read. */
const nextFact = (text: string, said = aloud(text)): string => spoken(text, `, ${said}`);

function partRow(show: ShowDetail, p: ShowDetail["parts"][number]): string {
  // Played state is read from localStorage at render time, so a reload shows the right rows
  // with no flash. The whole row plays (player.ts delegates clicks on .part--playable), which
  // is why data-slug/data-idx sit on it; player.ts also marks the now-playing díl.
  const prog = getProgress(`${show.slug}#${p.idx}`);
  const played = prog?.done ?? false;
  const resumeAt = !played && prog && prog.t > 1 ? prog.t : 0;
  const url = p.audio?.streamable && p.audio.streamUrl;
  const plays = !!url && canPlay(url);
  const wait = !url ? "Zpracovává se" : plays || locked() ? "" : "Není stažený";
  const own = ownPartTitle(show.title, p.title);
  const left =
    resumeAt && p.durationSec && p.durationSec - resumeAt > 60
      ? nextFact(`zbývá ${formatLength(p.durationSec - resumeAt)}`)
      : resumeAt ? nextFact(`od ${formatDuration(resumeAt)}`, `od ${sayTimeFrom(resumeAt)}`) : "";
  const data = plays ? ` data-slug="${attr(show.slug)}" data-idx="${attr(String(p.idx))}"` : "";
  return (
    `<li class="part${played ? " part--played" : ""}${plays ? " part--playable" : ""}"${data}>` +
    (plays ? `<button class="icon-btn part__play" type="button" data-label="${attr(`Přehrát ${p.idx}. díl`)}" aria-label="${attr(`Přehrát ${p.idx}. díl`)}">${icon("play")}</button>` : `<span class="part__gap"></span>`) +
    `<div class="part__body"><p class="part__title">${esc(own ? `${p.idx}. ${own}` : `${p.idx}. díl`)}</p><p class="part__meta">` +
    `<span>${factLine([formatLength(p.durationSec), formatDay(p.publishedAt)])}</span>` +
    (left ? `<span class="part__resume">${left}</span>` : "") +
    `<span class="part__check">${icon("check", "icon--s")}${nextFact("poslechnuto")}</span>` +
    (wait && `<span class="part__wait">${nextFact(wait)}</span>`) +
    `</p></div>` +
    (url ? queueAddBtn(show, { hint: `Přidat ${p.idx}. díl do fronty`, idx: p.idx, partTitle: p.title ?? `${p.idx}. díl` }) : "") +
    `</li>`
  );
}

/** A text in which the names of those who have a page lead to it. `linked` gets whose did. */
function linkNames(text: string, people: Credits["people"], linked: Set<string>): string {
  const slugs = new Map(people.map((p) => [p.name, p.slug]));
  if (!slugs.size) return esc(text);
  const names = [...slugs.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text
    .split(new RegExp(`(?<!\\p{L})(${names.join("|")})(?!\\p{L})`, "u"))
    .map((piece) => {
      const slug = slugs.get(piece);
      if (!slug) return esc(piece);
      linked.add(slug);
      return `<a href="${attr(personHref({ slug }))}">${esc(piece)}</a>`;
    })
    .join("");
}

/** The credits line by line. Whoever has a page but is only in a sentence of the description, or in
 *  the title where no link fits, gets a line as well. */
function creditLines({ lines, people }: Credits, linked: Set<string>): string {
  const line = (label: string, names: string) => `<p>${label && `<span class="muted">${esc(label)}:</span> `}${names}</p>`;
  const theirs = lines.map((l) => line(l.label, linkNames(l.text, people, linked)));
  const left = people.filter((p) => !linked.has(p.slug));
  const more = (["author", "performer", "director"] as const).map((role) => {
    const names = left.filter((p) => p.role === role).map((p) => p.name);
    const label = { author: "Autorství", performer: names.length > 1 ? "Účinkují" : "Účinkuje", director: "Režie" }[role];
    return names.length ? line(label, linkNames(names.join(", "), people, linked)) : "";
  });
  return [...more, ...theirs].join("");
}

export async function showView(slug: string): Promise<ViewResult> {
  const show = await findShow(slug);
  if (!show) return notFound("Pořad nenalezen");
  api.recordDisplay(slug); // count this detail view (fire-and-forget)
  logView(show); // local Historie (coalesced)
  const nParts = show.parts.filter((p) => p.audio?.streamable).length;
  const favData: FavCardData = {
    slug: show.slug,
    title: show.title,
    showName: show.showName,
    source: show.source,
    publishedAt: show.publishedAt,
    durationSec: show.durationSec,
    artworkUrl: show.artworkUrl,
    streamable: show.audio.some((a) => a.streamable),
    streamablePartCount: nParts,
    plays: show.plays,
    displays: show.displays,
  };
  refreshFavourite(favData); // keep a saved show's stored card fields fresh (no-op if not saved)

  const gated = locked();
  const single = show.audio.find((a) => a.streamable && a.streamUrl);
  const recordings = showParts(show);
  const playable = recordings.filter((p) => canPlay(p.streamUrl)).map((p) => ({ idx: p.partIdx }));
  const away = playable.length < recordings.length; // no connection, and not all of it is here
  const nQueue = nParts || (favData.streamable ? 1 : 0);

  const t = splitTitle(show.title);
  const length = formatLength(show.parts.length ? show.durationSec : (single?.durationSec ?? show.durationSec));
  const credits = show.credits ?? { about: show.description ?? "", lines: [], people: [] };
  const linked = new Set<string>();
  const by = linkNames(t.by, credits.people, linked);
  const about = stripHtml(credits.about);
  const made = creditLines(credits, linked);
  const facts = [formatDate(show.publishedAt), show.parts.length ? countParts(show.parts.length) : "", length].filter(Boolean);

  const main = gated ? mujRozhlasLink(show.title) : playable.length ? mainPlayBtn(show, playable) : "";
  const note = gated
    ? "Tady pořad přehrát nejde, poslechnete si ho na mujRozhlas."
    : playable.length ? "" : away ? "Pořad není stažený, bez připojení ho přehrát nejde." : "Audio se zpracovává, zkuste to později.";
  const actions =
    (nQueue && !gated ? queueAddBtn(show, { hint: queueHint(nQueue), cls: "action", label: "Do fronty" }) : "") +
    favBtn(favData, { cls: "action", label: "Oblíbené" }) +
    // filled by offline-ui.ts
    (recordings.length && !gated ? `<div class="offline" data-slug="${attr(show.slug)}"></div>` : "");

  // The transcript is licence-gated (left out when locked); the share row is not, it shares
  // the show's link.
  const hasTranscript = show.parts.some((p) => p.audio?.hasTranscript) || show.audio.some((a) => a.hasTranscript);

  return {
    title: show.title,
    show,
    html: `
      <article class="show"${away ? " data-stale" : ""}>
        <div class="show__hero" data-artwork="${attr(show.artworkUrl ?? "")}">
          ${cover(show.artworkUrl, "show__cover", "first")}
          <div class="show__facts">${show.showName ? `<span><a href="/programme/${encodeURIComponent(show.showName)}">${esc(show.showName)}</a></span>` : ""}${facts.map((f) => `<span>${nextFact(f)}</span>`).join("")}</div>
          <div class="show__head">
            <h1>${t.by ? spoken(t.name, `${t.by}: ${t.name}`) : esc(t.name)}</h1>
            ${t.by ? `<p class="show__by"${linked.size ? "" : ` aria-hidden="true"`}>${by}</p>` : ""}
            ${t.sub ? `<p class="show__sub">${esc(t.sub)}</p>` : ""}
          </div>
          <div class="show__tools">${main}<div class="actions">${actions}</div>${note ? `<p class="show__note">${note}</p>` : ""}${shareRow(show.slug)}</div>
        </div>
        <div class="show__body">
          ${about || made ? `<div class="show__desc">${about && `<p>${esc(about)}</p>`}${made && `<div class="credits">${made}</div>`}</div>` : ""}
          ${show.parts.length ? `<div><h2>${countParts(show.parts.length)}</h2><ol class="parts" role="list">${show.parts.map((p) => partRow(show, p)).join("")}</ol></div>` : ""}
          ${hasTranscript && !gated ? `<div class="transcript" data-slug="${attr(show.slug)}"><button class="btn transcript-toggle" type="button" aria-expanded="false">${icon("transcript", "icon--s")}<span>Zobrazit přepis</span></button><div class="transcript-body" hidden></div></div>` : ""}
          ${techDetails(show)}
        </div>
      </article>
      <div class="related" id="related" data-slug="${attr(show.slug)}" aria-busy="true">
        ${credits.people.filter((p) => p.role === "author" && p.more !== false).slice(0, 2).map((p) => `<section><h2>${esc(moreBy(p))}</h2><ul class="rail" role="list">${skeletonCards(6)}</ul></section>`).join("")}
        ${similarSection(skeletonCards(6))}
      </div>`,
  };
}

/** How often it was opened and played, and where the audio lives on IPFS. */
function techDetails(show: ShowDetail): string {
  const files = show.parts.length
    ? show.parts.map((p) => [`${p.idx}. díl`, p.audio?.cid] as const)
    : show.audio.map((a) => ["Audio", a.cid] as const);
  const rows = files.filter(([, cid]) => cid).map(([name, cid]) => `<dt>${name}</dt><dd><code>${esc(cid)}</code></dd>`);
  return (
    `<details class="tech"><summary>Technické údaje</summary><dl><dt>Přehráno</dt><dd>${countOf(show.plays, "krát", "krát", "krát")}</dd>` +
    `<dt>Zobrazeno</dt><dd>${countOf(show.displays, "krát", "krát", "krát")}</dd>${rows.length ? `<dt>IPFS</dt><dd></dd>${rows.join("")}` : ""}</dl></details>`
  );
}

/** What a show page still needs once it's in the document. */
export function finishShow(): void {
  const hero = document.querySelector<HTMLElement>(".show__hero");
  if (hero) void tint(hero, hero.dataset.artwork || null);
}

/** The name goes first, so that it needn't be declined. */
const moreBy = (p: { name: string }): string => `${p.name}: další pořady`;

const similarSection = (cards: string): string =>
  `<section><h2>Podobné pořady</h2><ul class="show-grid" role="list">${cards}</ul></section>`;

/** Placeholder cards until loadRelated() has the real ones. */
function skeletonCards(n: number): string {
  return Array.from(
    { length: n },
    () =>
      `<li class="show-card" aria-hidden="true"><div class="show-card__art"><div class="cover skel"></div></div>` +
      `<div class="show-card__text"><div class="skel skel--line"></div><div class="skel skel--line skel--short"></div></div></li>`,
  ).join("");
}

/** Where to go from a show: others by its authors and what is like it. It comes after the page is
 *  drawn, and when it doesn't come, the page does without it. */
export async function loadRelated(): Promise<void> {
  const mount = document.getElementById("related");
  if (!mount) return;
  const { authors, similar } = await api.related(mount.dataset.slug!).catch((): Related => ({ authors: [], similar: [] }));
  mount.removeAttribute("aria-busy");
  mount.innerHTML =
    authors.map((a) => rowSection(moreBy(a), personHref(a), a.items, { total: a.count > a.items.length + 1 ? a.count : 0 })).join("") +
    (similar.length ? similarSection(similar.map((s) => showCard(s)).join("")) : "");
}

// ---- the hidden unlock page (reached via the logo long-press or by typing /auth) ----

export function authView(params: URLSearchParams): ViewResult {
  if (params.get("lock") === "1") clearAuthed(); // owner testing: re-lock this device
  const title = "Přístup";
  if (isAuthed()) {
    return { title, html: `<section>${emptyState("Přehrávání je odemčené", "V tomto prohlížeči už heslo znovu zadávat nemusíte.", TO_SHOWS, "h1")}</section>` };
  }
  return {
    title,
    html:
      `<section class="auth"><h1>${title}</h1><form id="auth-form"><label for="auth-pw">Heslo</label>` +
      `<span class="field"><input type="password" id="auth-pw" name="password" autocomplete="current-password" autocapitalize="none" spellcheck="false" /></span>` +
      `<p class="auth-err" id="auth-err" role="alert" hidden>Heslo nesouhlasí, zkuste to znovu.</p>` +
      `<button class="btn btn--l btn--strong" type="submit">Odemknout</button></form></section>`,
  };
}
