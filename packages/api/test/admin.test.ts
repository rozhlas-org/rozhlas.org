import { beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Hono } from "hono";
import { BOARD_TEXTS } from "../src/admin/board-texts.ts";
import { ago, day, dayTime, dots, evenSchedule, formatBytes, percent, splitSource, took } from "../src/admin/format.ts";

// Core opens the DB on load — point it at a fresh throwaway file.
const TEST_DB = "/tmp/rozhlas-admin-test.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(TEST_DB + suffix, { force: true });
process.env.DATABASE_PATH = TEST_DB;
process.env.ADMIN_PASSWORD = "heslo";
process.env.SESSION_SECRET = "tajemství";
const { sqlite, db, databaseFile } = await import("@rozhlas/core");
const { adminAuth, adminAuthRoutes, sameOrigin } = await import("../src/admin-auth.ts");
const { adminAssets, ASSETS } = await import("../src/admin/assets.ts");
const { adminSelections } = await import("../src/admin/selections.tsx");

const admin = new Hono()
  .use("/admin/*", sameOrigin, adminAuth)
  .route("/", adminAuthRoutes)
  .route("/admin/assets", adminAssets)
  .route("/admin/selections", adminSelections);

let cookie = "";
const get = (path: string, headers = {}) => admin.request(path, { headers: { cookie, ...headers } });
const post = (path: string, body: Record<string, string>, headers = {}) =>
  admin.request(path, { method: "POST", body: new URLSearchParams(body), headers: { host: "admin.example", cookie, ...headers } });
const row = <T = any>(sql: string) => sqlite.query(sql).get() as T;

beforeAll(async () => {
  if (!databaseFile.startsWith("/tmp/")) throw new Error(`refusing to test on ${databaseFile}`);
  const { migrate } = await import("drizzle-orm/bun-sqlite/migrator");
  migrate(db, { migrationsFolder: resolve(import.meta.dir, "../../core/drizzle") });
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
  const made = await post("/admin/selections", { title: "Na <večer>", published: "1" }, { origin });
  const url = new URL(made.headers.get("location")!, origin).pathname;
  const published = () => row("SELECT published FROM selections").published;
  expect(published()).toBe(0);
  expect((await post(url, { title: "Na <večer>", published: "1" }, { origin })).headers.get("location")).toContain("error=");
  expect(published()).toBe(0);

  // Adding from the results keeps the search.
  const added = await post(`${url}/items`, { showId: "7" }, { origin, referer: `${origin}${url}?q=krakatit` });
  expect(added.headers.get("location")).toContain("q=krakatit");
  expect((await post(`${url}/items`, { showId: "7" }, { origin })).headers.get("location")).toContain("error="); // it's there already
  await post(url, { title: "Na <večer>", published: "1" }, { origin });
  expect(published()).toBe(1);

  const page = await (await get(url)).text();
  expect(page).toContain("Na &lt;večer&gt;");
  expect(page).toContain('title="Karel Čapek: Krakatit"');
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
