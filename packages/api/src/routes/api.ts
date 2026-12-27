import { Hono } from "hono";
import {
  listShows,
  getShowBySlug,
  getShowTranscripts,
  listProgrammes,
  listSources,
  incrementPlays,
  incrementDisplays,
  showIdBySlug,
  similarShows,
  listPublishedSelections,
  getPublishedSelection,
  listRecommendations,
  listPublishedCategoryGroups,
  getPublishedCategoryGroup,
  sitemapUrls,
  type Period,
  type SortKey,
} from "../queries.ts";
import { getPerson, linkedSlugs, listPeople, relatedShows, ROLES, showCredits } from "../people.ts";
import { omnisearch } from "../omnisearch.ts";
import { transcriptSearch } from "../transcript-search.ts";
import { showFile } from "../show-file.ts";

const SORTS = new Set<SortKey>(["added", "plays"]);
const PERIODS = new Set<Period>(["24h", "7d", "30d", "all"]);

// The catalogue changes a few times a day: the browser may reuse a response for a minute, and
// show an older one while it refetches — so going back to a list or a show is instant.
const CATALOGUE_CACHE = "public, max-age=60, stale-while-revalidate=600";

export const apiRoutes = new Hono();

apiRoutes.get("/", (c) =>
  c.json({
    name: "rozhlas.org API",
    endpoints: [
      "/api/shows?q=&programme=&source=&sort=added|plays&period=24h|7d|30d|all&page=",
      "/api/shows/:slug",
      "/api/shows/:slug/file",
      "/api/shows/:slug/related",
      "/api/people?role=author|performer|director",
      "/api/people/:slug?role=&page=",
      "/api/search?q=",
      "/api/omnisearch?q=",
      "/api/programmes",
      "/api/sources",
    ],
  }),
);

apiRoutes.get("/omnisearch", async (c) => {
  const q = c.req.query("q") ?? "";
  if (!q.trim()) return c.json({ error: "missing q" }, 400);
  const offset = Math.max(0, Number(c.req.query("offset")) || 0); // "load more" paging
  return c.json(await omnisearch(q, { offset }));
});

// Search inside transcripts → shows + timestamped snippets (optional ?programme=).
apiRoutes.get("/transcript-search", async (c) => {
  const q = c.req.query("q") ?? "";
  if (!q.trim()) return c.json({ error: "missing q" }, 400);
  const programme = c.req.query("programme") || undefined;
  return c.json(await transcriptSearch(q, { programme }));
});

apiRoutes.get("/shows", async (c) => {
  const { q, programme, source, sort, period, page, pageSize } = c.req.query();
  const result = await listShows({
    q,
    programme,
    source,
    sort: SORTS.has(sort as SortKey) ? (sort as SortKey) : undefined,
    period: PERIODS.has(period as Period) ? (period as Period) : undefined,
    page: page ? Number(page) : undefined,
    pageSize: pageSize ? Number(pageSize) : undefined,
  });
  c.header("Cache-Control", CATALOGUE_CACHE);
  return c.json(result);
});

apiRoutes.get("/shows/:slug", async (c) => {
  const show = await getShowBySlug(c.req.param("slug"));
  if (!show) return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", CATALOGUE_CACHE);
  return c.json({ ...show, ...showCredits(show) });
});

// The show as a file for the listener's own disk. It's on the gateway, this only says where.
apiRoutes.get("/shows/:slug/file", async (c) => {
  const url = await showFile(c.req.param("slug"));
  return url ? c.redirect(url) : c.json({ error: "not found" }, 404);
});

// Transcript(s) for a show, grouped by part — lazy-loaded by the "Přepis" toggle.
apiRoutes.get("/shows/:slug/transcript", async (c) => {
  const parts = await getShowTranscripts(c.req.param("slug"));
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({ parts });
});

// Below a show: others by its authors and "Podobné pořady", the nearest by stored embedding (local
// KNN, no API call). Stable results → cache. Lazy below-fold fetch from the detail page.
apiRoutes.get("/shows/:slug/related", async (c) => {
  c.header("Cache-Control", "public, max-age=3600");
  return c.json(await relatedShows(c.req.param("slug")));
});

