// The shell of every admin page and the pieces the pages share. Class names that aren't in
// assets/admin.css are the public site's (packages/web/src/styles/styles.css).
// Everything works as plain links and forms; assets/client.ts makes it smoother.
import type { Context } from "hono";
import type { Child } from "hono/jsx";
import { ASSETS } from "./assets.ts";
import { ago, fullTime } from "./format.ts";
import { ICON_PATHS, type IconName } from "./icons.ts";

/** The public site. The admin runs on its own domain, so links there need the whole address. */
export const SITE_URL = "https://rozhlas.org";
export const showUrl = (slug: string): string => `${SITE_URL}/show/${encodeURIComponent(slug)}`;

const NAV = [
  { section: "overview", href: "/admin", label: "Přehled", icon: "gauge", on: "gauge-on" },
  { section: "recommendations", href: "/admin/recommendations", label: "Doporučení", icon: "headphones", on: "headphones-on" },
  { section: "selections", href: "/admin/selections", label: "Výběry", icon: "stack", on: "stack-on" },
  { section: "categories", href: "/admin/category-groups", label: "Kategorie", icon: "grid", on: "grid-on" },
  { section: "queues", href: "/admin/jobs", label: "Fronty", icon: "queue", on: "queue-on" },
] as const;

export type Section = (typeof NAV)[number]["section"];

// ---- shell ----

/** Drawn in place, not as <use> of a sprite: Bull Board's page has a <base>, where Safari would look
 *  for the sprite in another document. */
