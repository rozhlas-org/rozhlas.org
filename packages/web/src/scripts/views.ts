// View renderers. Each exported view is async: it fetches from the API and returns an HTML
// string (plus the document <title>). The router in app.ts swaps the result into #app.

import { api, type CategoryGroup, type ListResult, type RecommendationItem, type ShowDetail, type ShowListItem, type SortKey, type TranscriptHit } from "./api.ts";
import {
  attr, countOf, countParts, countShows, esc, excerpt, formatCount, formatDate, formatDay, formatDuration,
  formatLength, formatTime, ownPartTitle, splitTitle, stripHtml,
} from "./format.ts";
import { icon } from "./icons.ts";
import { getProgress, lastPlayed, resumeStartIndex, showHasProgress } from "./progress.ts";
import { getHistory, logView, type HistoryEntry } from "./history.ts";
import { getFavourites, isFavourite, refreshFavourite, type FavItem } from "./favourites.ts";
import { getSavedShow, savedToDetail, listSavedShows, fmtBytes, type SavedShow } from "./offline.ts";
import { currentSlug } from "./player.ts";
import { shareRow } from "./transcript.ts";
import { tint } from "./tint.ts";
import { locked, isAuthed, clearAuthed } from "./auth.ts";

export interface ViewResult {
  title: string;
  html: string;
}

const DAY = 86_400_000;

// ---- small shared pieces ----

/** When to load a cover: before anything else, with the page, or when it comes near the screen. */
type Load = "first" | "now" | "lazy";

/** Square cover. An empty one draws its own placeholder in CSS. */
function cover(url: string | null | undefined, cls = "", load: Load = "lazy"): string {
  const how = { first: ` fetchpriority="high"`, now: "", lazy: ` loading="lazy"` }[load];
  const img = url ? `<img src="${attr(url)}" alt="" width="400" height="400" decoding="async"${how} />` : "";
  return `<span class="cover${cls ? ` ${cls}` : ""}">${img}</span>`;
}

/** "a · b · c" from the parts that exist; the dot stays with the word before it. */
function dots(parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).map((p) => esc(p)).join("\u00a0· ");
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

const TO_SHOWS = { href: "/", label: "Procházet pořady" };

function notFound(title: string, action = TO_SHOWS): ViewResult {
  return { title: "Nenalezeno", html: `<section>${emptyState(title, "Odkaz je možná starý nebo neúplný.", action, "h1")}</section>` };
}

/** Links that switch between a few views of one page. With `stay` they only change what's below
 *  them, and the router keeps the page in place. */
function segments(items: { label: string; href: string; active: boolean }[], opts: { cls?: string; stay?: boolean } = {}): string {
  const { cls, stay } = opts;
  const links = items
    .map((i) => `<a href="${attr(i.href)}"${stay ? " data-stay" : ""}${i.active ? ` class="is-active" aria-current="true"` : ""}>${esc(i.label)}</a>`)
    .join("");
  return `<div class="seg${cls ? ` ${cls}` : ""}">${links}</div>`;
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
    ` aria-label="${attr(opts.hint)}" title="${attr(opts.hint)}">` +
    icon("plus") +
    (opts.label ? `<span class="queue-add__label">${esc(opts.label)}</span>` : "") +
    `</button>`
  );
}

/** Adding a show queues all its díly, so a multi-part one says how many. */
const queueHint = (n: number): string => (n > 1 ? `Přidat do fronty (${countParts(n)})` : "Přidat do fronty");

/** Fields a favourite toggle needs to render a card later — a subset of ShowListItem. */
type FavCardData = Omit<FavItem, "addedAt">;

/**
 * "Oblíbené" save toggle. Carries every card field on `data-*` so favourites.ts can store the
 * show without refetching. `aria-pressed` reflects the saved state; app.ts flips it in place.
 */
function favBtn(f: FavCardData, opts: { cls: string; label?: string }): string {
  const saved = isFavourite(f.slug);
  const hint = saved ? "Odebrat z oblíbených" : "Přidat do oblíbených";
  return (
    `<button class="fav-toggle ${opts.cls}" type="button" aria-pressed="${saved}"` +
    ` data-slug="${attr(f.slug)}" data-title="${attr(f.title)}" data-showname="${attr(f.showName ?? "")}"` +
    ` data-source="${attr(f.source)}" data-artwork="${attr(f.artworkUrl ?? "")}"` +
    ` data-durationsec="${attr(f.durationSec == null ? "" : String(f.durationSec))}" data-publishedat="${attr(f.publishedAt ?? "")}"` +
    ` data-plays="${attr(String(f.plays))}" data-displays="${attr(String(f.displays))}"` +
    ` data-streamable="${f.streamable ? "1" : "0"}" data-streamableparts="${attr(String(f.streamablePartCount))}"` +
    ` aria-label="${attr(hint)}" title="${attr(hint)}">${icon(saved ? "star-on" : "star")}${opts.label ? `<span>${esc(opts.label)}</span>` : ""}</button>`
  );
}