// The similar ones alone, for the site from before 2026-12-26, which phones may still have.
apiRoutes.get("/shows/:slug/similar", async (c) => {
  const id = await showIdBySlug(c.req.param("slug"));
  const limit = Math.min(12, Math.max(1, Math.trunc(Number(c.req.query("limit"))) || 8));
  const items = id ? await similarShows(id, limit) : [];
  c.header("Cache-Control", "public, max-age=3600");
  return c.json(items);
});

// Stat beacons (fire-and-forget from the frontend). 204, no body.
apiRoutes.post("/shows/:slug/play", async (c) => {
  await incrementPlays(c.req.param("slug"));
  return c.body(null, 204);
});

apiRoutes.post("/shows/:slug/display", async (c) => {
  await incrementDisplays(c.req.param("slug"));
  return c.body(null, 204);
});

// Authors, performers or directors by surname, and what one of them made.
apiRoutes.get("/people", (c) => {
  const role = ROLES.find((r) => r === c.req.query("role")) ?? "author";
  c.header("Cache-Control", CATALOGUE_CACHE);
  return c.json(listPeople(role));
});

apiRoutes.get("/people/:slug", async (c) => {
  const { role, page } = c.req.query();
  const person = await getPerson(c.req.param("slug"), { role, page: page ? Number(page) : undefined });
  if (!person) return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", CATALOGUE_CACHE);
  return c.json(person);
});

apiRoutes.get("/search", async (c) => {
  const q = c.req.query("q") ?? "";
  const page = c.req.query("page");
  const result = await listShows({ q, page: page ? Number(page) : undefined });
  return c.json({ query: q, ...result });
});

apiRoutes.get("/programmes", async (c) => {
  c.header("Cache-Control", CATALOGUE_CACHE);
  return c.json(await listProgrammes());
});
apiRoutes.get("/sources", async (c) => c.json(await listSources()));
// Bulk URL list consumed by the static sitemap build (web/src/pages/sitemap.xml.ts).
apiRoutes.get("/sitemap-urls", async (c) => c.json({ ...(await sitemapUrls()), people: linkedSlugs() }));

// Editorial selections ("Výběry") — published only. A row of shows each on the main page + a
// dedicated page per selection. `no-cache` so an operator's admin edit/delete/publish
// shows up immediately (small payload; revalidates rather than serving stale for 5 min).
apiRoutes.get("/selections", async (c) => {
  c.header("Cache-Control", "no-cache");
  return c.json(await listPublishedSelections());
});

apiRoutes.get("/selections/:slug", async (c) => {
  const sel = await getPublishedSelection(c.req.param("slug"));
  if (!sel) return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", "no-cache");
  return c.json(sel);
});

// Recommendations ("Co k poslechu") — published only, in the operator's order. `?limit=5` → the
// home page's top picks (+ total, to decide whether to show "all"); `?page=N` → the paginated
// /co-k-poslechu page. `no-cache` so admin edits show immediately (mirrors selections).
apiRoutes.get("/recommendations", async (c) => {
  const limitQ = c.req.query("limit");
  const pageQ = c.req.query("page");
  const result = await listRecommendations({
    limit: limitQ != null ? Number(limitQ) : undefined,
    page: pageQ != null ? Number(pageQ) : undefined,
  });
  c.header("Cache-Control", "no-cache");
  return c.json(result);
});

// Category groups ("Kategorie" tiles) — published only; tiles on the /programmes
// landing + a paginated page per group. `no-cache` (operator edits reflect immediately).
apiRoutes.get("/category-groups", async (c) => {
  c.header("Cache-Control", "no-cache");
  return c.json(await listPublishedCategoryGroups());
});

apiRoutes.get("/category-groups/:slug", async (c) => {
  const page = c.req.query("page");
  const grp = await getPublishedCategoryGroup(c.req.param("slug"), page ? Number(page) : undefined);
  if (!grp) return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", "no-cache");
  return c.json(grp);
});
