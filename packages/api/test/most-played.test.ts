import { row, sqlite } from "./db.ts";
import { beforeAll, expect, test } from "bun:test";

const { apiRoutes } = await import("../src/routes/api.ts");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// slug, programme, plays in total (older than this table's hours too), [how long ago, plays]…
const SHOWS: [string, string, number, ...[number, number][]][] = [
  ["dnes", "X", 5, [3 * HOUR, 4], [0, 1]],
  ["dnes-znamy", "Y", 50, [24 * HOUR - 60_000, 1]],
  ["dnes-neznamy", "X", 3, [HOUR, 1]],
  ["tyden", "X", 4, [3 * DAY, 4]],
  ["mesic", "Y", 90, [20 * DAY, 2], [40 * DAY, 60]],
  ["davno", "X", 9, [40 * DAY, 9]],
  ["nikdy-novy", "X", 0],
  ["nikdy-stary", "Y", 0],
];
const list = async (query: string) => {
  const res = await (await apiRoutes.request(`/shows?source=most-played&${query}`)).json();
  return { ...res, slugs: res.items.map((s: any) => s.slug), counts: res.items.map((s: any) => s.periodPlays) };
};

beforeAll(() => {
  SHOWS.forEach(([slug, programme, plays, ...hours], i) => {
    const id = 1000 + i; // out of the way of the other files
    sqlite.run(
      "INSERT INTO shows(id, source_key, source_id, slug, title, show_name, plays, published_at, created_at, updated_at) VALUES (?1, 'most-played', ?2, ?2, ?2, ?3, ?4, ?5, 0, 0)",
      [id, slug, programme, plays, 1000 - i],
    );
    for (const [ago, n] of hours) sqlite.run("INSERT INTO show_plays(hour, show_id, plays) VALUES (?, ?, ?)", [Math.floor((Date.now() - ago) / HOUR) * HOUR, id, n]);
  });
});

test("the most played in a period go first, the others follow by their total", async () => {
  const day = await list("sort=plays&period=24h");
  expect(day.slugs).toEqual(["dnes", "dnes-znamy", "dnes-neznamy", "mesic", "davno", "tyden", "nikdy-novy", "nikdy-stary"]);
  expect(day.counts).toEqual([5, 1, 1, 0, 0, 0, 0, 0]);
  expect([day.played, day.total]).toEqual([3, 8]);

  const week = await list("sort=plays&period=7d");
  expect(week.slugs).toEqual(["dnes", "tyden", "dnes-znamy", "dnes-neznamy", "mesic", "davno", "nikdy-novy", "nikdy-stary"]);
  expect(week.played).toBe(4);

  const month = await list("sort=plays&period=30d");
  expect(month.slugs.slice(0, 5)).toEqual(["dnes", "tyden", "mesic", "dnes-znamy", "dnes-neznamy"]);
  expect(month.counts.slice(0, 5)).toEqual([5, 4, 2, 1, 1]);
  expect(month.played).toBe(5);

  const all = await list("sort=plays&period=all");
  expect(all.slugs).toEqual(["mesic", "dnes-znamy", "davno", "dnes", "tyden", "dnes-neznamy", "nikdy-novy", "nikdy-stary"]);
  expect(all.counts).toEqual([90, 50, 9, 5, 4, 3, 0, 0]);
  expect(all.played).toBe(6);
});

test("pages neither repeat nor lose a show", async () => {
  for (const period of ["24h", "7d", "30d", "all"])
    for (const size of [1, 2, 3, 5]) {
      const pages = await Promise.all(Array.from({ length: Math.ceil(8 / size) + 1 }, (_, i) => list(`sort=plays&period=${period}&pageSize=${size}&page=${i + 1}`)));
      expect(pages.flatMap((p) => p.slugs)).toEqual((await list(`sort=plays&period=${period}`)).slugs);
      expect(new Set(pages.map((p) => p.played)).size).toBe(1);
    }
});

test("a filter keeps the order", async () => {
  const x = await list("sort=plays&period=24h&programme=X");
  expect(x.slugs).toEqual(["dnes", "dnes-neznamy", "davno", "tyden", "nikdy-novy"]);
  expect([x.played, x.total]).toEqual([2, 5]);
});

test("without a period it's the total, an unknown order is the newest", async () => {
  expect((await list("sort=plays")).slugs).toEqual((await list("sort=plays&period=all")).slugs);
  expect((await list("sort=plays&period=1h")).slugs).toEqual((await list("sort=plays&period=all")).slugs);
  const newest = SHOWS.map(([slug]) => slug);
  for (const query of ["", "sort=added", "sort=alpha", "period=24h"]) expect((await list(query)).slugs).toEqual(newest);
});

test("a play counts in the total and in its hour", async () => {
  const play = (slug: string) => apiRoutes.request(`/shows/${slug}/play`, { method: "POST" });
  for (const slug of ["nikdy-stary", "nikdy-stary", "neni"]) expect((await play(slug)).status).toBe(204);
  const { id, plays, updated_at } = row("SELECT id, plays, updated_at FROM shows WHERE slug = 'nikdy-stary'");
  expect([plays, updated_at]).toEqual([2, 0]);
  expect(row("SELECT sum(plays) AS n FROM show_plays WHERE show_id = ?", id).n).toBe(2);
  const day = await list("sort=plays&period=24h");
  expect(day.slugs.slice(0, 2)).toEqual(["dnes", "nikdy-stary"]);
  expect(day.played).toBe(4);
});
