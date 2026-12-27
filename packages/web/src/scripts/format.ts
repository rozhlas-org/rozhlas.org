// Formatting + escaping helpers. Ported from packages/api/src/views/ui.tsx.
// Everything that ends up in innerHTML must go through esc() — show titles,
// descriptions, people and programme names are untrusted third-party content.

export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Safe value for an attribute that is itself inside a URL/encoded context. */
export function attr(s: unknown): string {
  return esc(s);
}

/** "a · b · c" from the parts that exist; the dot stays with the word before it. As text: spoken()
 *  puts it in the page. */
export function dots(parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join("\u00a0· ");
}

export function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return "";
  sec = Math.floor(sec); // positions are floats (audio.currentTime) — keep mm:ss clean
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

/** Strip HTML tags to plain text (descriptions are untrusted third-party HTML). */
export function stripHtml(s?: string | null): string {
  if (!s) return "";
  return s
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Numbers and dates are put together by hand. toLocaleString("cs-CZ") builds a new formatter on
// every call, and on a phone that took longer than drawing the list the texts are for.

/** 32454 → "32 454" */
export function formatCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+$)/g, "\u00a0");
}

export const MONTHS = "ledna února března dubna května června července srpna září října listopadu prosince".split(" ");

/** "3. srpna 2026" */
export function formatDate(d?: string | number | null): string {
  if (!d) return "";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getDate()}. ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** Time of day: "6:05" */
export function formatTime(at: number): string {
  const date = new Date(at);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** A search excerpt from the API, fitted to a few lines of text: the first match moves near the
 *  start, and a match covers the whole word, not just the stem the search used. The API sends
 *  escaped text with <mark>s; anything with other tags in it gets escaped here. */
export function excerpt(html: string, lead = 40): string {
  if (/<(?!\/?mark>)/.test(html)) return esc(html);
  const s = html.replace(/<\/mark>([\p{L}\p{N}]+)/gu, "$1</mark>");
  const at = s.indexOf("<mark>");
  // "…" at the start: the API cut there, usually in the middle of a word
  const from = at > lead + 20 ? at - lead : s.startsWith("…") ? 0 : -1;
  return from < 0 ? s : `… ${s.slice(s.indexOf(" ", from) + 1)}`;
}

/** Czech plural: plural(3, "díl", "díly", "dílů") → "díly". */
export function plural(n: number, one: string, few: string, many: string): string {
  return n === 1 ? one : n >= 2 && n <= 4 ? few : many;
}

/** "32 454 pořadů" — grouped digits plus the right plural, never broken over a line. */
export function countOf(n: number, one: string, few: string, many: string): string {
  return `${formatCount(n)}\u00a0${plural(n, one, few, many)}`;
}

/** What kind of file a recording is. By its codec: some are called .mp3 at the source and aren't. */
export const fileType = (codec?: string | null): string => ({ aac: "m4a", mp2: "mp2", pcm_s16le: "wav" })[codec ?? ""] ?? "mp3";

export const countShows = (n: number): string => countOf(n, "pořad", "pořady", "pořadů");
export const countParts = (n: number): string => countOf(n, "díl", "díly", "dílů");

/** Length in words for lists: "1 h 52 min". Playback positions keep the clock form (formatDuration). */
export function formatLength(sec?: number | null): string {
  if (!sec || sec <= 0) return "";
  const min = Math.round(sec / 60);
  if (min < 1) return `${Math.round(sec)}\u00a0s`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return [h ? `${h}\u00a0h` : "", rest ? `${rest}\u00a0min` : ""].filter(Boolean).join("\u00a0");
}

/** Short day for lists: "Dnes", "Včera", "22. 12.", and the year only when it isn't this one. */
export function formatDay(d?: string | null, now = new Date()): string {
  if (!d) return "";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "";
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= midnight && date.getTime() < midnight + 86_400_000) return "Dnes";
  if (date.getTime() < midnight && date.getTime() >= midnight - 86_400_000) return "Včera";
  const year = date.getFullYear() === now.getFullYear() ? "" : `\u00a0${date.getFullYear()}`;
  return `${date.getDate()}.\u00a0${date.getMonth() + 1}.${year}`;
}

// ---- titles ----
// Czech Radio packs a whole sentence into a title: "Paula Hawkins: Dívka ve vlaku. Krimi
// thriller čtou…". Split it so the work can be set large, with the author above and the rest
// below. Nothing is dropped: by + name + sub is the full title.

