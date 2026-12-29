// Typed client for the rozhlas.org JSON API. Mirrors the shapes returned by
// packages/api (queries.ts / omnisearch.ts). All calls are client-side.

import { online, within } from "./connection.ts";

export const API_BASE = (import.meta.env.PUBLIC_API_BASE ?? "https://api.rozhlas.org").replace(/\/$/, "");

export type SortKey = "added" | "plays";
/** How far back the most played are counted. */
export type Period = "24h" | "7d" | "30d" | "all";

export interface ShowListItem {
  slug: string;
  title: string;
  showName: string | null;
  source: string;
  publishedAt: string | null;
  durationSec: number | null;
  artworkUrl: string | null;
  streamable: boolean;
  /** Count of parts (díly) with streamable audio; 0 for single-audio shows. */
  streamablePartCount: number;
  streamUrl: string | null;
  plays: number;
  /** Plays in the period, in a list of the most played. */
  periodPlays?: number;
  displays: number;
  /** Highlighted description snippet (universal search keyword matches; safe HTML). */
  snippet?: string;
  /** Universal search: a timestamped spoken-content match (deep-links into playback). */
  transcriptHit?: { startSec: number; partIdx: number | null; snippet: string };
  /** Selection item that is a specific díl (not the whole show): play/queue that díl. */
  partIdx?: number | null;
  partTitle?: string | null;
}

/** A list the operator put together. */
export interface Selection {
  slug: string;
  title: string;
  description: string | null;
  /** Its own picture, if it was given one. */
  thumbnailUrl: string | null;
  itemCount: number;
  /** The first few on the home page, all of them on its own page. */
  items: ShowListItem[];
}

export interface CategoryGroup {
  slug: string;
  title: string;
  description: string | null;
  thumbnailUrl: string | null;
  showCount: number;
}
export interface CategoryGroupDetail extends ListResult {
  slug: string;
  title: string;
  description: string | null;
  thumbnailUrl: string | null;
  programmes: string[];
}

export interface ListResult {
  items: ShowListItem[];
  total: number;
  /** How many of them were played in the period; in a list of the most played. */
  played?: number;
  page: number;
  pageSize: number;
}

/** A recommended show card ("Co k poslechu"): the show card + editorial note. */
export interface RecommendationItem extends ShowListItem {
  recId: number;
  description: string | null;
}
export interface RecommendationResult {
  items: RecommendationItem[];
  total: number;
  page: number;
  pageSize: number;
}

export type Role = "author" | "performer" | "director";
export interface Person {
  slug: string;
  name: string;
  /** How many shows they have here. */
  count: number;
}
export interface ListedPerson extends Person {
  surname: string;
  /** What the surname is listed under: "C", "Č", "Ch"… */
  letter: string;
}
/** A page of somebody's shows: in one role, or in any when `role` is null. */
export interface PersonDetail extends ListResult, Person {
  roles: { role: Role; count: number }[];
  role: Role | null;
}

/** Who made a show. */
export interface Credits {
  /** The description without the credits at its end, and those line by line. */
  about: string;
  lines: { label: string; text: string }[];
  /** Whose name is a link, as it stands in the texts. `more`: the author of other shows as well;
   *  downloads from before 2026-12-29 don't say it and have only such authors. */
  people: { name: string; slug: string; role: Role; more?: boolean }[];
}

/** Where to go from a show: others by its authors, then what is like it. */
export interface Related {
  authors: (Person & { items: ShowListItem[] })[];
  similar: ShowListItem[];
}

export interface AudioFile {
  container: string | null;
  codec: string | null;
  durationSec: number | null;
  sizeBytes: number | null;
  streamable: boolean;
  cid: string | null;
  streamUrl: string | null;
  hasTranscript: boolean;
}

export interface ShowTranscriptPart {
  partIdx: number | null;
  lang: string | null;
  text: string;
  segments: { start: number; end: number; text: string }[];
}

export interface ShowPart {
  idx: number;
  title: string | null;
  durationSec: number | null;
  publishedAt?: string | null; // this díl's air date (absent offline / for un-rescraped parts)
  audio: AudioFile | null;
}

export interface ShowDetail {
  slug: string;
  title: string;
  description: string | null;
  showName: string | null;
  source: string;
  publishedAt: string | null;
  durationSec: number | null;
  artworkUrl: string | null;
  plays: number;
  displays: number;
  credits?: Credits; // shows downloaded before 2026-12-26 don't have it
  categories: { key: string; title: string }[];
  // Serialized shows (četba) have parts (one audio per díl); podcasts use `audio`.
  parts: ShowPart[];
  audio: AudioFile[];
}

