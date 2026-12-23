import { describe, expect, test } from "bun:test";
import { countShows, formatDay, formatLength } from "../src/scripts/format.ts";
import { aloud, sayTime, sayTimeFrom, spoken } from "../src/scripts/spoken.ts";

const now = new Date("2026-12-23T12:00:00");

describe("aloud", () => {
  test("lengths", () => {
    expect(aloud(formatLength(6734))).toBe("1 hodina 52 minut");
    expect(aloud(formatLength(3600))).toBe("1 hodina");
    expect(aloud(formatLength(4 * 3600 + 60))).toBe("4 hodiny 1 minuta");
    expect(aloud(formatLength(20))).toBe("20 sekund");
  });
  test("the verb agrees with what is left", () => {
    expect(aloud(`zbývá ${formatLength(960)}`)).toBe("zbývá 16 minut");
    expect(aloud(`zbývá ${formatLength(130)}`)).toBe("zbývají 2 minuty");
    expect(aloud(`zbývá ${formatLength(7500)}`)).toBe("zbývají 2 hodiny 5 minut");
  });
  test("dates and counts", () => {
    expect(aloud(formatDay("2026-08-01T10:00:00Z", now))).toBe("1. srpna");
    expect(aloud(formatDay("2025-03-14T10:00:00Z", now))).toBe("14. března 2025");
    expect(aloud(formatDay("2026-12-22T10:00:00Z", now))).toBe("Včera");
    expect(aloud(countShows(32534))).toBe("32534 pořadů");
  });
  test("a line of facts gets pauses", () => {
    expect(aloud(`Paula Hawkins\u00a0· ${formatDay("2026-12-01T10:00:00Z", now)}\u00a0· 10\u00a0dílů`)).toBe("Paula Hawkins, 1. prosince, 10 dílů");
  });
  test("numbers in a title stay as they are", () => {
    for (const title of ["Vysílání v 7:30 h", "Pořad 100 min", "Host 5 min po dvanácté", "Výročí 22. 12. 1989"]) expect(aloud(title)).toBe(title);
  });
});

test("a place in a recording", () => {
  expect(sayTime(754)).toBe("12 minut 34 sekund");
  expect(sayTime(3725)).toBe("1 hodina 2 minuty 5 sekund");
  expect(sayTime(0)).toBe("začátek");
  expect(sayTimeFrom(3661)).toBe("1 hodiny 1 minuty 1 sekundy");
  expect(sayTimeFrom(122.9)).toBe("2 minut 2 sekund");
  expect(sayTimeFrom(0)).toBe("začátku");
});

test("spoken adds the words only where they differ", () => {
  expect(spoken("Děti & <svět>")).toBe("Děti &amp; &lt;svět&gt;");
  expect(spoken("3\u00a0díly")).toBe("3\u00a0díly");
  expect(spoken(formatLength(3600))).toBe(`<span aria-hidden="true">1\u00a0h</span><span class="say">1 hodina</span>`);
});
