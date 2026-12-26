import { row, sqlite } from "./db.ts";
import { beforeAll, expect, test } from "bun:test";
import { dirname } from "node:path";
import { Hono } from "hono";
import { BOARD_TEXTS } from "../src/admin/board-texts.ts";
import { ago, day, dayTime, dots, evenSchedule, formatBytes, percent, splitSource, took } from "../src/admin/format.ts";

const { adminAuth, adminAuthRoutes, sameOrigin } = await import("../src/admin-auth.ts");
const { adminAssets, ASSETS } = await import("../src/admin/assets.ts");
const { adminRecommendations } = await import("../src/admin/recommendations.tsx");
const { adminSelections } = await import("../src/admin/selections.tsx");
const { apiRoutes } = await import("../src/routes/api.ts");

const admin = new Hono()
  .use("/admin/*", sameOrigin, adminAuth)
  .route("/", adminAuthRoutes)
  .route("/admin/assets", adminAssets)
  .route("/admin/recommendations", adminRecommendations)
  .route("/admin/selections", adminSelections);

let cookie = "";
const get = (path: string, headers = {}) => admin.request(path, { headers: { cookie, ...headers } });
const post = (path: string, body: Record<string, string>, headers = {}) =>
  admin.request(path, { method: "POST", body: new URLSearchParams(body), headers: { host: "admin.example", cookie, ...headers } });

beforeAll(async () => {
  sqlite.run("INSERT INTO shows(id, source_key, source_id, slug, title, created_at, updated_at) VALUES (7, 'a', '1', 'krakatit', 'Karel Čapek: Krakatit', 0, 0)");
  cookie = (await post("/admin/login", { password: "heslo" })).headers.get("set-cookie")!.split(";")[0]!;
});

test("dates are Prague's, whatever the server's clock says", () => {
  const now = new Date("2026-07-10T22:30:00Z"); // 0:30 on the 11th in Prague
  expect(dayTime(now, now)).toBe("dnes\u00a00:30");
  expect(dayTime(new Date("2026-07-10T21:59:00Z"), now)).toBe("včera\u00a023:59");
  expect(day(new Date("2026-07-09T12:00:00Z"), now)).toBe("9.\u00a07.");
  expect(day(new Date("2025-12-31T23:30:00Z"), now)).toBe("1.\u00a01.");
  expect(day(new Date("2025-07-11T12:00:00Z"), now)).toBe("11.\u00a07.\u00a02025");
  expect(ago(new Date("2026-07-10T22:29:30Z"), now)).toBe("právě teď");
  expect(ago(new Date("2026-07-10T21:40:00Z"), now)).toBe("před 50\u00a0min");
  expect(ago(new Date("2026-07-10T00:00:00Z"), now)).toBe("před 22\u00a0h");
  expect(ago(new Date("2026-07-08T00:00:00Z"), now)).toBe("8.\u00a07.");
});

test("reads a cron line only when it runs evenly through the day", () => {
  const now = new Date("2026-12-23T10:15:00Z");
  expect(evenSchedule("31 5,11,17,23 * * *", now)).toEqual({ everyHours: 6, next: new Date("2026-12-23T11:31:00Z") });
  expect(evenSchedule("0 */6 * * *", now)).toEqual({ everyHours: 6, next: new Date("2026-12-23T12:00:00Z") });
  expect(evenSchedule("10 3,9 * * *", now)).toBeNull(); // 6 and 18 hours apart
  expect(evenSchedule("5 4 * * *", now)).toEqual({ everyHours: 24, next: new Date("2026-12-24T04:05:00Z") });
  expect(evenSchedule("*/5 * * * *", now)).toBeNull();
});

test("sizes, shares and names", () => {
  expect(formatBytes(1_209_462_790_553)).toBe("1,1\u00a0TB");
  expect(formatBytes(null)).toBe("0\u00a0B");
  expect(percent(32_533, 32_534)).toBe("99,9\u00a0%");
  expect(percent(0, 0)).toBe("0\u00a0%");
  expect(took(new Date(0), new Date(14_300))).toBe("14\u00a0s");
  expect(took(new Date(0), new Date(150_000))).toBe("3\u00a0min");
  expect(splitSource("Český rozhlas Vltava — četba na pokračování")).toEqual({ name: "Četba na pokračování", station: "Český rozhlas Vltava" });
  expect(splitSource("hajaja")).toEqual({ name: "hajaja", station: "" });
  expect(dots(["a", null, false, "", "b"])).toBe("a\u00a0· b");
});