/** A place in the recording where the searched words are spoken; player.ts plays from there. */
function txHit(slug: string, h: { startSec: number; partIdx: number | null }, snippet: string): string {
  const at = formatDuration(h.startSec) || "0:00";
  const dil = h.partIdx == null ? "" : `<span class="tx-hit__dil">${h.partIdx}. díl</span>`;
  return (
    `<button class="tx-hit" type="button" data-slug="${attr(slug)}" data-part="${h.partIdx ?? "single"}" data-seek="${h.startSec}"` +
    ` aria-label="${attr(`Přehrát od ${at}`)}"><span class="tx-hit__time">${icon("play", "icon--s")}${at}</span>` +
    `<span class="tx-hit__text">${dil}${excerpt(snippet)}</span></button>`
  );
}

interface CardOpts {
  /** Show how often it was played (the list is sorted by it). */
  plays?: boolean;
  /** The editor's reason to listen. */
  note?: string | null;
  load?: Load;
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
  const meta = dots([
    isPart && `${s.partIdx}. díl`,
    t.by,
    programme,
    formatDay(s.publishedAt),
    !isPart && n > 1 && countParts(n),
    opts.plays && s.plays > 0 && `${formatCount(s.plays)} přehrání`,
  ]);

  const length = formatLength(s.durationSec);
  // What the button will really play: the whole thing, the díl you're on, the one after it, or
  // the rest of a started recording, with the part already heard filled in.
  const last = isPart ? undefined : lastPlayed(s.slug);
  const unfinished = last && !last.done && last.t > 1;
  const started = unfinished || (last && last.finished < n);
  const left = unfinished && n === 1 && s.durationSec ? s.durationSec - last.t : 0;
  const label =
    started && n > 1
      ? unfinished ? `${last!.idx}. díl` : "Další díl"
      : formatLength(left > 60 ? left : s.durationSec) || "Přehrát";
  const heard = left > 60 ? ` style="--heard:${Math.round((last!.t / s.durationSec!) * 100)}%"` : "";
  const what = `${started ? "Pokračovat" : "Přehrát"}: ${t.name}${isPart ? `, ${s.partIdx}. díl` : ""}${heard ? `, zbývá ${label}` : ""}`;
  const play =
    n > 0 && !gated
      ? `<button class="pill show-card__badge" type="button" data-slug="${attr(s.slug)}"${isPart ? ` data-idx="${attr(String(s.partIdx))}"` : ""}${heard}` +
        ` aria-label="${attr(what)}">${icon("play")}<span>${esc(label)}</span></button>`
      : length
        ? `<span class="show-card__len">${length}</span>`
        : "";
  const queue =
    n > 0 && !gated
      ? queueAddBtn(s, isPart ? { hint: "Přidat díl do fronty", idx: s.partIdx!, partTitle: s.partTitle ?? `${s.partIdx}. díl` } : { hint: queueHint(n) })
      : "";
  // Transcripts are licence-gated: a locked visitor doesn't get the spoken words.
  const hit = s.transcriptHit
    ? gated ? "" : txHit(s.slug, s.transcriptHit, s.transcriptHit.snippet)
    : s.snippet ? `<p class="show-card__snippet">${excerpt(s.snippet)}</p>` : "";
  return (
    `<article class="show-card">` +
    cover(s.artworkUrl, "show-card__art", opts.load) +
    `<div class="show-card__text"><h3 class="show-card__title"><a class="show-card__link" href="/show/${encodeURIComponent(s.slug)}" title="${attr(s.title)}">${esc(t.name)}</a></h3>` +
    `<p class="show-card__meta">${meta}</p>` +
    (opts.note ? `<p class="show-card__note">${esc(opts.note)}</p>` : "") +
    `</div>${hit}` +
    `<div class="show-card__tools">${play || `<span class="show-card__len"></span>`}${queue}${isPart ? "" : favBtn(s, { cls: "icon-btn show-card__fav" })}</div>` +
    `</article>`
  );
}

function showGrid(items: ShowListItem[], opts: CardOpts = {}, cls = "show-grid"): string {
  if (!items.length) return emptyState("Tady zatím nic není", "Zkuste jiný výběr nebo hledání.", { href: "/omnisearch", label: "Hledat pořad" });
  return `<div class="${cls}">${items.map((s, i) => showCard(s, { load: i < 6 ? "now" : "lazy", ...opts })).join("")}</div>`;
}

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
    link(page - 1, "prev", `${icon("left", "icon--s")}Předchozí`) +
    `<span class="pagination__status">${formatCount(page)} z ${formatCount(pages)}</span>` +
    link(page + 1, "next", `Další${icon("right", "icon--s")}`) +
    `</nav>`
  );
}

function pageHead(title: string, opts: { lead?: string; back?: { href: string; label: string }; extra?: string } = {}): string {
  return (
    `<header class="page-head">` +
    (opts.back ? `<a class="back" href="${attr(opts.back.href)}">${icon("left", "icon--s")}${esc(opts.back.label)}</a>` : "") +
    `<h1>${esc(title)}</h1>${opts.lead ? `<p class="lead">${esc(opts.lead)}</p>` : ""}${opts.extra ?? ""}</header>`
  );
}

