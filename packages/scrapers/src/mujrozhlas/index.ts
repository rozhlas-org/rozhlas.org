import { cleanDescription } from "@rozhlas/core/util";
import type { Scraper, ScrapeCtx, ScrapedShow, ScrapedPart, MediaSource } from "../types.ts";
import { iterateEpisodes, serialRecord, type ApiEpisode, type SerialRecord } from "./api.ts";
import { enumerateShows, type HubConfig } from "./hub.ts";

// API-based station source: fetches a show's episodes from the mujRozhlas JSON:API
// and groups them by `serial` into the same multi-part ScrapedShow shape the HTML
// crawler produced. sourceId is the stable serial/episode UUID (see the plan: the
// API doesn't expose the legacy node-id, so all API sources share the UUID namespace
// and cross-source dedup/mirror-skip works natively).

export interface ApiShowRef {
  uuid: string;
  /** Programme name (umbrella show), used as ScrapedShow.showName for browse filters. */
  name: string;
}
export interface ApiScraperConfig {
  key: string;
  title: string;
  schedule?: string;
  /** Auto-transcribe this source's audio? Default true; false skips transcription. */
  transcribe?: boolean;
  /** Explicit show UUIDs (single-programme sources like pohadka/wave). */
  shows?: ApiShowRef[];
  /** Or a category hub to enumerate show UUIDs from (cetba/junior). */
  hub?: HubConfig;
}

/** Episode duration from since/till (the API leaves `duration` null). */
function episodeDuration(ep: ApiEpisode): number | undefined {
  const { since, till } = ep.attributes;
  if (!since || !till) return undefined;
  const s = new Date(since).getTime();
  const t = new Date(till).getTime();
  if (Number.isNaN(s) || Number.isNaN(t) || t <= s) return undefined;
  return Math.round((t - s) / 1000);
}

/** Pick a playable manifest from an episode's audioLinks (prefer DASH, like the HTML path). */
function episodeMedia(ep: ApiEpisode): MediaSource | undefined {
  const links = ep.attributes.audioLinks ?? [];
  const dash = links.find((l) => l.url && /manifest\.mpd/i.test(l.url));
  const hls = links.find((l) => l.url && /\.m3u8/i.test(l.url));
  const pick = dash ?? hls ?? links.find((l) => l.url);
  if (!pick?.url) return undefined;
  return { kind: dash ? "dash" : hls ? "hls" : "file", url: pick.url };
}

export interface SerialAcc {
  sourceId: string;
  showName: string;
  title?: string; // the serial's own title, when the API links it
  totalParts?: number; // how many díly the API says it has
  own?: SerialRecord; // undefined when it couldn't be read
  episodes: { part: ScrapedPart; description?: string; artworkUrl?: string; artworkAuthors?: string | null }[];
}

/** Numbered díly in order, then unnumbered ones by air date. */
function byPosition(a: ScrapedPart, b: ScrapedPart): number {
  const idx = (a.idx ?? Infinity) - (b.idx ?? Infinity);
  return idx || (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0); // Infinity − Infinity = NaN → by date
}

/** One díl of a serial, or null when it has nothing playable (yet). */
function serialEpisode(ep: ApiEpisode): SerialAcc["episodes"][number] | null {
  const media = episodeMedia(ep);
  if (!media) return null;
  const a = ep.attributes;
  const since = a.since ? new Date(a.since) : undefined;
  return {
    part: {
      idx: Number(a.part) || undefined,
      title: a.title,
      durationSec: episodeDuration(ep),
      publishedAt: since && !Number.isNaN(since.getTime()) ? since : undefined,
      media,
    },
    description: a.description,
    artworkUrl: a.asset?.url,
    artworkAuthors: a.artworkAuthors,
  };
}

/** Add the díly of `all` that `g` lacks. A rerun shares its díl's number, so numbered díly
 *  match by number and the rest by their audio. */
export function addMissingParts(g: SerialAcc, all: ApiEpisode[]): number {
  const key = (p: ScrapedPart) => p.idx ?? p.media.url;
  const have = new Set(g.episodes.map((e) => key(e.part)));
  let added = 0;
  for (const ep of all) {
    const e = serialEpisode(ep);
    if (!e || have.has(key(e.part))) continue;
    have.add(key(e.part));
    g.episodes.push(e);
    added++;
  }
  return added;
}

