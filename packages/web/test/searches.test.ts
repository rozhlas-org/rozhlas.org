import { beforeEach, expect, test } from "bun:test";

// localStorage shim, see progress.test.ts
const mem: Record<string, string> = {};
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (k in mem ? mem[k] : null),
  setItem: (k: string, v: string) => {
    mem[k] = v;
  },
};

const { clearSearches, forgetSearch, pastSearches, rememberSearch, searchedBefore } = await import("../src/scripts/searches.ts");

const remember = (...qs: string[]) => qs.forEach(rememberSearch);

beforeEach(() => {
  for (const k of Object.keys(mem)) delete mem[k];
});

test("the latest first, a repeated one moves up and isn't listed twice", () => {
  remember("kometa", "Karel Čapek", "Kometa ");
  expect(pastSearches()).toEqual(["Kometa", "Karel Čapek"]);
});

test("begins with the text, then a word that does; case and accents don't matter", () => {
  remember("Dívka ve vlaku", "Karel Čapek", "čapí hnízdo", "Matka (Čapek)");
  expect(pastSearches("cap")).toEqual(["čapí hnízdo", "Matka (Čapek)", "Karel Čapek"]);
  expect(pastSearches("KAREL C")).toEqual(["Karel Čapek"]);
  expect(pastSearches("apek")).toEqual([]);
});

test("the text itself isn't offered; untouched text doesn't narrow the others", () => {
  remember("detektivka", "kometa");
  expect(pastSearches("kometa")).toEqual([]);
  expect(pastSearches("kometa", false)).toEqual(["detektivka"]);
});

test("offers six, keeps fifty", () => {
  for (let i = 1; i <= 60; i++) rememberSearch(`dotaz ${i}`);
  expect(pastSearches()).toEqual([60, 59, 58, 57, 56, 55].map((i) => `dotaz ${i}`));
  expect(JSON.parse(mem["rozhlas:searches:v1"]!)).toHaveLength(50);
});

test("nothing to keep: no words, or a pasted page of text", () => {
  remember("  ", "???", "a".repeat(121));
  expect(pastSearches()).toEqual([]);
});

test("one can go, or all of them", () => {
  remember("jedna", "dvě", "tři");
  forgetSearch("dvě");
  expect(pastSearches()).toEqual(["tři", "jedna"]);
  clearSearches();
  expect(searchedBefore("/omnisearch")).toBe("");
});

test("a query is text, not markup", () => {
  rememberSearch(`<img src=x onerror="alert(1)">`);
  const html = searchedBefore("/omnisearch");
  expect(html).not.toContain("<img");
  expect(html).toContain("/omnisearch?q=%3Cimg%20src%3Dx");
});

test("damaged storage is an empty one", () => {
  mem["rozhlas:searches:v1"] = "{oops";
  expect(pastSearches()).toEqual([]);
  mem["rozhlas:searches:v1"] = `[1, "kometa", null]`;
  expect(pastSearches()).toEqual(["kometa"]);
});