function searchField(q: string, opts: { action: string; label: string; button?: boolean }): string {
  return (
    `<form action="${opts.action}" method="get" role="search"><label class="field">${icon("search")}` +
    `<input type="search" name="q" value="${attr(q)}" placeholder="${attr(opts.label)}" aria-label="${attr(opts.label)}" enterkeyhint="search" autocomplete="off" />` +
    (opts.button ? `<button class="btn btn--strong" type="submit">Hledat</button>` : "") +
    `</label></form>`
  );
}

// ---- Pořady (home and the plain list) ----

const SORTS: [SortKey, string, string][] = [
  ["added", "Nejnovější", "Nejnovější pořady"],
  ["plays", "Nejhranější", "Nejhranější pořady"],
  ["alpha", "Abecedně", "Pořady podle abecedy"],
];

function sortControl(current: SortKey, params: URLSearchParams): string {
  return segments(
    SORTS.map(([key, label]) => {
      const p = new URLSearchParams(params);
      if (key === "added") p.delete("sort");
      else p.set("sort", key);
      p.delete("page");
      const qs = p.toString();
      return { label, href: `/${qs ? `?${qs}` : ""}`, active: current === key };
    }),
    { stay: true },
  );
}

export async function browseView(params: URLSearchParams): Promise<ViewResult> {
  const q = params.get("q") ?? undefined;
  const programme = params.get("programme") ?? undefined;
  const source = params.get("source") ?? undefined;
  const sortRaw = params.get("sort");
  const sort: SortKey = sortRaw === "plays" || sortRaw === "alpha" ? sortRaw : "added";
  const page = params.get("page") ? Number(params.get("page")) : 1;
  // What to listen to next belongs on the bare main page only (no filter/search/paging).
  const isHome = !q && !programme && !source && page === 1;
  const [data, sels, recs] = await Promise.all([
    api.shows({ q, programme, source, sort, page }),
    isHome ? api.selections().catch(() => []) : Promise.resolve([]),
    isHome ? api.recommendations({ limit: 5 }).catch(() => null) : Promise.resolve(null),
  ]);

  const qs = new URLSearchParams();
  if (q) qs.set("q", q);
  if (programme) qs.set("programme", programme);
  if (source) qs.set("source", source);
  if (sort !== "added") qs.set("sort", sort);
  const base = `/?${qs.toString()}${qs.toString() ? "&" : ""}`;

  const level = isHome ? "h2" : "h1";
  const heading = programme ?? (q ? `Názvy s „${q}“` : SORTS.find(([k]) => k === sort)![2]);
  const filter =
    `<form class="filter${q ? " is-open" : ""}" id="filter" action="/" method="get" role="search">` +
    `<label class="field field--s">${icon("search", "icon--s")}<input type="search" name="q" value="${attr(q ?? "")}" placeholder="Filtrovat názvy" aria-label="Filtrovat pořady podle názvu" enterkeyhint="search" autocomplete="off" /></label>` +
    (source ? `<input type="hidden" name="source" value="${attr(source)}" />` : "") +
    (sort !== "added" ? `<input type="hidden" name="sort" value="${attr(sort)}" />` : "") +
    `</form>`;
  const cards: CardOpts = { plays: sort === "plays" };
  if (recs?.items.length) cards.load = "lazy"; // the list starts low on the screen, the covers above it go first
  const list = data.items.length
    ? showGrid(data.items, cards) + pagination(data.page, data.pageSize, data.total, base)
    : emptyState("Žádný název neodpovídá", "Hledání projde i popisy a přepisy pořadů.", q ? { href: `/omnisearch?q=${encodeURIComponent(q)}`, label: `Hledat „${q}“ všude` } : TO_SHOWS);
  return {
    title: programme ?? "Pořady",
    html:
      (isHome ? `<h1 class="vh">Pořady</h1><section class="narrow-only">${searchField("", { action: "/omnisearch", label: "Název, autor nebo téma" })}</section>` : "") +
      (isHome ? resumeSection() + recommendationsSection(recs?.items ?? [], recs?.total ?? 0) + selectionsSection(sels) : "") +
      `<section><div class="head"><${level}>${esc(heading)}</${level}><span class="muted">${countShows(data.total)}</span></div>` +
      `<div class="toolbar">${sortControl(sort, params)}` +
      `<button class="icon-btn filter-toggle" type="button" aria-label="Filtrovat názvy" title="Filtrovat názvy" aria-expanded="${q ? "true" : "false"}" aria-controls="filter">${icon("search")}</button>${filter}</div>` +
      `${list}</section>`,
  };
}

/** "Rozposlouchané": recordings started and not finished, and serials with another díl to go,
 *  most recent first. The one loaded in the player is left out, it's already at hand there. */
