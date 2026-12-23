import type { MediaSource, ScrapedShow } from "@rozhlas/scrapers";

const CONCURRENCY = 8;
const TIMEOUT_MS = 10_000;

/** Only a definite "not there" counts — a timeout or a blocked HEAD is acquire-audio's to retry. */
async function isGone(url: string, fetchFn: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchFn(url, { method: "HEAD", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.status === 404 || res.status === 410;
  } catch {
    return false;
  }
}

/**
 * Leave out díly and shows whose audio the source no longer has: the API keeps listing old
 * episodes long after their files are deleted, and they would show up as unplayable rows.
 * Only audio we don't store yet is checked. A file that appears later is picked up by the
 * next crawl.
 */
export async function dropDeadMedia(
  scraped: ScrapedShow[],
  known: Set<string>,
  fetchFn: typeof fetch,
): Promise<{ shows: ScrapedShow[]; dropped: number }> {
  const medias = scraped.flatMap((s) => [s.media, ...(s.parts ?? []).map((p) => p.media)]);
  const todo = [...new Set(medias.filter((m): m is MediaSource => !!m && !known.has(m.url)).map((m) => m.url))];
  const dead = new Set<string>();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let url = todo.pop(); url; url = todo.pop()) if (await isGone(url, fetchFn)) dead.add(url);
    }),
  );
  if (!dead.size) return { shows: scraped, dropped: 0 };

  const shows = scraped.flatMap((s) => {
    if (s.media && dead.has(s.media.url)) return [];
    const parts = s.parts?.filter((p) => !dead.has(p.media.url));
    if (!parts || parts.length === s.parts!.length) return [s];
    return parts.length ? [{ ...s, parts }] : [];
  });
  return { shows, dropped: dead.size };
}
