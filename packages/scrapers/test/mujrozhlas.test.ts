import { expect, test } from "bun:test";
import { addMissingParts, makeApiScraper, serialToShow, workAuthors, type SerialAcc } from "../src/mujrozhlas/index.ts";
import type { ScrapeCtx } from "../src/types.ts";

const ep = (idx: number | undefined, day: number, description?: string) => ({
  part: {
    idx,
    title: `Díl ${idx ?? "?"}`,
    durationSec: 600,
    publishedAt: new Date(Date.UTC(2026, 0, day)),
    media: { kind: "dash" as const, url: `https://example.org/${day}.mpd` },
  },
  description,
  artworkUrl: `https://example.org/${day}.jpg`,
});
const serial = (episodes: ReturnType<typeof ep>[], title?: string) =>
  serialToShow({ sourceId: "s", showName: "Četba", title, own: { description: "" }, episodes });

test("orders díly and takes serial-level fields from the earliest one that has them", () => {
  const s = serial([ep(3, 3, "třetí"), ep(1, 1), ep(2, 2, "druhý")], "Krakatit");
  expect(s).toMatchObject({ title: "Krakatit", description: "druhý", artworkUrl: "https://example.org/1.jpg", durationSec: 1800, partial: false });
  expect(s.parts!.map((p) => p.idx)).toEqual([1, 2, 3]);
  expect(s.publishedAt).toEqual(new Date(Date.UTC(2026, 0, 3)));
});

test("without the first díl it is partial", () => {
  expect(serial([ep(4, 4), ep(3, 3)])).toMatchObject({ partial: true, title: "Díl 3" });
});

test("unnumbered díly go last, by air date", () => {
  const s = serial([ep(undefined, 9), ep(undefined, 8), ep(1, 1)]);
  expect(s.parts!.map((p) => p.publishedAt!.getUTCDate())).toEqual([1, 8, 9]);
});

test("completes a serial with díly outside the crawl window, without duplicating reruns", () => {
  const api = (id: string, part?: number, playable = true) => ({
    id,
    attributes: { title: id, part, audioLinks: playable ? [{ url: `https://example.org/${id}/manifest.mpd` }] : [] },
  });
  const g: SerialAcc = { sourceId: "s", showName: "Četba", own: { description: "" }, episodes: [ep(2, 2)] };
  expect(addMissingParts(g, [api("rerun", 2), api("late", 1), api("silent", 3, false), api("bonus")])).toBe(2);
  expect(serialToShow(g)).toMatchObject({ partial: false });
  expect(serialToShow(g).parts!.map((p) => p.title)).toEqual(["late", "Díl 2", "bonus"]);
});

test("the field for authors is typed by hand", () => {
  expect(workAuthors("Alexandr Sergejevič  Puškin")).toBe("Alexandr Sergejevič Puškin");
  expect(workAuthors("Petr Pýcha − Jaroslav Rudiš")).toBe("Petr Pýcha, Jaroslav Rudiš");
  expect(workAuthors("Jiří Voskovec, Jan Werich a Jaroslav Ježek")).toBe("Jiří Voskovec, Jan Werich, Jaroslav Ježek");
  expect(workAuthors("Karel Matěj Čapek-Chod")).toBe("Karel Matěj Čapek-Chod");
  expect(workAuthors("Jiří Karásek ze Lvovic")).toBe("Jiří Karásek ze Lvovic");
  expect(workAuthors("Šanda Michal (1965)")).toBe("Michal Šanda");
  expect(workAuthors("Cibula Václav PhDr.")).toBe("Václav Cibula");
  expect(workAuthors("Mikulášek Oldřich")).toBe("Oldřich Mikulášek");
  expect(workAuthors("Petr Král /spisovatel a básník/")).toBe("Petr Král");
  expect(workAuthors("Kosmas /  Kosmova kronika česká")).toBe("Kosmas");
  for (const nobody of [undefined, null, "", " anonym", "bratři Grimmové", "Divadlo  Vosto5"]) expect(workAuthors(nobody)).toBeUndefined();
});

test("the author of a serial is the one its díly agree on", () => {
  expect(workAuthors("Karel Čapek")).toBe("Karel Čapek");
  expect(workAuthors("Olga Stehlíková", [null, "Jitka Stehlíková", "Olga Stehlíková"])).toBe("Olga Stehlíková");
  expect(workAuthors("Ivona Březinová", ["Astrid Lindgrenová", "Astrid  Lindgrenová"])).toBe("Astrid Lindgrenová");
  expect(workAuthors(null, ["Harry Salmenniemi", null, "Pajtim Statovci", "Harry Salmenniemi"])).toBe("Harry Salmenniemi, Pajtim Statovci");
  const s = (authors?: string) => serialToShow({ sourceId: "s", showName: "Četba", own: { description: "", artworkAuthors: "Karel Čapek" }, episodes: [{ ...ep(1, 1), artworkAuthors: authors }] });
  expect([s().workAuthors, s("Josef Čapek").workAuthors]).toEqual(["Karel Čapek", "Josef Čapek"]);
});

test("a serial's own record has the credits its díly leave out", async () => {
  const episode = { id: "e", attributes: { title: "Díl 1", part: 1, description: "<p>O čem to je.</p>", mirroredSerial: { title: "Krakatit", totalParts: 1 }, audioLinks: [{ url: "https://example.org/manifest.mpd" }] }, relationships: { serial: { data: { id: "s" } } } };
  const discover = async (own: Response) => {
    const asked: string[] = [];
    const ctx = {
      log: { info() {}, warn() {} },
      fetch: async (url: string) => (asked.push(url), url.endsWith("/serials/s") ? own : Response.json({ data: [episode] })),
    } as unknown as ScrapeCtx;
    const [s] = await makeApiScraper({ key: "k", title: "K", shows: [{ uuid: "x", name: "Četba" }] }).discover!(ctx);
    expect(asked).toHaveLength(2);
    return s;
  };
  const record = (description: string) => Response.json({ data: { attributes: { description, artworkAuthors: "Karel  Čapek" } } });
  expect(await discover(record("<p>O čem to je.</p>Čte: Václav Voska"))).toMatchObject({ title: "Krakatit", description: "<p>O čem to je.</p>Čte: Václav Voska", workAuthors: "Karel Čapek", partial: false });
  // markup doesn't make a text longer
  expect(await discover(record("<p><strong>O čem to</strong><br /></p>"))).toMatchObject({ description: "<p>O čem to je.</p>", partial: false });
  // unread: the show keeps the text it has stored
  expect(await discover(new Response("", { status: 503 }))).toMatchObject({ description: "<p>O čem to je.</p>", partial: true });
});

test("an episode of its own says who wrote it", async () => {
  const episode = { id: "e", attributes: { title: "O princezně solimánské", artworkAuthors: "Karel Čapek", audioLinks: [{ url: "https://example.org/manifest.mpd" }] } };
  const ctx = { log: { info() {}, warn() {} }, fetch: async () => Response.json({ data: [episode] }) } as unknown as ScrapeCtx;
  const found = await makeApiScraper({ key: "k", title: "K", shows: [{ uuid: "x", name: "Velká pohádka" }] }).discover!(ctx);
  expect(found).toMatchObject([{ sourceId: "e", workAuthors: "Karel Čapek" }]);
});