function resumeSection(): string {
  if (locked()) return "";
  const seen = new Set([currentSlug()]);
  const rows: string[] = [];
  for (const e of getHistory()) {
    if (rows.length === 6) break;
    if (e.type !== "listen" || seen.has(e.slug)) continue;
    seen.add(e.slug);
    const last = lastPlayed(e.slug);
    if (!last) continue;
    const next = last.done && String(e.idx) === last.idx ? e.next : undefined;
    // half a minute into a single recording may be just a taste; into a later díl it isn't
    if (last.done ? next == null : last.t < 30 && !last.finished) continue;
    const t = splitTitle(e.title);
    const left = last.dur ? `zbývá ${formatLength(last.dur - last.t)}` : `poslechnuto ${formatLength(last.t)}`;
    const place = next != null ? `${next}. díl` : dots([last.idx !== "single" && `${last.idx}. díl`, left]);
    rows.push(
      `<div class="resume__item"><span class="cover" data-cover="${attr(e.slug)}">${e.artworkUrl ? `<img src="${attr(e.artworkUrl)}" alt="" />` : ""}</span>` +
        `<div class="resume__text"><a href="/show/${encodeURIComponent(e.slug)}" title="${attr(e.title)}">${esc(t.name)}</a><span>${place}</span></div>` +
        `<button class="icon-btn show-card__badge" type="button" data-slug="${attr(e.slug)}"${next != null ? ` data-idx="${attr(String(next))}"` : ""} aria-label="${attr(`Pokračovat: ${t.name}`)}">${icon("play")}</button></div>`,
    );
  }
  if (!rows.length) return "";
  return `<section class="resume-section" aria-label="Rozposlouchané"><div class="head"><h2>Rozposlouchané</h2></div><div class="resume">${rows.join("")}</div></section>`;
}

/** History from before covers were stored has none; look those few up after the page is drawn. */
export function loadResumeCovers(): void {
  document.querySelectorAll<HTMLElement>(".cover[data-cover]:empty").forEach(async (el) => {
    const show = await api.show(el.dataset.cover!).catch(() => null);
    if (show?.artworkUrl) el.innerHTML = `<img src="${attr(show.artworkUrl)}" alt="" />`;
  });
}

/** "Co k poslechu" home section — newest editorial picks. Hidden when there are none. */
function recommendationsSection(items: RecommendationItem[], total: number): string {
  if (!items.length) return "";
  return (
    `<section aria-label="Co k poslechu"><div class="head"><h2>Co k poslechu</h2>` +
    (total > items.length ? `<a href="/co-k-poslechu">Všechna doporučení</a>` : "") +
    `</div><div class="rail">${items.map((it, i) => showCard(it, { note: it.description, load: i < 2 ? "first" : "lazy" })).join("")}</div></section>`
  );
}

/** Cover, name and count of a selection or a category group. */
function tile(href: string, t: { title: string; description: string | null; thumbnailUrl: string | null }, count: number): string {
  return (
    `<a class="tile" href="${attr(href)}">${cover(t.thumbnailUrl)}<h3>${esc(t.title)}</h3>` +
    `<p>${t.description ? `${esc(t.description)}<br />` : ""}${countShows(count)}</p></a>`
  );
}

function selectionsSection(sels: Awaited<ReturnType<typeof api.selections>>): string {
  if (!sels.length) return "";
  const tiles = sels.map((s) => tile(`/vyber/${encodeURIComponent(s.slug)}`, s, s.itemCount)).join("");
  return `<section aria-label="Výběry"><div class="head"><h2>Výběry</h2></div><div class="tiles">${tiles}</div></section>`;
}

/** Recency bucket for the all-page grouping (half-open ranges, newest-first). */
function recBucket(createdAt: string): string {
  const age = Date.now() - new Date(createdAt).getTime();
  if (age < 7 * DAY) return "Tento týden";
  if (age < 30 * DAY) return "Poslední měsíc";
  return "Starší";
}

/** /co-k-poslechu — all recommendations, newest-first, grouped by recency bucket. */
export async function recommendationsAllView(params: URLSearchParams): Promise<ViewResult> {
  const page = params.get("page") ? Number(params.get("page")) : 1;
  const title = "Co k poslechu";
  const res = await api.recommendations({ page }).catch(() => null);
  if (!res || !res.items.length) {
    return { title, html: `<section>${pageHead(title)}${emptyState("Zatím žádná doporučení", "Až nějaké přibude, najdete ho tady.", TO_SHOWS)}</section>` };
  }
  const groups = new Map<string, RecommendationItem[]>();
  for (const it of res.items) {
    const b = recBucket(it.createdAt);
    groups.set(b, [...(groups.get(b) ?? []), it]);
  }
  const body = [...groups]
    .map(([name, items]) => `<h2 class="subhead">${name}</h2><div class="show-grid">${items.map((it) => showCard(it, { note: it.description })).join("")}</div>`)
    .join("");
  return { title, html: `<section>${pageHead(title)}${body}${pagination(res.page, res.pageSize, res.total, "/co-k-poslechu?")}</section>` };
}

/** Dedicated page for one selection — its shows in the usual card grid. */
export async function selectionView(slug: string): Promise<ViewResult> {
  const sel = await api.selection(slug).catch(() => null);
  if (!sel) return notFound("Výběr nenalezen");
  return {
    title: sel.title,
    html: `<section>${pageHead(sel.title, { lead: stripHtml(sel.description), back: { href: "/", label: "Pořady" } })}${showGrid(sel.items)}</section>`,
  };
}