test("the job board has every text it asks for", async () => {
  const keys = (o: object, at = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? keys(v, `${at}${k}.`) : `${at}${k}`));
  const ui = dirname(Bun.resolveSync("@bull-board/ui/package.json", import.meta.dir));
  const english = await Bun.file(`${ui}/dist/static/locales/en-US/messages.json`).json();
  expect(keys(BOARD_TEXTS).sort()).toEqual(keys(english).sort());
});

test("lets in only who is logged in; the login page has its styles", async () => {
  expect((await admin.request("/admin/selections")).headers.get("location")).toBe("/admin/login");
  expect((await admin.request("/admin/login", { method: "POST", body: new URLSearchParams({ password: "jiné" }) })).status).toBe(401);
  expect(await (await admin.request("/admin/login")).text()).toContain(ASSETS.css);
  const css = await admin.request(ASSETS.css);
  expect(css.headers.get("content-type")).toStartWith("text/css");
  expect(await css.text()).not.toContain("@import");
  expect((await admin.request("/admin/assets/nic.css")).status).toBe(404);
});

test("refuses changes sent from elsewhere", async () => {
  for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { referer: "https://evil.example/admin" }])
    expect((await post("/admin/selections", { title: "Podvrh" }, headers)).status).toBe(403);
  expect(row("SELECT count(*) AS n FROM selections").n).toBe(0);
});

test("a selection goes on the web only with a show in it", async () => {
  const origin = "https://admin.example";
  const made = await post("/admin/selections", { title: "Na <večer>" }, { origin });
  const url = new URL(made.headers.get("location")!, origin).pathname;
  const publish = async (published: string) => (await post(`${url}/publish`, { published }, { origin })).headers.get("location");
  const button = async () => (await (await get(url)).text()).match(/Zobrazit na webu|Skrýt z webu/)?.[0];
  const onSite = async () => (await (await apiRoutes.request("/selections")).json()).map((s: any) => s.title);
  expect(await button()).toBeUndefined();
  expect(await publish("1")).toContain("error=");

  // Adding from the results keeps the search.
  const added = await post(`${url}/items`, { showId: "7" }, { origin, referer: `${origin}${url}?q=krakatit` });
  expect(added.headers.get("location")).toContain("q=krakatit");
  expect((await post(`${url}/items`, { showId: "7" }, { origin })).headers.get("location")).toContain("error="); // it's there already
  expect([await button(), await onSite()]).toEqual(["Zobrazit na webu", []]);
  await publish("1");
  await post(url, { title: "Na <noc>" }, { origin }); // saving the details doesn't take it down
  expect([await button(), await onSite()]).toEqual(["Skrýt z webu", ["Na <noc>"]]);

  const page = await (await get(url)).text();
  expect(page).toContain("Na &lt;noc&gt;");
  expect(page).toContain('title="Karel Čapek: Krakatit"');
  await publish("0");
  expect(await onSite()).toEqual([]);
});

test("the home page gets a selection with its first shows, its own page with all of them", async () => {
  const site = async (path: string) => (await apiRoutes.request(`/selections${path}`)).json();
  const shows = [31, 32, 33, 34, 35, 36];
  for (const id of shows) sqlite.run("INSERT INTO shows(id, source_key, source_id, slug, title, created_at, updated_at) VALUES (?1, 'sel', ?2, ?2, ?2, 0, 0)", [id, `p${id}`]);
  sqlite.run("INSERT INTO artworks(show_id, ipfs_cid, created_at, updated_at) VALUES (31, 'obalka', 0, 0)");
  for (const [idx, sec] of [[1, 100], [2, 250]] as const) {
    sqlite.run("INSERT INTO show_parts(id, show_id, idx, title, created_at, updated_at) VALUES (?1, 31, ?2, 'Díl', 0, 0)", [310 + idx, idx]);
    sqlite.run("INSERT INTO audio_files(show_id, part_id, duration_sec, streamable, created_at, updated_at) VALUES (31, ?, ?, 1, 0, 0)", [310 + idx, sec]);
  }
  sqlite.run("INSERT INTO selections(id, slug, title, published, position, created_at, updated_at) VALUES (201, 'druhy', 'Druhý', 1, 9, 0, 0), (202, 'prvni', 'První', 1, 8, 0, 0), (203, 'prazdny', 'Prázdný', 1, 7, 0, 0), (204, 'rozdelany', 'Rozdělaný', 0, 6, 0, 0)");
  const add = (sel: number, show: number, part: number | null, position: number) =>
    sqlite.run("INSERT INTO selection_items(selection_id, show_id, part_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)", [sel, show, part, position]);
  add(201, 31, 312, 1); // only the second díl, and the whole show after it
  shows.forEach((id, i) => add(201, id, null, i + 2));
  add(202, 32, null, 1);
  add(204, 32, null, 1);

  const [first, second, ...others] = await site("");
  expect([first.slug, second.slug, others]).toEqual(["prvni", "druhy", []]);
  expect([second.itemCount, second.items.length]).toEqual([7, 5]);
  expect(second.items.slice(0, 3).map((it: any) => [it.slug, it.partIdx, it.durationSec])).toEqual([["p31", 2, 250], ["p31", null, 350], ["p32", null, null]]);
  expect(second.thumbnailUrl).toBeNull(); // only a picture of its own, not a show's cover

  expect((await site("/druhy")).items.map((it: any) => it.slug)).toEqual(["p31", "p31", "p32", "p33", "p34", "p35", "p36"]);
  expect((await apiRoutes.request("/selections/rozdelany")).status).toBe(404);
});