export interface TitleParts {
  /** Author, or a label such as "770. schůzka"; "" when there is none. */
  by: string;
  name: string;
  sub: string;
}

// Lower-case words that belong inside a name ("Johann Wolfgang von Goethe", "Voskovec a Werich").
const NAME_WORDS = new Set("a i & von van de da di du del della la le el der den af ze z st. ml.".split(" "));
// A full stop after these doesn't end a sentence.
const ABBREVIATIONS = new Set("sv st ml dr mudr judr phdr rndr thdr paeddr ing mgr bc prof doc arch gen plk kpt npor např tzv tzn atd aj ap mj čs č str vyd nar zem roč hud kap vl".split(" "));

/** Does the part before a colon read as a byline — a name, one word, or "770. schůzka"? */
function isByline(head: string): boolean {
  if (/^\d+\. \p{Ll}+$/u.test(head)) return true;
  const words = head.replace(/,/g, "").split(" ");
  return words.length <= 9 && /^\p{Lu}/u.test(head) && words.every((w) => /^\p{Lu}/u.test(w) || NAME_WORDS.has(w));
}

/** Index just past the first sentence of `s`, or -1. Skips initials, abbreviations and ordinals. */
function sentenceEnd(s: string): number {
  for (const m of s.matchAll(/([.!?…]+[“”"'»)]*) (?=[\p{Lu}\d„“"'«(])/gu)) {
    const end = m.index + m[1]!.length;
    if (m[1] !== ".") return end;
    const before = s.slice(0, m.index).split(" ");
    const word = before.at(-1)!.replace(/^[„“"'(]+/u, "");
    if (ABBREVIATIONS.has(word.toLowerCase()) || /^\d{1,2}$/.test(word)) continue;
    // "T. G. Masaryk" is an initial, "Tichá noc I. O tichu" a numeral after a word.
    if (word.length === 1 && !(/[IVX]/.test(word) && before.length > 1 && /\p{Ll}$/u.test(before.at(-2)!))) continue;
    return end;
  }
  return -1;
}

export function splitTitle(title: string): TitleParts {
  let rest = title.trim();
  let by = "";
  const colon = rest.indexOf(": ");
  const head = rest.slice(0, colon);
  if (colon > 1 && colon <= 70 && isByline(head) && sentenceEnd(`${head} X`) < 0) {
    by = head;
    rest = rest.slice(colon + 2).trim();
  }
  const cuts: [number, number][] = []; // [end of the name, start of the rest]
  const stop = sentenceEnd(rest);
  if (stop > 0) cuts.push([stop, stop + 1]);
  const semi = rest.indexOf("; ");
  if (semi > 0) cuts.push([semi, semi + 2]);
  const dash = rest.search(/(?<!\d) [–-] (?=\S+ \S+ \S+)/);
  if (dash > 0) cuts.push([dash, dash + 3]);
  const inner = by ? -1 : rest.indexOf(": ");
  if (inner > 0) cuts.push([inner, inner + 2]);
  cuts.sort((a, b) => a[0] - b[0]);
  const cut = cuts[0];
  const name = (cut ? rest.slice(0, cut[0]) : rest).trim();
  const sub = cut ? rest.slice(cut[1]).trim() : "";
  if (name.length < 3) return { by: "", name: title.trim(), sub: "" };
  return { by, name: name.replace(/(?<![.\s]\p{Lu}|\.)\.$/u, ""), sub };
}

/** The name of a show inside its link. The full title is there for a mouse; without role="none"
 *  a screen reader in Chromium would read that as well. */
export const titleHtml = (title: string): string => `<span role="none" title="${attr(title)}">${esc(splitTitle(title).name)}</span>`;

/** A díl's own title, or "" when it only repeats the show's (then "3. díl" says more). */
export function ownPartTitle(showTitle: string, partTitle: string | null | undefined): string {
  const t = (partTitle ?? "").trim();
  const bare = (s: string) => s.replace(/\s*\(?\d+\s*\/\s*\d+\)?\.?$/, "").replace(/&/g, "a").replace(/[\s.]+$/, "").toLowerCase();
  if (!t || /^\d+\. díl$/i.test(t)) return "";
  return bare(showTitle).startsWith(bare(t)) ? "" : t;
}
