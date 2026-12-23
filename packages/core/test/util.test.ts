import { expect, test } from "bun:test";
import { isSubtitleCredit, stripSubtitleCredits } from "../src/util.ts";

test("recognises whisper's hallucinated subtitle credits", () => {
  for (const t of ["Titulky vytvořil JohnyX.", "Titulky vytvořil Jirka Kováč", "www.hradeckralove.org", "Titulky vytvořil JohnyX. www.arkance-systems.cz"]) {
    expect(isSubtitleCredit(t)).toBe(true);
  }
  for (const t of ["", "Titulky běžely dál.", "Děkujeme za pozornost.", "Titulky vytvořil JohnyX a šel domů."]) {
    expect(isSubtitleCredit(t)).toBe(false);
  }
});

test("removes them from a longer text", () => {
  expect(stripSubtitleCredits("Konec pohádky. Titulky vytvořil JohnyX. Dobrou noc.")).toBe("Konec pohádky. Dobrou noc.");
});
