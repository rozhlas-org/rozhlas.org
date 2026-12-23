// Bull Board at /admin/jobs: the queues and their jobs. It's a finished app, so it's only dressed
// here: our header above it, our styles over its own (assets/board.css) and Czech texts. Should an
// update of it change its page so that a pattern below no longer fits, just that piece is missing.
import type { Hono, MiddlewareHandler } from "hono";
import { serveStatic } from "hono/bun";
import { config } from "@rozhlas/core";
import { mountBullBoard } from "@rozhlas/jobs";
import { ASSETS } from "./assets.ts";
import { BOARD_TEXTS } from "./board-texts.ts";
import { Header, HeadTags, Icon, TabBar } from "./layout.tsx";
import { QUEUE_LABELS } from "./queues.ts";

const BASE = config.BULL_BOARD_PATH;

const Top = ({ inside }: { inside: boolean }) => (
  <div class="admin-bar">
    <Header section="queues" />
    <div class={inside ? "board-title board-title--inside" : "board-title"}>
      <h1>Fronty</h1>
      <a class="back" href={BASE}>
        <Icon name="left" cls="icon--s" />
        Fronty
      </a>
    </div>
  </div>
);
const Bottom = () => (
  <div class="admin-bar">
    <TabBar section="queues" />
  </div>
);

/** `inside` a queue, or on the list of them? */
function dressed(html: string, inside: boolean): string {
  const put = (from: string | RegExp, to: string) => (html = html.replace(from, () => to));
  put('<html lang="en"', '<html lang="cs"');
  put(/<meta name="viewport"[^>]*>/, "");
  put(/<link[^>]*fonts\.googleapis\.com[^>]*>/, "");
  put("</head>", `${(<HeadTags css={ASSETS.boardCss} />)}</head>`);
  put("<body>", `<body>${(<Top inside={inside} />)}`);
  put(/<div id="root">[\s\S]*<\/style>\s*<\/div>/, '<div id="root"></div>'); // its loading screen, dark in any theme
  put("</body>", `${(<Bottom />)}</body>`);
  return html;
}

const dress: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.res.headers.get("content-type")?.startsWith("text/html")) c.res = new Response(dressed(await c.res.text(), c.req.path !== BASE), c.res);
};

export function mountBoard(app: Hono): void {
  // Its pages have <base href="/admin/jobs/">, but the mount below only answers without the slash.
  app.get(`${BASE}/`, (c) => c.redirect(BASE));
  app.get(`${BASE}/static/locales/:lang/messages.json`, (c) => c.json(BOARD_TEXTS));
  app.use(`${BASE}/*`, dress);
  mountBullBoard(app, BASE, serveStatic, {
    names: QUEUE_LABELS,
    uiConfig: {
      boardTitle: "Fronty — admin rozhlas.org",
      favIcon: { default: ASSETS.icon, alternative: ASSETS.icon },
      dateFormats: { short: "H:mm:ss", common: "d. M. H:mm:ss", full: "d. M. yyyy H:mm:ss" },
    },
  });
}