/** The one that says more: usually the serial's own with the credits, but a díl's can be the better one. */
export function longerDescription(a: string, b: string): string {
  return cleanDescription(b).length > cleanDescription(a).length ? b : a;
}

const NAME = /^\p{Lu}[\p{L}.'’´-]*(?: (?:(?:da|de|der|la|van|von|ze?) )*\p{Lu}[\p{L}.'’´-]*)*$/u;

/** The names in the source's field for authors. It's typed by hand: "Petr Pýcha − Jaroslav Rudiš",
 *  "Šanda Michal (1965)", "Kosmas /  Kosmova kronika česká", "anonym". */
const authorNames = (field?: string | null): string[] =>
  (field ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(\p{L}+) (\p{L}+) (?:PhDr\.|\(\d{4}\))$/u, "$2 $1")
    .split(/ ?[,;/()] ?| [-−–] | a /)
    .filter((name) => NAME.test(name))
    .map((name) => (name === "Mikulášek Oldřich" ? "Oldřich Mikulášek" : name));

/** Who wrote the work, "Petr Pýcha, Jaroslav Rudiš". Of a serial and its díly the serial can have it
 *  wrong, so without a name in common the díly are right. */
export function workAuthors(own?: string | null, parts: (string | null | undefined)[] = []): string | undefined {
  const whole = authorNames(own);
  const theirs = parts.flatMap((p) => authorNames(p));
  const agreed = !theirs.length || whole.some((name) => theirs.includes(name)) ? whole : theirs;
  return [...new Set(agreed)].join(", ") || undefined;
}

/** Fold a serial's episodes into one multi-part show; serial-level fields come from the
 *  earliest díl that has them. */
export function serialToShow(g: SerialAcc): ScrapedShow {
  const eps = g.episodes.sort((a, b) => byPosition(a.part, b.part));
  const parts = eps.map((e) => e.part);
  const aired = parts.map((p) => p.publishedAt).filter((d): d is Date => !!d);
  return {
    sourceId: g.sourceId,
    title: g.title ?? parts[0]?.title ?? "(untitled)",
    description: longerDescription(g.own?.description ?? "", eps.find((e) => e.description)?.description ?? ""),
    workAuthors: workAuthors(g.own?.artworkAuthors, eps.map((e) => e.artworkAuthors)),
    showName: g.showName,
    publishedAt: aired.length ? new Date(Math.max(...aired.map(Number))) : undefined,
    durationSec: parts.reduce((n, p) => n + (p.durationSec ?? 0), 0) || undefined,
    artworkUrl: eps.find((e) => e.artworkUrl)?.artworkUrl,
    parts,
    partial: parts[0]?.idx !== 1 || !g.own,
    raw: { serial: g.sourceId, parts: parts.length },
  };
}

