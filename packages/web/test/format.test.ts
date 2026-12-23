import { expect, test } from "bun:test";
import { countParts, countShows, excerpt, formatCount, formatDate, formatDay, formatLength, formatTime, ownPartTitle, splitTitle } from "../src/scripts/format.ts";

const plain = (s: string) => s.replace(/\u00a0/g, " "); // counts and dates hold together with nbsp

test("Czech plurals", () => {
  expect([1, 3, 5, 0, 22].map((n) => plain(countParts(n)))).toEqual(["1 díl", "3 díly", "5 dílů", "0 dílů", "22 dílů"]);
  expect(plain(countShows(32454))).toBe("32 454 pořadů");
});

test("numbers and dates read the same as the browser's own Czech formats", () => {
  for (const n of [0, 7, 999, 1000, 1353, 32454, 1234567]) expect(formatCount(n)).toBe(n.toLocaleString("cs-CZ"));
  for (let month = 0; month < 12; month++) {
    const d = new Date(2026, month, month + 1, month * 2, month * 5);
    expect(formatDate(d.toISOString())).toBe(d.toLocaleDateString("cs-CZ", { day: "numeric", month: "long", year: "numeric" }));
    expect(formatTime(d.getTime())).toBe(d.toLocaleTimeString("cs-CZ", { hour: "numeric", minute: "2-digit" }));
  }
  expect([formatDate(null), formatDate("nonsense")]).toEqual(["", ""]);
});

test("length in words", () => {
  expect([20, 98, 1441, 3600, 6734, 0, null].map((s) => plain(formatLength(s)))).toEqual(["20 s", "2 min", "24 min", "1 h", "1 h 52 min", "", ""]);
});

test("short day", () => {
  const now = new Date(2026, 11, 23, 9, 0);
  const at = (...d: [number, number, number, number]) => new Date(...d).toISOString();
  expect(formatDay(at(2026, 11, 23, 0), now)).toBe("Dnes");
  expect(formatDay(at(2026, 11, 22, 23), now)).toBe("Včera");
  expect(plain(formatDay(at(2026, 6, 6, 12), now))).toBe("6. 7.");
  expect(plain(formatDay(at(2025, 8, 4, 12), now))).toBe("4. 9. 2025");
  expect(formatDay("nonsense", now)).toBe("");
});

test("a title splits into author, work and the rest", () => {
  const cases: [string, string, string, string][] = [
    ["Paula Hawkins: Dívka ve vlaku. Bestsellerový krimi thriller čtou Anita Krausová", "Paula Hawkins", "Dívka ve vlaku", "Bestsellerový krimi thriller čtou Anita Krausová"],
    ["Johann Wolfgang von Goethe: Z mého života", "Johann Wolfgang von Goethe", "Z mého života", ""],
    ["770. schůzka: Pan Vševěda", "770. schůzka", "Pan Vševěda", ""],
    ["Květy, které topí: Některé rostliny se dokážou zahřát", "", "Květy, které topí", "Některé rostliny se dokážou zahřát"],
    ["Kam zmizel Caravaggiův obraz Narození? Myši ho nesežraly", "", "Kam zmizel Caravaggiův obraz Narození?", "Myši ho nesežraly"],
    ["O životě T. G. Masaryka", "", "O životě T. G. Masaryka", ""],
    ["Jihočeské Vánoce v hudbě", "", "Jihočeské Vánoce v hudbě", ""],
  ];
  for (const [title, by, name, sub] of cases) expect(splitTitle(title)).toEqual({ by, name, sub });
});

test("a díl's title only when it says something", () => {
  const show = "Paula Hawkins: Dívka ve vlaku. Krimi thriller";
  expect(ownPartTitle(show, "3. díl")).toBe("");
  expect(ownPartTitle(show, "Paula Hawkins: Dívka ve vlaku (3/18)")).toBe("");
  expect(ownPartTitle(show, "Megan")).toBe("Megan");
  expect(ownPartTitle(show, null)).toBe("");
});

test("search excerpt starts near the match and marks whole words", () => {
  expect(excerpt("Haliova <mark>komet</mark>a letí")).toBe("Haliova <mark>kometa</mark> letí");
  const long = `${"slovo ".repeat(20)}<mark>komet</mark>u viděl`;
  expect(excerpt(long)).toMatch(/^… (slovo ){6}<mark>kometu<\/mark> viděl$/);
  expect(excerpt("…bo ztráta <mark>svět</mark>a")).toBe("… ztráta <mark>světa</mark>");
});

test("search excerpt lets no other markup through", () => {
  expect(excerpt("<img src=x onerror=alert(1)>")).not.toContain("<img");
});
