import { sqlite } from "./db.ts";
import { beforeAll, expect, test } from "bun:test";

const { db, upsertEmbedding } = await import("@rozhlas/core");
const { savePeople } = await import("../../worker/src/save-show.ts");
const { findPeople } = await import("../src/people.ts");
const { apiRoutes } = await import("../src/routes/api.ts");

const get = async (path: string): Promise<any> => (await apiRoutes.request(path)).json();
const slugs = (items: { slug: string }[]): string[] => items.map((s) => s.slug);

// slug, title, programme, description, where it lies: the closer the numbers, the more alike
const SHOWS: [string, string, string, string, number][] = [
  ["valka", "Karel Čapek: Válka s mloky", "Četba na pokračování", "Román o mlocích. Čte: Eva Malá. Režie: Jan Kos", 0],
  ["matka", "Karel Čapek: Matka", "Hra na sobotu", "Hra o ženě a jejích synech.", 9],
  ["matka-znovu", "Karel Čapek: Matka", "Hra na sobotu", "Repríza.", 8],
  ["hmyz", "Karel Čapek, Josef Čapek: Ze života hmyzu", "Hra na neděli", "Hrají: Eva Malá, Jan Kos", 5],
  ["stin", "Josef Čapek: Stín kapradiny", "Hra na sobotu", "Čte Jan Kos.", 6],
  ["beseda", "Beseda o robotech", "Setkávání", "Hosté: Karel Čapek. Napsal Jan Jediný.", 4],
  ["mlok", "Mlok obecný", "Příroda", "O obojživelnících.", 1],
  ["mlok-znovu", "Mlok obecný", "Příroda", "O obojživelnících.", 1.5],
  ["zaba", "Žába", "Příroda", "", 2],
  ["princezna", "O princezně", "Velká pohádka", "Hrají: Jan Kos Napsala: Ema Suková", 400],
  ...["Jan Suk", "Petr Šmíd", "Jiří Chaloupka", "Ota Hák", "Jára Cimrman", "Karel Starší st."].flatMap((name): typeof SHOWS =>
    [1, 2].map((n) => [`${name} ${n}`, `${name}: Dílo ${n}`, "Povídka", "", 300]),
  ),
  ...Array.from({ length: 30 }, (_, i): (typeof SHOWS)[number] => [`plodny-${i}`, `Petr Plodný: Sloupek ${i}`, "Názory a argumenty", "", 90 + i]),
];

// what the source has in its own field
const WORK_AUTHORS: Record<string, string> = { stin: "Josef Čapek", princezna: "Josef Čapek" };

beforeAll(() => {
  SHOWS.forEach(([slug, title, showName, description, at], i) => {
    const id = 2000 + i; // out of the way of the other files
    sqlite.run(
      "INSERT INTO shows(id, source_key, source_id, slug, title, show_name, description, published_at, work_authors, created_at, updated_at) VALUES (?1, 'people', ?2, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0)",
      [id, slug, title, showName, description, 1000 - i, WORK_AUTHORS[slug] ?? null],
    );
    sqlite.run("INSERT INTO audio_files(show_id, streamable, created_at, updated_at) VALUES (?, ?, 0, 0)", [id, slug === "zaba" ? 0 : 1]);
    upsertEmbedding(id, new Float32Array([Math.cos(at / 60), Math.sin(at / 60), 0, 0, 0, 0, 0, 0]));
    db.transaction((tx) => savePeople(tx, id, { title, showName, description, workAuthors: WORK_AUTHORS[slug] }));
  });
});

test("the list goes by surname and leaves out those with a single show", async () => {
  const authors = await get("/people?role=author");
  expect(authors.map((p: any) => `${p.letter}: ${p.surname} ${p.count}`)).toEqual([
    "C: Cimrman 2", "Č: Čapek 3", "Č: Čapek 4", "H: Hák 2", "Ch: Chaloupka 2", "P: Plodný 30", "S: Starší st. 2", "S: Suk 2", "Š: Šmíd 2",
  ]);
  expect(authors[1]).toEqual({ slug: "josef-capek", name: "Josef Čapek", surname: "Čapek", letter: "Č", count: 3 });
  expect((await get("/people?role=performer")).map((p: any) => p.name)).toEqual(["Jan Kos", "Eva Malá"]);
  expect(await get("/people")).toEqual(authors);
});

