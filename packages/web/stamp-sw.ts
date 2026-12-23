// Runs after `astro build` (package.json): tells the service worker which build it belongs to and
// which files it has to store for the app to start without a network.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const SW = "dist/sw.js";
// letters that Czech texts don't have; a browser gets these only when a page needs them
const RARE_FONTS = /-(vietnamese|canadian-aboriginal)-/;

const build = (process.env.GITHUB_SHA ?? "").slice(0, 8) || String(Date.now());
const files = [
  "/favicon.svg",
  "/manifest.webmanifest",
  ...readdirSync("dist/_astro").filter((f) => !RARE_FONTS.test(f)).map((f) => `/_astro/${f}`),
];

const source = readFileSync(SW, "utf8");
if (!source.includes("__BUILD__") || !source.includes("__FILES__")) throw new Error(`${SW} has no place for the build and its files`);
writeFileSync(SW, source.replaceAll("__BUILD__", build).replace("__FILES__", files.join(" ")));
console.log(`stamped ${SW}: ${build}, ${files.length} files`);