// ---- Kategorie ----

function pagedShows(data: ListResult, base: string): string {
  return showGrid(data.items) + pagination(data.page, data.pageSize, data.total, base);
}

export async function programmeView(name: string): Promise<ViewResult> {
  const page = new URLSearchParams(location.search).get("page");
  const data = await api.shows({ programme: name, page: page ? Number(page) : 1 });
  return {
    title: name,
    html:
      `<section>${pageHead(name, { back: { href: "/programmes", label: "Kategorie" }, lead: countShows(data.total) })}` +
      `${pagedShows(data, `/programme/${encodeURIComponent(name)}?`)}</section>`,
  };
}

export async function programmesView(): Promise<ViewResult> {
  const [programmes, groups] = await Promise.all([api.programmes(), api.categoryGroups().catch((): CategoryGroup[] => [])]);
  const tiles = groups.map((g) => tile(`/kategorie/${encodeURIComponent(g.slug)}`, g, g.showCount)).join("");
  // Alphabetical: people come here with a name in mind, the size is only a hint.
  const items = programmes
    .filter((p) => p.programme)
    .sort((a, b) => a.programme!.localeCompare(b.programme!, "cs"))
    .map((p) => `<li><a href="/programme/${encodeURIComponent(p.programme!)}">${esc(p.programme)}<span>${formatCount(p.count)}</span></a></li>`)
    .join("");
  return {
    title: "Kategorie",
    html:
      `<section>${pageHead("Kategorie")}` +
      (tiles ? `<div class="tiles">${tiles}</div><h2 class="subhead">Všechny pořady podle názvu</h2>` : "") +
      `<ul class="programme-list">${items}</ul></section>`,
  };
}

/** Dedicated page for one category group — its shows across the grouped programmes. */
export async function categoryGroupView(slug: string, params: URLSearchParams): Promise<ViewResult> {
  const page = params.get("page") ? Number(params.get("page")) : 1;
  const grp = await api.categoryGroup(slug, page).catch(() => null);
  if (!grp) return notFound("Kategorie nenalezena", { href: "/programmes", label: "Všechny kategorie" });
  const chips = grp.programmes.map((p) => `<a class="chip" href="/programme/${encodeURIComponent(p)}">${esc(p)}</a>`).join("");
  return {
    title: grp.title,
    html:
      `<section>${pageHead(grp.title, {
        back: { href: "/programmes", label: "Kategorie" },
        lead: stripHtml(grp.description),
        extra: chips ? `<div class="chips">${chips}</div>` : "",
      })}${pagedShows(grp, `/kategorie/${encodeURIComponent(slug)}?`)}</section>`,
  };
}

// ---- Moje: Naposledy, Oblíbené, Stažené ----