test("the site shows recommendations in the order set here, a new one first", async () => {
  const root = "/admin/recommendations";
  const onSite = async (query = "") => (await (await apiRoutes.request(`/recommendations${query}`)).json()).items.map((it: any) => it.slug);
  const id: Record<string, string> = {};
  for (const [i, slug] of ["a", "b", "c"].entries()) {
    sqlite.run("INSERT INTO shows(id, source_key, source_id, slug, title, created_at, updated_at) VALUES (?1, 'rec', ?2, ?2, ?2, 0, 0)", [11 + i, slug]);
    const made = await post(root, { showId: `${11 + i}` });
    id[slug] = made.headers.get("location")!.match(/\/(\d+)\?/)![1]!;
  }
  const move = (slug: string, dir: string) => post(`${root}/${id[slug]}/reorder`, { dir });
  expect(await onSite()).toEqual(["c", "b", "a"]);
  await move("a", "-1");
  await move("c", "1");
  expect(await onSite()).toEqual(["a", "c", "b"]);
  await move("a", "-1"); // it's at the end of the list already
  await move("b", "1");
  expect(await onSite()).toEqual(["a", "c", "b"]);
  expect(await onSite("?limit=2")).toEqual(["a", "c"]); // the home page

  const list = await (await get(root)).text();
  expect([...list.matchAll(/<li class="row" id="rec-(\d+)"/g)].map((m) => m[1])).toEqual([id.a, id.c, id.b]);
  await post(`${root}/${id.a}`, {}); // off the web
  expect(await onSite()).toEqual(["c", "b"]);
});

test("a show moves only among those of its own selection", async () => {
  const items = (sel: number) => sqlite.query<{ id: number }, [number]>("SELECT id FROM selection_items WHERE selection_id = ? ORDER BY position, id").all(sel).map((r) => r.id);
  sqlite.run("INSERT INTO selections(id, slug, title, created_at, updated_at) VALUES (101, 's1', 's1', 0, 0), (102, 's2', 's2', 0, 0)");
  for (const showId of ["11", "12"]) for (const sel of [101, 102]) await post(`/admin/selections/${sel}/items`, { showId });
  const [before, others] = [items(101), items(102)];
  await post(`/admin/selections/items/${before[1]}/reorder`, { dir: "-1" });
  expect([items(101), items(102)]).toEqual([[before[1]!, before[0]!], others]);
});

test("the site's theme.ts leaves the icons of our theme button alone", async () => {
  const button = (await (await get("/admin/selections")).text()).match(/<button id="theme-toggle"[^]*?<\/button>/)![0];
  expect(button).toMatch(/<span title="[^"]+">.*if-auto.*if-light.*if-dark/s);
  // the site has other icons, a button filled with them would be empty here
  let hint = "";
  const el = {
    innerHTML: button,
    querySelector: (sel: string) => (sel === "[title]" ? { setAttribute: (_: string, text: string) => (hint = text) } : null),
    setAttribute() {},
    addEventListener() {},
  };
  const root = { dataset: {}, removeAttribute() {} };
  Object.assign(globalThis, { window: {}, document: { documentElement: root, querySelector: () => null, getElementById: () => el } });
  try {
    (await import("../../web/src/scripts/theme.ts")).initTheme();
  } finally {
    for (const name of ["window", "document"]) Reflect.deleteProperty(globalThis, name);
  }
  expect(el.innerHTML).toBe(button);
  expect(hint).toBe("Motiv: podle systému");
});
