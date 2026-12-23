import { makeApiScraper } from "../mujrozhlas/index.ts";

/**
 * `cteni-na-nedeli` — "Čtení na neděli", Český rozhlas České Budějovice, via the
 * mujRozhlas JSON:API. Weekly short stories tied to South Bohemia; single umbrella
 * show pinned by UUID.
 *   • Čtení na neděli — 11d9a145-a428-3fe9-8281-239d5ae63868
 *
 * The API exposes only the last ~8 stories, so older ones can't be backfilled.
 * Transcription on (default).
 */
export const cteniNaNedeliScraper = makeApiScraper({
  key: "cteni-na-nedeli",
  title: "Český rozhlas Budějovice — Čtení na neděli",
  schedule: "37 1,7,13,19 * * *", // every 6h, staggered
  shows: [{ uuid: "11d9a145-a428-3fe9-8281-239d5ae63868", name: "Čtení na neděli" }],
});