/** On a phone the three live under one tab; wide screens list them in the header. */
function librarySwitch(active: string): string {
  const items = [
    { label: "Naposledy", href: "/historie" },
    { label: "Oblíbené", href: "/oblibene" },
    { label: "Stažené", href: "/stazene" },
  ];
  return segments(items.map((i) => ({ ...i, active: i.href === active })), { cls: "seg--wide narrow-only" });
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
  const sub = dots([listened && e.idx != null && e.idx !== "single" && `${e.idx}. díl`, own, t.by, e.showName]);
  return (
    `<li class="hist${listened ? " hist--listen" : ""}"><a href="/show/${encodeURIComponent(e.slug)}" title="${attr(e.title)}">` +
    `${icon(listened ? "headphones" : "eye")}<span><strong>${esc(t.name)}</strong><small>${sub}</small><span class="vh">, ${listened ? "poslechnuto" : "zobrazeno"} v </span></span>` +
    `<time>${formatTime(e.at)}</time></a></li>`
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
    list = [...days].map(([day, rows]) => `<h2 class="hist__day">${esc(day)}</h2><ol>${rows.map(historyRow).join("")}</ol>`).join("");
  }
  return {
    title: "Naposledy",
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
    ? showGrid(favs.map((f) => ({ ...f, streamUrl: null })))
    : emptyState("Zatím nic oblíbeného", "Pořady si uložíte hvězdičkou v seznamu nebo na stránce pořadu.", TO_SHOWS);
  return {
    title: "Oblíbené",
    html:
      `<section>${librarySwitch("/oblibene")}<div class="head head--library"><h1>Oblíbené</h1>${favs.length ? `<span class="muted">${countShows(favs.length)}</span>` : ""}</div>` +
      `${body}${localNote(favs.length > 0, "Vymazat oblíbené", "fav-clear")}</section>`,
  };
}

/** One downloaded show on the Stažené page (links to its detail, plays offline). */
function savedCard(s: SavedShow): string {
  const t = splitTitle(s.title);
  const n = s.parts.length;
  return (
    `<article class="show-card saved-card">${cover(s.artworkUrl, "show-card__art")}` +
    `<div class="show-card__text"><h3 class="show-card__title"><a class="show-card__link" href="/show/${encodeURIComponent(s.slug)}" title="${attr(s.title)}">${esc(t.name)}</a></h3>` +
    `<p class="show-card__meta">${dots([t.by, s.showName, n > 1 && countParts(n), fmtBytes(s.totalBytes)])}</p></div>` +
    `<div class="show-card__tools"><button class="pill show-card__badge" type="button" data-slug="${attr(s.slug)}" aria-label="${attr(`Přehrát: ${t.name}`)}">${icon("play")}<span>Přehrát</span></button>` +
    `<button class="icon-btn offline-toggle" type="button" data-act="remove" data-slug="${attr(s.slug)}" aria-label="Odebrat ze stažených" title="Odebrat ze stažených">${icon("close")}</button></div></article>`
  );
}

/** "Stažené" — shows downloaded to this device, playable with no network. */
export async function savedShowsView(): Promise<ViewResult> {
  const shows = await listSavedShows();
  const total = shows.reduce((sum, s) => sum + s.totalBytes, 0);
  return {
    title: "Stažené",
    html:
      `<section>${librarySwitch("/stazene")}<div class="head head--library"><h1>Stažené</h1>${shows.length ? `<span class="muted">${dots([countShows(shows.length), fmtBytes(total)])}</span>` : ""}</div>` +
      (shows.length
        ? `<div class="show-grid">${shows.map(savedCard).join("")}</div>`
        : emptyState("Zatím nic staženého", "Na stránce pořadu zvolte Stáhnout a přehrajete si ho i bez připojení.", TO_SHOWS)) +
      `</section>`,
  };
}

// ---- Hledat ----

/** The two things to search; the second one is hidden while the site is locked. */
function searchHead(q: string, mode: "shows" | "transcripts"): string {
  const qs = q ? `?q=${encodeURIComponent(q)}` : "";
  const field =
    mode === "shows"
      ? searchField(q, { action: "/omnisearch", label: "Název, autor nebo téma", button: true })
      : searchField(q, { action: "/transcripts", label: "Co v pořadu zaznělo", button: true });
  return (
    `<section class="search-hero"><h1>Hledat</h1>` +
    (locked()
      ? ""
      : segments([
          { label: "Pořady", href: `/omnisearch${qs}`, active: mode === "shows" },
          { label: "V přepisech", href: `/transcripts${qs}`, active: mode === "transcripts" },
        ])) +
    field +
    (q ? "" : suggestions(mode)) +
    `</section>`
  );
}

/** Examples that show what a query can look like. */
function suggestions(mode: "shows" | "transcripts"): string {
  const [path, items] =
    mode === "shows"
      ? ["/omnisearch", ["Karel Čapek", "detektivka na večer", "pohádka o princezně", "příběhy z druhé světové války"]]
      : ["/transcripts", ["konec světa", "vánoční stromeček", "první láska", "emigrace"]];
  return `<div class="chips" aria-label="Například">${items.map((i) => `<a class="chip" href="${path}?q=${encodeURIComponent(i)}">${esc(i)}</a>`).join("")}</div>`;
}

export async function omnisearchView(params: URLSearchParams): Promise<ViewResult> {
  const q = (params.get("q") ?? "").trim();
  const result = q ? await api.omnisearch(q) : null;
  let results = "";
  if (result?.items.length) {
    results =
      `<section class="omni"><div class="head"><h2>Výsledky pro „${esc(q)}“</h2><span class="muted">${countShows(result.total)}</span></div>${showGrid(result.items, {}, "show-rows")}` +
      (result.hasMore
        ? `<div class="load-more"><button type="button" class="btn btn--l" data-omni-more data-q="${attr(q)}" data-offset="${result.items.length}">Načíst další</button></div>`
        : "") +
      `</section>`;
  } else if (result) {
    results = `<section>${emptyState(`Pro „${q}“ jsme nic nenašli`, "Zkuste jiná slova, jméno autora nebo jen část názvu.", { href: "/programmes", label: "Projít kategorie" })}</section>`;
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
    if (!q || !grid) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Načítám…";
    try {
      const res = await api.omnisearch(q, offset);
      // Each page is a separate retrieval, so a boundary item can rarely repeat —
      // dedup against what's already on screen so the user never sees a duplicate.
      const shown = new Set(
        Array.from(grid.querySelectorAll<HTMLAnchorElement>("a.show-card__link")).map((a) => a.getAttribute("href")),
      );
      const fresh = res.items.filter((s) => !shown.has(`/show/${encodeURIComponent(s.slug)}`));
      grid.insertAdjacentHTML("beforeend", fresh.map((s) => showCard(s)).join(""));
      if (res.hasMore) {
        btn.dataset.offset = String(offset + res.items.length);
        btn.disabled = false;
        btn.textContent = label;
      } else {
        btn.closest(".load-more")?.remove();
      }
    } catch {
      btn.disabled = false;
      btn.textContent = "Nepovedlo se, zkusit znovu";
    }
  });
}