test("a person has all their shows, or those in one role", async () => {
  const all = await get("/people/karel-capek");
  expect(all).toMatchObject({ slug: "karel-capek", name: "Karel Čapek", count: 5, total: 5, role: null, roles: [{ role: "author", count: 4 }, { role: "performer", count: 1 }] });
  expect(slugs(all.items)).toEqual(["valka", "matka", "matka-znovu", "hmyz", "beseda"]);
  expect(await get("/people/karel-capek?role=performer")).toMatchObject({ count: 5, total: 1, role: "performer", items: [{ slug: "beseda" }] });
  expect(await get("/people/karel-capek?role=director")).toEqual(all); // they have no such role
  expect(await get("/people/Karel%20%C4%8Capek")).toEqual(all);
  expect(await get("/people/jan-jediny")).toMatchObject({ name: "Jan Jediný", count: 1 }); // without a link, but it is there
  expect((await apiRoutes.request("/people/nikdo")).status).toBe(404);

  const pages = await Promise.all([1, 2].map((page) => get(`/people/petr-plodny?page=${page}`)));
  expect(pages.map((p) => p.items.length)).toEqual([24, 6]);
  expect(new Set(pages.flatMap((p) => slugs(p.items))).size).toBe(30);
});

test("a show says whose name is a link, and to the older site only who wrote it", async () => {
  const valka = await get("/shows/valka");
  expect(valka.description).toBe("Román o mlocích. Čte: Eva Malá. Režie: Jan Kos");
  expect(valka.people).toEqual([{ name: "Karel Čapek", role: "author" }]);
  expect(valka.credits).toEqual({
    about: "Román o mlocích.",
    lines: [{ label: "Čte", text: "Eva Malá." }, { label: "Režie", text: "Jan Kos" }],
    people: [
      { name: "Karel Čapek", role: "author", slug: "karel-capek", more: true },
      { name: "Eva Malá", role: "performer", slug: "eva-mala" },
      { name: "Jan Kos", role: "director", slug: "jan-kos" },
    ],
  });
  const beseda = await get("/shows/beseda");
  expect(beseda.people).toEqual([{ name: "Jan Jediný", role: "author" }]);
  // an author always, with a word that there is nothing else by them
  expect(beseda.credits.people).toEqual([
    { name: "Karel Čapek", role: "performer", slug: "karel-capek" },
    { name: "Jan Jediný", role: "author", slug: "jan-jediny", more: false },
  ]);
});

test("the author from the source's own field is there before whoever wrote the radio version", async () => {
  const princezna = await get("/shows/princezna");
  expect(princezna.people.map((p: any) => p.name)).toEqual(["Josef Čapek", "Ema Suková"]);
  expect(princezna.credits.people).toEqual([
    { name: "Josef Čapek", role: "author", slug: "josef-capek", more: true },
    { name: "Jan Kos", role: "performer", slug: "jan-kos" },
    { name: "Ema Suková", role: "author", slug: "ema-sukova", more: false },
  ]);
  expect((await get("/shows/princezna/related")).authors.map((a: any) => [a.slug, slugs(a.items)])).toEqual([["josef-capek", ["stin", "hmyz"]]]);
});

test("below a show are others by its authors, the nearest first, and then only what isn't theirs", async () => {
  const valka = await get("/shows/valka/related");
  expect(valka.authors).toHaveLength(1);
  expect(valka.authors[0]).toMatchObject({ slug: "karel-capek", name: "Karel Čapek", count: 5 });
  expect(slugs(valka.authors[0].items)).toEqual(["hmyz", "matka"]); // the repeat of Matka isn't another show
  expect(slugs(valka.similar).slice(0, 3)).toEqual(["mlok", "beseda", "stin"]); // Žába has nothing to play

  const hmyz = await get("/shows/hmyz/related");
  expect(hmyz.authors.map((a: any) => [a.slug, slugs(a.items)])).toEqual([["karel-capek", ["matka", "valka"]], ["josef-capek", ["stin", "princezna"]]]);
  expect(slugs(hmyz.similar).filter((s) => ["valka", "matka", "matka-znovu", "stin", "hmyz"].includes(s))).toEqual([]);

  const plodny = await get("/shows/plodny-3/related");
  expect(slugs(plodny.authors[0].items).sort()).toEqual(["plodny-0", "plodny-1", "plodny-2", "plodny-4", "plodny-5", "plodny-6"]);
  expect(slugs(plodny.similar).some((s) => s.startsWith("plodny"))).toBe(false);

  expect((await get("/shows/mlok/related")).authors).toEqual([]);
  expect(slugs(await get("/shows/mlok/similar"))[0]).toBe("valka"); // the older site
  expect(await get("/shows/nic/related")).toEqual({ authors: [], similar: [] });
});

test("a search finds a person by the whole surname, not by the first name alone", () => {
  const found = (q: string) => findPeople(q).map((p) => p.name);
  expect(found("čapek")).toEqual(["Karel Čapek", "Josef Čapek"]); // who has more shows goes first
  expect(found("Capek Karel")).toEqual(["Karel Čapek"]);
  for (const q of ["karel", "čape", "čapek mloci", "jediný", "?", ""]) expect(found(q)).toEqual([]);
});

test("the sitemap has everybody with a page of their own", async () => {
  const { people, shows } = await get("/sitemap-urls");
  expect(people).toContain("eva-mala");
  expect(people).not.toContain("jan-jediny");
  expect(slugs(shows)).toContain("valka");
});
