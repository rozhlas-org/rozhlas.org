// What the admin's pages load from /admin/assets. The admin wears the public site's design, so
// its stylesheet is the site's own files plus what only the admin needs. Names carry a hash of
// the content: a browser may keep a file forever, and a deploy with a change gives it a new name.
import { resolve } from "node:path";
import { Hono } from "hono";
import { createLogger } from "@rozhlas/core";
import tokens from "../../../web/src/styles/tokens.css" with { type: "text" };
import site from "../../../web/src/styles/styles.css" with { type: "text" };
import base from "./assets/base.css" with { type: "text" };
import admin from "./assets/admin.css" with { type: "text" };
import board from "./assets/board.css" with { type: "text" };

const log = createLogger("admin:assets");
const BASE = "/admin/assets";
const here = (path: string) => resolve(import.meta.dir, path);
const files = new Map<string, { type: string; body: string | Blob }>();

/** Register a file, return the URL it is served at. */
function serve(name: string, type: string, body: string): string {
  const file = name.replace(".", `-${Bun.hash(body).toString(36)}.`);
  files.set(file, { type, body });
  return `${BASE}/${file}`;
}

/** The pages' script, or null: they work without it, only less smoothly. */
async function script(): Promise<string | null> {
  try {
    const built = await Bun.build({ entrypoints: [here("assets/client.ts")], target: "browser", minify: true });
    return await built.outputs[0]!.text();
  } catch (err) {
    log.error("the admin's script didn't build", { err: String(err) });
    return null;
  }
}

const siteStyles = site.replace('@import "./tokens.css";', "");
const js = await script();

export const ASSETS = {
  css: serve("admin.css", "text/css; charset=utf-8", [tokens, base, siteStyles, admin].join("\n")),
  // Bull Board has styles of its own, so there ours apply to our header and tab bar only.
  boardCss: serve("board.css", "text/css; charset=utf-8", [tokens, base, `.admin-bar {\n${siteStyles}\n${admin}\n}`, board].join("\n")),
  js: js && serve("admin.js", "text/javascript; charset=utf-8", js),
  icon: serve("favicon.svg", "image/svg+xml", await Bun.file(here("../../../web/public/favicon.svg")).text()),
};

for (const font of ["radio-canada-latin", "radio-canada-latin-ext", "radio-canada-big-latin", "radio-canada-big-latin-ext"])
  files.set(`fonts/${font}.woff2`, { type: "font/woff2", body: Bun.file(here(`assets/fonts/${font}.woff2`)) });

export const adminAssets = new Hono();

adminAssets.get("/:name{.+}", (c) => {
  const file = files.get(c.req.param("name"));
  if (!file) return c.notFound();
  return new Response(file.body, { headers: { "content-type": file.type, "cache-control": "public, max-age=31536000, immutable" } });
});