/** One transcript-search result: the show and the places where the words are spoken. */
function txResult(it: { show: ShowListItem; hits: TranscriptHit[] }): string {
  const s = it.show;
  const t = splitTitle(s.title);
  return (
    `<article class="tx-result"><h3><a class="tx-result__title" href="/show/${encodeURIComponent(s.slug)}" title="${attr(s.title)}">${esc(t.name)}</a></h3>` +
    `<p class="show-card__meta">${dots([t.by, s.showName, formatDay(s.publishedAt)])}</p>` +
    `<div class="tx-hits">${it.hits.map((h) => txHit(s.slug, h, h.snippet)).join("")}</div></article>`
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
  const body = !result
    ? `<section><p class="lead">Prohledá, co v pořadech opravdu zaznělo. Klepnutím na úryvek se přehraje přesně to místo.</p></section>`
    : result.items.length
      ? `<section><div class="head"><h2>Kde zaznělo „${esc(q)}“</h2><span class="muted">${countShows(result.items.length)}</span></div><div class="tx-results">${result.items.map(txResult).join("")}</div></section>`
      : `<section>${emptyState(`„${q}“ v přepisech není`, "Přepsaná je zatím jen část archivu. Zkuste hledat v názvech a popisech.", { href: `/omnisearch?q=${encodeURIComponent(q)}`, label: "Hledat v pořadech" })}</section>`;
  return { title, html: searchHead(q, "transcripts") + body };
}

// ---- show page ----

// When playback is gated, link out to the show on mujRozhlas (search by title — we don't
// store a canonical URL).
const MUJROZHLAS_SEARCH = "https://www.mujrozhlas.cz/vyhledavani?q=";
function mujRozhlasLink(title: string): string {
  return (
    `<a class="btn btn--l btn--strong" href="${attr(MUJROZHLAS_SEARCH + encodeURIComponent(title))}" target="_blank" rel="noopener noreferrer"` +
    ` title="Otevře hledání na mujRozhlas.cz">Najít na mujRozhlas${icon("external")}</a>`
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

function partRow(show: ShowDetail, p: ShowDetail["parts"][number]): string {
  // Played state is read from localStorage at render time, so a reload shows the right rows
  // with no flash. The whole row plays (player.ts delegates clicks on .part--playable), which
  // is why data-slug/data-idx sit on it; player.ts also marks the now-playing díl.
  const prog = getProgress(`${show.slug}#${p.idx}`);
  const played = prog?.done ?? false;
  const resumeAt = !played && prog && prog.t > 1 ? prog.t : 0;
  const canPlay = !!(p.audio?.streamable && p.audio.streamUrl);
  const own = ownPartTitle(show.title, p.title);
  const left = resumeAt && p.durationSec && p.durationSec - resumeAt > 60 ? `zbývá ${formatLength(p.durationSec - resumeAt)}` : resumeAt ? `od ${formatDuration(resumeAt)}` : "";
  const data = canPlay ? ` data-slug="${attr(show.slug)}" data-idx="${attr(String(p.idx))}"` : "";
  return (
    `<li class="part${played ? " part--played" : ""}${canPlay ? " part--playable" : ""}"${data}>` +
    (canPlay ? `<button class="icon-btn part__play" type="button" data-label="${attr(`Přehrát ${p.idx}. díl`)}" aria-label="${attr(`Přehrát ${p.idx}. díl`)}">${icon("play")}</button>` : "") +
    `<div class="part__body"><p class="part__title">${esc(own ? `${p.idx}. ${own}` : `${p.idx}. díl`)}</p><p class="part__meta">` +
    (p.durationSec ? `<span>${formatLength(p.durationSec)}</span>` : "") +
    (p.publishedAt ? `<span>${formatDay(p.publishedAt)}</span>` : "") +
    (left ? `<span class="part__resume">${left}</span>` : "") +
    `<span class="part__check">${icon("check", "icon--s")}poslechnuto</span>` +
    (canPlay ? "" : `<span class="part__wait">Zpracovává se</span>`) +
    `</p></div>` +
    (canPlay ? queueAddBtn(show, { hint: `Přidat ${p.idx}. díl do fronty`, idx: p.idx, partTitle: p.title ?? `${p.idx}. díl` }) : "") +
    `</li>`
  );
}

export async function showView(slug: string): Promise<ViewResult> {
  let show = await api.show(slug).catch(() => null);
  if (!show) {
    // Offline: if the API is unreachable but the show is downloaded, render from it.
    const saved = await getSavedShow(slug).catch(() => null);
    if (saved) show = savedToDetail(saved);
  }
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
  const playable: { idx: string | number }[] = show.parts.length
    ? show.parts.filter((p) => p.audio?.streamable && p.audio.streamUrl).map((p) => ({ idx: p.idx }))
    : single ? [{ idx: "single" }] : [];
  const nQueue = nParts || (favData.streamable ? 1 : 0);

  const t = splitTitle(show.title);
  const length = formatLength(show.parts.length ? show.durationSec : (single?.durationSec ?? show.durationSec));
  // "Český rozhlas" as the author says nothing, and the byline may already name the person.
  const people = show.people.map((p) => p.name).filter((n) => n !== "Český rozhlas" && n !== t.by);
  const facts = [
    show.showName && `<a href="/programme/${encodeURIComponent(show.showName)}">${esc(show.showName)}</a>`,
    formatDate(show.publishedAt),
    show.parts.length ? countParts(show.parts.length) : "",
    length,
  ].filter(Boolean);

  const main = gated ? mujRozhlasLink(show.title) : playable.length ? mainPlayBtn(show, playable) : "";
  const note = gated
    ? "Tady pořad přehrát nejde, poslechnete si ho na mujRozhlas."
    : playable.length ? "" : "Audio se zpracovává, zkuste to později.";
  const actions =
    (nQueue && !gated ? queueAddBtn(show, { hint: queueHint(nQueue), cls: "action", label: "Do fronty" }) : "") +
    favBtn(favData, { cls: "action", label: "Oblíbené" }) +
    // filled by offline-ui.ts
    (nQueue && !gated ? `<div class="offline" data-slug="${attr(show.slug)}"></div>` : "");

  // The transcript is licence-gated (left out when locked); the share row is not, it shares
  // the show's link.
  const hasTranscript = show.parts.some((p) => p.audio?.hasTranscript) || show.audio.some((a) => a.hasTranscript);
  const desc = stripHtml(show.description);

  return {
    title: show.title,
    html: `
      <article class="show">
        <div class="show__hero" data-artwork="${attr(show.artworkUrl ?? "")}">
          ${cover(show.artworkUrl, "show__cover", "first")}
          <div class="show__facts">${facts.map((f) => `<span>${f}</span>`).join("")}</div>
          <div class="show__head">
            <h1>${t.by ? `<span class="show__by">${esc(t.by)}<span class="vh">: </span></span>` : ""}${esc(t.name)}</h1>
            ${t.sub ? `<p class="show__sub">${esc(t.sub)}</p>` : ""}
          </div>
          <div class="show__tools">${main}<div class="actions">${actions}</div>${note ? `<p class="show__note">${note}</p>` : ""}${shareRow(show.slug)}</div>
        </div>
        <div class="show__body">
          ${desc || people.length ? `<div class="show__desc">${desc ? `<p>${esc(desc)}</p>` : ""}${people.length ? `<p class="muted">Autor: ${esc(people.join(", "))}</p>` : ""}</div>` : ""}
          ${show.parts.length ? `<div><h2>${countParts(show.parts.length)}</h2><ol class="parts">${show.parts.map((p) => partRow(show, p)).join("")}</ol></div>` : ""}
          ${hasTranscript && !gated ? `<div class="transcript"><button class="btn transcript-toggle" type="button" data-slug="${attr(show.slug)}" aria-expanded="false">${icon("transcript", "icon--s")}<span>Zobrazit přepis</span></button><div class="transcript-body" hidden></div></div>` : ""}
          ${techDetails(show)}
        </div>
      </article>
      <section class="similar" id="similar-mount" data-slug="${attr(show.slug)}" aria-busy="true">
        <h2>Podobné pořady</h2>
        <div class="show-grid" id="similar-grid">${skeletonCards(6)}</div>
      </section>`,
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

/** Placeholder cards shown while "Podobné pořady" loads (it can take several seconds). */
function skeletonCards(n: number): string {
  return Array.from(
    { length: n },
    () =>
      `<div class="show-card" aria-hidden="true"><div class="show-card__art"><div class="cover skel"></div></div>` +
      `<div class="show-card__text"><div class="skel skel--line"></div><div class="skel skel--line skel--short"></div></div></div>`,
  ).join("");
}

/**
 * Lazily fill the "Podobné pořady" list below a show detail. Called after the router paints;
 * fetches the cached /similar endpoint and drops the section when it returns nothing. Purely
 * additive — any failure leaves the detail untouched. Guards against the user navigating away
 * mid-fetch.
 */
export async function loadSimilar(): Promise<void> {
  const mount = document.getElementById("similar-mount");
  const slug = mount?.dataset.slug;
  if (!mount || !slug) return;
  let items: ShowListItem[] = [];
  try {
    items = await api.similar(slug, 8);
  } catch {
    mount.hidden = true; // additive — never break the detail view
    return;
  }
  // Bail if the view changed under us (different show, or navigated away).
  const live = document.getElementById("similar-mount");
  if (!live || live.dataset.slug !== slug) return;
  live.removeAttribute("aria-busy");
  const grid = live.querySelector<HTMLElement>("#similar-grid");
  if (!items.length || !grid) {
    live.hidden = true; // nothing similar → drop the section (and its skeletons)
    return;
  }
  grid.innerHTML = items.map((s) => showCard(s)).join("");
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
      `<section class="auth"><h1>${title}</h1><form id="auth-form" autocomplete="off"><label for="auth-pw">Heslo</label>` +
      `<span class="field"><input type="password" id="auth-pw" name="password" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="auth-err" /></span>` +
      `<p class="auth-err" id="auth-err" role="alert" hidden>Heslo nesouhlasí, zkuste to znovu.</p>` +
      `<button class="btn btn--l btn--strong" type="submit">Odemknout</button></form></section>`,
  };
}
