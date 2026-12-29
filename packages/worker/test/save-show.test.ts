import { beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import type { ScrapedPart, ScrapedShow } from "@rozhlas/scrapers";

// Core opens the DB on load — point it at a fresh throwaway file.
const TEST_DB = "/tmp/rozhlas-save-show-test.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(TEST_DB + suffix, { force: true });
process.env.DATABASE_PATH = TEST_DB;
const { sqlite, db, databaseFile } = await import("@rozhlas/core");
const { saveShow } = await import("../src/save-show.ts");

beforeAll(async () => {
  if (!databaseFile.startsWith("/tmp/")) throw new Error(`refusing to test on ${databaseFile}`);
  const { migrate } = await import("drizzle-orm/bun-sqlite/migrator");
  migrate(db, { migrationsFolder: resolve(import.meta.dir, "../../core/drizzle") });
});

const row = <T = any>(sql: string, ...args: any[]) => sqlite.query(sql).get(...args) as T;
const rows = <T = any>(sql: string, ...args: any[]) => sqlite.query(sql).all(...args) as T[];
const changes = () => row<{ n: number }>("SELECT total_changes() AS n").n;
const part = (idx: number | undefined, day: number, extra: Partial<ScrapedPart> = {}): ScrapedPart => ({
  idx,
  title: `Díl ${idx ?? `z ${day}.`}`,
  durationSec: 1000,
  publishedAt: new Date(Date.UTC(2026, 0, day)),
  media: { kind: "dash", url: `https://example.org/${day}.mpd` },
  ...extra,
});
const show = (sourceId: string, extra: Partial<ScrapedShow>): ScrapedShow => ({ sourceId, title: "Krakatit", ...extra });

test("saves a serial, then writes nothing when it hasn't changed", () => {
  const s = show("a", {
    description: "<p>Popis</p> Čte: Václav Voska<br />Režie: Jiří Horčička",
    showName: "Četba",
    artworkUrl: "https://example.org/a.jpg",
    categories: ["Román"],
    parts: [part(1, 1), part(2, 2)],
  });
  const first = saveShow("cetba", s);
  expect(first).toMatchObject({ mirrored: false, textChanged: false });
  expect(first.acquire).toHaveLength(2);
  expect(first.artworkId).not.toBeNull();
  expect(row("SELECT duration_sec, published_at, parts_text FROM shows WHERE id = ?", first.showId)).toEqual({
    duration_sec: 2000,
    published_at: Date.UTC(2026, 0, 2),
    parts_text: "Díl 1 \n Díl 2",
  });

  const before = changes();
  expect(saveShow("cetba", s)).toEqual(first); // audio + cover still unpinned → asked for again
  expect(changes()).toBe(before);

  sqlite.exec("UPDATE audio_files SET ipfs_cid = 'cid'; UPDATE artworks SET ipfs_cid = 'cid';");
  expect(saveShow("cetba", s)).toMatchObject({ acquire: [], artworkId: null });
});

test("who made the show follows its stored text", () => {
  const who = (id: number) =>
    rows<{ who: string }>("SELECT role || ' ' || slug AS who FROM show_people JOIN people ON people.id = person_id WHERE show_id = ? ORDER BY 1", id).map((r) => r.who);
  const save = (extra: Partial<ScrapedShow>) => saveShow("cetba", show("p", { media: { kind: "file", url: "p1" }, ...extra })).showId;
  const id = save({ title: "Karel Čapek: Krakatit", showName: "Četba na pokračování", description: "Čte: Václav Voska Režie: Jiří Horčička" });
  expect(who(id)).toEqual(["author karel-capek", "director jiri-horcicka", "performer vaclav-voska"]);
  save({ title: "Karel Čapek: Krakatit", description: "Čte: Václav Voska, Taťjana Medvecká" });
  expect(who(id)).toEqual(["author karel-capek", "performer tatjana-medvecka", "performer vaclav-voska"]);
  save({ title: "3. díl", description: "Čte: Tatjana Medvecká", partial: true });
  expect(who(id)).toHaveLength(3);
  // one person, however the name is written
  saveShow("cetba", show("q", { description: "Hrají: Tatjana Medvecká", media: { kind: "file", url: "q1" } }));
  expect(rows("SELECT name FROM people WHERE slug = 'tatjana-medvecka'")).toEqual([{ name: "Taťjana Medvecká" }]);
});

test("the author from the source's own field stays when a later run doesn't have it", () => {
  const who = (id: number) => rows<{ name: string }>("SELECT name FROM show_people JOIN people ON people.id = person_id WHERE show_id = ? AND role = 'author' ORDER BY name", id).map((r) => r.name);
  const save = (extra: Partial<ScrapedShow>) =>
    saveShow("cetba", show("w", { title: "O princezně solimánské", description: "Napsal: František Pavlíček", media: { kind: "file", url: "w1" }, ...extra }));
  const { showId } = save({});
  expect(who(showId)).toEqual(["František Pavlíček"]);
  // a new author alone doesn't change what the search by meaning goes by
  expect(save({ workAuthors: "Karel Čapek" })).toMatchObject({ textChanged: false });
  expect(row("SELECT work_authors FROM shows WHERE id = ?", showId)).toEqual({ work_authors: "Karel Čapek" });
  for (const later of [{}, { workAuthors: "Josef Čapek", partial: true }]) {
    save(later);
    expect(who(showId)).toEqual(["František Pavlíček", "Karel Čapek"]);
  }
  const before = changes();
  save({ workAuthors: "Karel Čapek" });
  expect(changes()).toBe(before);
});

test("a later window of the serial adds its díl without touching the serial's own fields", () => {
  const { showId } = saveShow("cetba", show("b", { description: "Celý seriál", artworkUrl: "u1", parts: [part(1, 1), part(2, 2)] }));
  const r = saveShow(
    "cetba",
    show("b", { title: "3. díl", description: "O třetím díle", artworkUrl: "u3", parts: [part(3, 3)], partial: true }),
  );
  expect(r).toMatchObject({ showId, textChanged: false });
  expect(r.acquire).toHaveLength(1);
  expect(row("SELECT title, description, duration_sec, parts_text FROM shows WHERE id = ?", showId)).toEqual({
    title: "Krakatit",
    description: "Celý seriál",
    duration_sec: 3000,
    parts_text: "Díl 1 \n Díl 2 \n Díl 3",
  });
  expect(row("SELECT source_url FROM artworks WHERE show_id = ?", showId)).toEqual({ source_url: "u1" });
});

test("a full scrape updates the text and reports it, but never erases what it lacks", () => {
  const { showId } = saveShow("cetba", show("c", { description: "Staré", showName: "Četba", media: { kind: "file", url: "c1" } }));
  expect(saveShow("cetba", show("c", { description: "Nové", media: { kind: "file", url: "c2" } })).textChanged).toBe(true);
  expect(row("SELECT description, show_name FROM shows WHERE id = ?", showId)).toEqual({ description: "Nové", show_name: "Četba" });
  expect(rows("SELECT manifest_url FROM audio_files WHERE show_id = ?", showId)).toEqual([{ manifest_url: "c2" }]);
});

test("a changed cover is pinned again", () => {
  const { showId } = saveShow("cetba", show("d", { artworkUrl: "old" }));
  sqlite.query("UPDATE artworks SET ipfs_cid = 'cid' WHERE show_id = ?").run(showId);
  expect(saveShow("cetba", show("d", { artworkUrl: "new" })).artworkId).not.toBeNull();
  expect(row("SELECT source_url, ipfs_cid FROM artworks WHERE show_id = ?", showId)).toEqual({ source_url: "new", ipfs_cid: null });
});

test("unnumbered díly are recognised by their audio, new ones appended", () => {
  const idxs = (id: number) => rows("SELECT idx, title FROM show_parts WHERE show_id = ? ORDER BY idx", id).map((p) => `${p.idx}: ${p.title}`);
  const { showId } = saveShow("cetba", show("e", { parts: [part(undefined, 1), part(undefined, 2)], partial: true }));
  expect(idxs(showId)).toEqual(["1: Díl z 1.", "2: Díl z 2."]);
  saveShow("cetba", show("e", { parts: [part(undefined, 2), part(undefined, 3)], partial: true }));
  expect(idxs(showId)).toEqual(["1: Díl z 1.", "2: Díl z 2.", "3: Díl z 3."]);
});

test("the same content under another source is left to its first owner", () => {
  const { showId } = saveShow("pohadka", show("f", { media: { kind: "file", url: "f" } }));
  expect(saveShow("junior", show("f", { title: "Jinak", media: { kind: "file", url: "f" } }))).toEqual({
    showId,
    mirrored: true,
    textChanged: false,
    acquire: [],
    artworkId: null,
  });
  expect(row("SELECT count(*) AS n FROM shows WHERE source_id = 'f'")).toEqual({ n: 1 });
});
