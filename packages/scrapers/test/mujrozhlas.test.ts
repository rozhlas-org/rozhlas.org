import { expect, test } from "bun:test";
import { addMissingParts, serialToShow, type SerialAcc } from "../src/mujrozhlas/index.ts";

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
const serial = (episodes: ReturnType<typeof ep>[], title?: string) => serialToShow({ sourceId: "s", showName: "Četba", title, episodes });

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
  const g: SerialAcc = { sourceId: "s", showName: "Četba", episodes: [ep(2, 2)] };
  expect(addMissingParts(g, [api("rerun", 2), api("late", 1), api("silent", 3, false), api("bonus")])).toBe(2);
  expect(serialToShow(g)).toMatchObject({ partial: false });
  expect(serialToShow(g).parts!.map((p) => p.title)).toEqual(["late", "Díl 2", "bonus"]);
});