export function makeApiScraper(cfg: ApiScraperConfig): Scraper {
  return {
    key: cfg.key,
    title: cfg.title,
    schedule: cfg.schedule,
    transcribe: cfg.transcribe,

    async discover(ctx: ScrapeCtx): Promise<ScrapedShow[]> {
      const limit = ctx.limit ?? 50_000; // effectively "all" (watchdog/budget still bound a run)
      // Combine explicitly-listed shows with any hub-enumerated ones (a hub source can
      // also pin specific umbrella shows the hub crawl doesn't reach), deduped by uuid.
      const serials = new Map<string, SerialAcc>();
      const standalone: ScrapedShow[] = [];
      let fetched = 0;
      let episodes = 0;
      const beat = () =>
        ctx.onProgress?.({ found: serials.size + standalone.length, fetched });

      const processShow = async (show: ApiShowRef): Promise<void> => {
        try {
          for await (const ep of iterateEpisodes(
            ctx,
            { type: "shows", uuid: show.uuid },
            () => {
              fetched++;
              beat();
            },
            ctx.since, // incremental: stop past the recent window (undefined = full crawl)
          )) {
            const media = episodeMedia(ep);
            if (!media) continue;
            episodes++;
            const a = ep.attributes;
            const since = a.since ? new Date(a.since) : undefined;
            const pub = since && !Number.isNaN(since.getTime()) ? since : undefined;
            const dur = episodeDuration(ep);
            const serialId = ep.relationships?.serial?.data?.id;

            if (serialId) {
              let g = serials.get(serialId);
              if (!g) {
                g = { sourceId: serialId, showName: show.name, episodes: [] };
                serials.set(serialId, g);
              }
              g.title ??= a.mirroredSerial?.title;
              g.totalParts ??= a.mirroredSerial?.totalParts;
              g.episodes.push(serialEpisode(ep)!);
            } else {
              standalone.push({
                sourceId: ep.id,
                title: a.title ?? "(untitled)",
                description: a.description,
                workAuthors: workAuthors(a.artworkAuthors),
                showName: show.name,
                publishedAt: pub,
                durationSec: dur,
                artworkUrl: a.asset?.url,
                media,
                raw: { showUuid: show.uuid, episode: ep.id },
              });
            }
          }
        } catch (err) {
          if (ctx.signal?.aborted) return;
          ctx.log.warn("episodes fetch failed", { show: show.uuid, err: String(err) });
        }
        ctx.log.info("show done", { show: show.name, serials: serials.size, episodes });
      };

      const seen = new Set<string>();
      // Explicit shows first — the user's named programmes must land regardless of the
      // slow, best-effort hub crawl that follows (which the watchdog may truncate).
      for (const show of cfg.shows ?? []) {
        if (ctx.signal?.aborted) break;
        seen.add(show.uuid);
        await processShow(show);
      }
      if (cfg.hub && !ctx.signal?.aborted) {
        // Hub shows are resolved by an expensive crawl (hundreds of show-page fetches).
        // Cache that set and reuse it every run; re-enumerate only on first run (empty
        // cache) or an explicit refresh. The cheap per-show episode fetch still runs each
        // time. Without a cache (tests/non-worker) it's the original always-enumerate path.
        let hubShows: ApiShowRef[];
        if (ctx.hubCache) {
          const cached = await ctx.hubCache.get();
          const stale = ctx.refreshHub === true || cached.length === 0;
          if (stale) {
            const res = await enumerateShows(ctx, cfg.hub);
            hubShows = res.shows;
            // Only overwrite the cache with a COMPLETE crawl — a watchdog-abort or a
            // fetch-cap truncation must not replace a good set with a partial one.
            if (res.complete && res.shows.length > 0) await ctx.hubCache.save(res.shows);
            else if (!res.complete)
              ctx.log.warn("hub crawl incomplete — kept cached set", { fresh: res.shows.length, cached: cached.length });
            // If incomplete but we had a cache, prefer the cache for this run.
            if (!res.complete && cached.length > 0) hubShows = cached;
          } else {
            hubShows = cached;
            ctx.log.info("hub cache hit", { shows: hubShows.length });
          }
        } else {
          hubShows = (await enumerateShows(ctx, cfg.hub)).shows;
        }
        for (const show of hubShows) {
          if (ctx.signal?.aborted) break;
          if (seen.has(show.uuid)) continue;
          seen.add(show.uuid);
          await processShow(show);
        }
      }

      for (const g of serials.values()) {
        if (ctx.signal?.aborted) break;
        try {
          g.own = await serialRecord(ctx, g.sourceId);
          fetched++;
          beat();
        } catch (err) {
          if (ctx.signal?.aborted) break;
          ctx.log.warn("serial record failed", { serial: g.sourceId, err: String(err) });
        }
        // A díl can be published days after its air date (Klíma's Sternenhoch: díl 13 is dated
        // five days before the rest), i.e. already outside the incremental window — so read the
        // whole serial whenever this run saw fewer díly than it has.
        const seenParts = new Set(g.episodes.map((e) => e.part.idx ?? e.part.media.url)).size;
        if (seenParts >= (g.totalParts ?? Infinity)) continue;
        try {
          const all: ApiEpisode[] = [];
          for await (const ep of iterateEpisodes(ctx, { type: "serials", uuid: g.sourceId }, () => {
            fetched++;
            beat();
          })) {
            all.push(ep);
          }
          episodes += addMissingParts(g, all);
        } catch (err) {
          if (ctx.signal?.aborted) break;
          ctx.log.warn("serial fetch failed", { serial: g.sourceId, err: String(err) });
        }
      }

      const out: ScrapedShow[] = [
        ...[...serials.values()].map(serialToShow),
        ...standalone,
      ];
      ctx.log.info("crawl done", { found: out.length, fetched, episodes });
      return out.slice(0, limit);
    },
  };
}
