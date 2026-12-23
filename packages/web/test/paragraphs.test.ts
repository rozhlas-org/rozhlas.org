import { expect, test } from "bun:test";
import { paragraphs, transcriptHtml } from "../src/scripts/paragraphs.ts";

const piece = (start: number, text: string, sec = 3) => ({ start, end: start + sec, text });

test("pieces are joined, and a longer silence ends a paragraph", () => {
  const got = paragraphs([piece(0, "Výstupní závod", 2), piece(30, " Zpráva, že přicházejí. "), piece(33, ""), piece(33.4, "Jednoho rána"), piece(36.9, "začaly deště.")]);
  expect(got).toEqual([
    { text: "Výstupní závod", marks: [[0, 0]] },
    { text: "Zpráva, že přicházejí. Jednoho rána začaly deště.", marks: [[0, 30], [23, 33], [36, 36]] },
  ]);
});

test("a long paragraph waits for the end of a sentence, but not forever", () => {
  const words = "slovo ".repeat(12).trim(); // 71 characters
  const flow = (last: string) => Array.from({ length: 30 }, (_, i) => piece(i * 3, i % 6 === 5 ? words + last : words));
  expect(paragraphs(flow(".“")).map((p) => p.marks.length)).toEqual([6, 6, 6, 6, 6]);
  expect(paragraphs(flow(",")).map((p) => p.marks.length)).toEqual([12, 12, 6]);
});

test("nothing is lost", () => {
  const pieces = Array.from({ length: 200 }, (_, i) => piece(i * 4, `Věta číslo ${i}${i % 3 ? "," : "."}`));
  const got = paragraphs(pieces);
  expect(got.map((p) => p.text).join(" ")).toBe(pieces.map((p) => p.text).join(" "));
  for (const { text, marks } of got) for (const [at, sec] of marks) expect(text.slice(at)).toStartWith(`Věta číslo ${sec / 4}`);
});

test("text goes to the page escaped", () => {
  expect(transcriptHtml({ partIdx: 1, lang: "cs", text: "", segments: [piece(75, "a <b> & c")] })).toBe(
    `<p class="tx" data-marks="0:75"><button class="tx__time" type="button" data-sec="75" aria-label="Přehrát od 1:15">1:15</button>a &lt;b&gt; &amp; c</p>`,
  );
});