export interface Programme {
  programme: string | null;
  count: number;
}

export interface Intent {
  searchText: string;
  themes: string[];
  provider: string;
}

export interface OmniResult {
  intent: Intent;
  /** Whom the query names; on the first page. */
  people?: Person[];
  items: ShowListItem[];
  total: number; // diversified result count across all pages
  hasMore: boolean; // another page exists after this offset
  vectorHits: number;
  ftsHits: number;
}

export interface TranscriptHit {
  startSec: number;
  endSec: number;
  snippet: string;
  partIdx: number | null; // which díl (null = single-audio show)
}
export interface TranscriptSearchResult {
  items: { show: ShowListItem; hits: TranscriptHit[] }[];
  vectorHits: number;
  ftsHits: number;
}

declare global {
  interface Window {
    /** Requests the inline script in Base.astro started before this bundle loaded, by URL. */
    earlyFetches?: Record<string, Promise<Response>>;
  }
}

/** The API says there is no such thing. Any other error means that it can't be reached. */
export class NotFound extends Error {}
/** For catch(): what doesn't exist is null, a failure stays a failure. */
export function orNull(err: unknown): null {
  if (err instanceof NotFound) return null;
  throw err;
}

// A weak signal can keep a request waiting for minutes, and the page with it. Without any, only what
// the browser remembers can come, and that comes at once.
const answerMs = (): number => (online() ? 12_000 : 2000);
const BODY_MS = 30_000;

async function getJSON<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T> {
  const url = new URL(API_BASE + path);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "" && v !== null) url.searchParams.set(k, String(v));
    }
  }
  const early = window.earlyFetches?.[url.href];
  delete window.earlyFetches?.[url.href]; // a response body can be read only once
  const res = await within(answerMs(), early ?? fetch(url));
  if (res.status === 404) throw new NotFound(path);
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return within(BODY_MS, res.json() as Promise<T>);
}

/** Fire-and-forget stat beacon (POST). Never throws — analytics must not break UX. */
function beacon(path: string): void {
  try {
    fetch(API_BASE + path, { method: "POST", keepalive: true }).catch(() => {});
  } catch {
    /* ignore */
  }
}

export const api = {
  shows: (p: { q?: string; programme?: string; source?: string; sort?: SortKey; period?: Period; page?: number }) =>
    getJSON<ListResult>("/api/shows", p),
  show: (slug: string) => getJSON<ShowDetail>(`/api/shows/${encodeURIComponent(slug)}`),
  showTranscript: (slug: string) =>
    getJSON<{ parts: ShowTranscriptPart[] }>(`/api/shows/${encodeURIComponent(slug)}/transcript`),
  related: (slug: string) => getJSON<Related>(`/api/shows/${encodeURIComponent(slug)}/related`),
  people: (role: Role) => getJSON<ListedPerson[]>("/api/people", { role }),
  person: (slug: string, p: { role?: string; page?: number }) =>
    getJSON<PersonDetail>(`/api/people/${encodeURIComponent(slug)}`, p),
  omnisearch: (q: string, offset = 0) =>
    getJSON<OmniResult>("/api/omnisearch", offset ? { q, offset } : { q }),
  transcriptSearch: (q: string, programme?: string) =>
    getJSON<TranscriptSearchResult>("/api/transcript-search", { q, programme }),
  programmes: () => getJSON<Programme[]>("/api/programmes"),
  selections: () => getJSON<Selection[]>("/api/selections"),
  selection: (slug: string) => getJSON<Selection>(`/api/selections/${encodeURIComponent(slug)}`),
  categoryGroups: () => getJSON<CategoryGroup[]>("/api/category-groups"),
  categoryGroup: (slug: string, page?: number) =>
    getJSON<CategoryGroupDetail>(`/api/category-groups/${encodeURIComponent(slug)}`, { page }),
  recommendations: (p: { limit?: number; page?: number }) =>
    getJSON<RecommendationResult>("/api/recommendations", p),
  recordPlay: (slug: string) => beacon(`/api/shows/${encodeURIComponent(slug)}/play`),
  recordDisplay: (slug: string) => beacon(`/api/shows/${encodeURIComponent(slug)}/display`),
};
