import { makeApiScraper } from "../mujrozhlas/index.ts";

/**
 * `mizeni` — "Mizení", Český rozhlas Vltava. A podcast psychothriller in two finished series
 * of five díly (January 2024, December 2026) plus a trailer. mujRozhlas keeps both series
 * under one show, which it calls "Mizení 2":
 *   • Mizení 2 — 18f4b14e-8e07-3eee-9bb8-ca2a6387d3e8
 *
 * One-time import: no `schedule`, the catalogue is loaded by a single manually enqueued full
 * `discover` run. Transcription on (default).
 */
export const mizeniScraper = makeApiScraper({
  key: "mizeni",
  title: "Český rozhlas Vltava — Mizení",
  shows: [{ uuid: "18f4b14e-8e07-3eee-9bb8-ca2a6387d3e8", name: "Mizení" }],
});