export function Icon({ name, cls }: { name: IconName; cls?: string }) {
  return (
    <svg class={cls ? `icon ${cls}` : "icon"} viewBox="0 0 256 256" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** The saved theme goes on before the first paint; the key is the same as on the public site. */
const THEME_BOOT = `try{var t=localStorage.getItem("rozhlas:theme"),x=t==="dark"||t==="light";if(x)document.documentElement.dataset.theme=t;if(t==="dark"||!x&&matchMedia("(prefers-color-scheme: dark)").matches)document.querySelector('meta[name="theme-color"]').content="#0a131a"}catch(e){}`;

function Brand({ href }: { href: string }) {
  return (
    <a class="site-header__brand" href={href}>
      <svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
        <rect class="brand-mark__tile" width="32" height="32" />
        <path class="brand-mark__ticks" d="M6 10v12M11 13v6M21 13v6M26 10v12" />
        <path class="brand-mark__needle" d="M16 6v20" />
      </svg>
      <span>
        rozhlas.org <span class="brand-note">admin</span>
      </span>
    </a>
  );
}

/** What it does is the public site's theme.ts, which also keeps the hint up to date; base.css shows
 *  the icon of the theme that's on. */
const ThemeToggle = () => (
  <button id="theme-toggle" class="icon-btn" type="button" aria-label="Přepnout motiv">
    <span title="Přepnout motiv">
      <Icon name="auto" cls="if-auto" />
      <Icon name="sun" cls="if-light" />
      <Icon name="moon" cls="if-dark" />
    </span>
  </button>
);

const current = (here: boolean) => (here ? "page" : undefined);

export function Header({ section }: { section?: Section }) {
  if (!section)
    return (
      <header class="site-header">
        <Brand href="/admin/login" />
        <ThemeToggle />
      </header>
    );
  return (
    <header class="site-header">
      <Brand href="/admin" />
      <nav class="site-nav" aria-label="Hlavní navigace">
        {NAV.map((n) => (
          <a href={n.href} aria-current={current(n.section === section)}>
            {n.label}
          </a>
        ))}
      </nav>
      <a class="icon-btn" href={SITE_URL} target="_blank" rel="noopener" title="Otevřít rozhlas.org" aria-label="Otevřít rozhlas.org">
        <Icon name="external" />
      </a>
      <ThemeToggle />
      <a class="icon-btn" href="/admin/logout" title="Odhlásit se" aria-label="Odhlásit se">
        <Icon name="sign-out" />
      </a>
    </header>
  );
}

/** Phone navigation; wide screens have it in the header. */
export function TabBar({ section }: { section: Section }) {
  return (
    <nav class="tabbar" aria-label="Hlavní navigace">
      {NAV.map((n) => (
        <a href={n.href} aria-current={current(n.section === section)}>
          <Icon name={n.icon} cls="if-off" />
          <Icon name={n.on} cls="if-on" />
          {n.label}
        </a>
      ))}
    </nav>
  );
}

/** What every page has in its head; Bull Board's too. */
export function HeadTags({ css }: { css: string }) {
  return (
    <>
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      <meta name="theme-color" content="#fafdfe" />
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <link rel="stylesheet" href={css} />
      {ASSETS.js ? <script type="module" src={ASSETS.js}></script> : null}
    </>
  );
}

interface PageOptions {
  title: string;
  /** Which tab is lit; none on the login page, which has no navigation. */
  section?: Section;
  /** For browsers without JavaScript: reload the page this often. */
  refreshSec?: number;
}

/** Render a page. What the last action said (`back()`) is shown on it once. */
export function page(c: Context, { title, section, refreshSec }: PageOptions, body: Child, status: 200 | 401 = 200) {
  const error = c.req.query("error");
  const said = error ?? c.req.query("flash");
  const html = (
    <html lang="cs">
      <head>
        <meta charset="utf-8" />
        <meta name="robots" content="noindex" />
        <title>{`${title} — admin rozhlas.org`}</title>
        <link rel="icon" href={ASSETS.icon} type="image/svg+xml" />
        <HeadTags css={ASSETS.css} />
        {refreshSec ? (
          <noscript>
            <meta http-equiv="refresh" content={String(refreshSec)} />
          </noscript>
        ) : null}
      </head>
      <body ontouchstart="">
        <Header section={section} />
        <main class="site-main">{body}</main>
        <div id="said" data-live role="status">
          {said ? (
            <p class={error ? "said said--error" : "said"}>
              <Icon name={error ? "warning" : "check"} cls="icon--s" />
              {said}
            </p>
          ) : null}
        </div>
        <ConfirmDialog />
        {section ? <TabBar section={section} /> : null}
      </body>
    </html>
  );
  return c.html(`<!doctype html>${html}`, status);
}

/** POST → redirect, with a word about how it went for the page it lands on. If that's the page the
 *  form was on, what was searched for there stays. */
export function back(c: Context, path: string, say: { flash?: string; error?: string } = {}) {
  const url = new URL(path, "http://admin");
  const from = c.req.header("referer");
  const before = from && URL.canParse(from) ? new URL(from) : null;
  const q = before?.pathname === url.pathname && before.searchParams.get("q");
  if (q) url.searchParams.set("q", q);
  for (const [key, text] of Object.entries(say)) if (text) url.searchParams.set(key, text);
  return c.redirect(url.pathname + url.search + url.hash, 302);
}

// ---- pieces ----

export function PageHead({ title, lead, to, children }: { title: string; lead?: Child; to?: { href: string; label: string }; children?: Child }) {
  return (
    <header class="page-head">
      <div>
        {to ? (
          <a class="back" href={to.href}>
            <Icon name="left" cls="icon--s" />
            {to.label}
          </a>
        ) : null}
        <h1>{title}</h1>
        {lead ? <p class="lead">{lead}</p> : null}
      </div>
      {children ? <div>{children}</div> : null}
    </header>
  );
}

/** Relative on the page, exact in the tooltip. */
export function Time({ at }: { at: Date }) {
  return (
    <time datetime={at.toISOString()} title={fullTime(at)}>
      {ago(at)}
    </time>
  );
}

/** A square picture, or the logo's tile when there is none. */
export function Cover({ url, id }: { url: string | null; id?: string }) {
  return (
    <span class="cover" id={id}>
      {url ? <img src={url} alt="" loading="lazy" decoding="async" /> : null}
    </span>
  );
}

/** What a visitor of the public site gets to see of it. */
export function State({ published, problem }: { published: boolean; problem?: string | null }) {
  if (problem)
    return (
      <span class="tag tag--problem">
        <Icon name="warning" cls="icon--s" />
        {problem}
      </span>
    );
  return published ? (
    <span class="tag tag--on">
      <Icon name="check" cls="icon--s" />
      Na webu
    </span>
  ) : (
    <span class="tag tag--draft">Není na webu</span>
  );
}

/** Takes a found show; on a phone just its icon. */
export function TakeButton({ id, label, what }: { id?: string; label: string; what: string }) {
  return (
    <button id={id} class="btn btn--take" aria-label={`${label}: ${what}`}>
      <Icon name="plus" cls="icon--s" />
      <span class="wide-only">{label}</span>
    </button>
  );
}

/** What a TakeButton turns into; with its id it also takes over the focus. */
export function Taken({ id, label }: { id?: string; label: string }) {
  return (
    <span id={id} class="tag" tabindex={id ? -1 : undefined}>
      <Icon name="check" cls="icon--s" />
      <span class="wide-text">{label}</span>
    </span>
  );
}

/** ↑ ↓ of a row in a list. The ids bring the focus back once the list is redrawn. */
export function Move({ action, id, what, first, last }: { action: string; id: string; what: string; first: boolean; last: boolean }) {
  return (
    <form class="move" method="post" action={action} data-swap>
      <button id={`${id}-up`} class="icon-btn" name="dir" value="-1" disabled={first} title="Posunout nahoru" aria-label={`Posunout nahoru: ${what}`}>
        <Icon name="arrow-up" />
      </button>
      <button id={`${id}-down`} class="icon-btn" name="dir" value="1" disabled={last} title="Posunout dolů" aria-label={`Posunout dolů: ${what}`}>
        <Icon name="arrow-down" />
      </button>
    </form>
  );
}

/** Which way a <Move> was pressed. */
export const direction = async (c: Context): Promise<-1 | 1> => ((await c.req.parseBody()).dir === "1" ? 1 : -1);

/** Deletes after a question (client.ts opens the dialog below): what will go, and what won't. */
export function DeleteForm({ action, label, question, consequence, iconOnly }: { action: string; label: string; question: string; consequence: string; iconOnly?: boolean }) {
  return (
    <form class={iconOnly ? "wide-only" : undefined} method="post" action={action} data-confirm={question} data-consequence={consequence} data-label={label}>
      {iconOnly ? (
        <button class="icon-btn" title={label} aria-label={question.replace(/\?$/, "")}>
          <Icon name="trash" />
        </button>
      ) : (
        <button class="btn btn--danger">
          <Icon name="trash" cls="icon--s" />
          {label}
        </button>
      )}
    </form>
  );
}

function ConfirmDialog() {
  return (
    <dialog id="confirm" class="dialog" aria-labelledby="confirm-title" aria-describedby="confirm-text">
      <form method="dialog">
        <h2 id="confirm-title"></h2>
        <p id="confirm-text"></p>
        <div class="dialog__actions">
          <button class="btn btn--l" value="">
            Ponechat
          </button>
          <button id="confirm-yes" class="btn btn--l btn--delete" value="yes"></button>
        </div>
      </form>
    </dialog>
  );
}

/** Nothing here yet: why, and the one thing to do about it. */
export function Empty({ title, text, action }: { title: string; text: string; action: { href: string; label: string } }) {
  return (
    <div class="empty">
      <svg class="empty__art" viewBox="0 0 160 64" fill="none" stroke-linecap="round" aria-hidden="true">
        <path stroke="var(--faint)" stroke-width="2" d={Array.from({ length: 20 }, (_, i) => `M${4 + i * 8} ${i % 5 ? 26 : 18}v${i % 5 ? 12 : 28}`).join("")} />
        <path stroke="var(--action)" stroke-width="3" d="M96 6v52" />
      </svg>
      <h2>{title}</h2>
      <p>{text}</p>
      <a class="btn btn--strong" href={action.href}>
        {action.label}
      </a>
    </div>
  );
}

/** A form control with its label above and a hint below. */
export function Control({ label, id, hint, children }: { label: string; id: string; hint?: Child; children?: Child }) {
  return (
    <div class="control">
      <label for={id}>{label}</label>
      {children}
      {hint ? (
        <p class="hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function SearchField({ id, q, action, label }: { id: string; q?: string; action: string; label: string }) {
  return (
    <form id={id} class="search-form" method="get" action={action} role="search" data-swap="typing">
      <label class="field">
        <Icon name="search" />
        <input type="search" name="q" id={`${id}-q`} value={q ?? ""} placeholder={label} aria-label={label} enterkeyhint="search" autocomplete="off" />
        <button class="btn btn--strong">Hledat</button>
      </label>
    </form>
  );
}
