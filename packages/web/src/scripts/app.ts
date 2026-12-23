// Client-side router for the static SPA. Reads location.pathname, fetches via the
// API client, and renders the matching view into #app. Internal <a> clicks and
// GET forms are intercepted for smooth navigation; everything also works on a
// hard reload because every deep path falls back to 404.html (same shell).

import {
  browseView,
  emptyState,
  favouritesView,
  finishShow,
  historyView,
  loadSimilar,
  omnisearchView,
  programmeView,
  programmesView,
  categoryGroupView,
  selectionView,
  recommendationsAllView,
  authView,
  savedShowsView,
  showView,
  transcriptSearchView,
  wireOmniMore,
  type ViewResult,
} from "./views.ts";
import { initOffline, mountOffline } from "./offline-ui.ts";
import { wireAudioProgress } from "./progress.ts";
import { clearHistory } from "./history.ts";
import { clearFavourites, toggleFavourite } from "./favourites.ts";
import { setIcon } from "./icons.ts";
import { closePlayer, initPlayer, syncNowPlaying } from "./player.ts";
import { followPlayer, loadResumeCovers, wireResume } from "./resume.ts";
import { clearSearches, wireSearches } from "./searches.ts";
import { calm } from "./motion.ts";
import { wireTranscript } from "./transcript.ts";
import { initTheme } from "./theme.ts";
import { initPwa } from "./pwa.ts";
import { checkPassword, setAuthed } from "./auth.ts";

const app = document.getElementById("app")!;

function decodeSeg(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

async function resolve(): Promise<ViewResult> {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(location.search);

  if (path === "/") return browseView(params);
  // /search retired → universal search lives at /omnisearch (keep old links working).
  if (path === "/search" || path === "/omnisearch") return omnisearchView(params);
  if (path === "/transcripts") return transcriptSearchView(params);
  if (path === "/programmes") return programmesView();
  if (path === "/historie") return historyView(params);
  if (path === "/oblibene") return favouritesView();
  if (path === "/co-k-poslechu") return recommendationsAllView(params);
  if (path === "/auth") return authView(params);
  if (path === "/stazene") return savedShowsView();

  const show = path.match(/^\/show\/(.+)$/);
  if (show) return showView(decodeSeg(show[1]));

  const programme = path.match(/^\/programme\/(.+)$/);
  if (programme) return programmeView(decodeSeg(programme[1]));

  const vyber = path.match(/^\/vyber\/(.+)$/);
  if (vyber) return selectionView(decodeSeg(vyber[1]));

  const kat = path.match(/^\/kategorie\/(.+)$/);
  if (kat) return categoryGroupView(decodeSeg(kat[1]), params);

  const html = `<section>${emptyState("Stránka nenalezena", "Odkaz je možná starý nebo neúplný.", { href: "/", label: "Procházet pořady" }, "h1")}</section>`;
  return { title: "Nenalezeno", html };
}

// Keep canonical + Open Graph URL/title aligned with the current SPA view, so a
// JS-rendering crawler (or a re-share from a rendered page) sees the right metadata.
function updateMeta(viewTitle: string): void {
  const t = `${viewTitle} — rozhlas.org`;
  const set = (sel: string, attr: string, val: string) =>
    document.querySelector(sel)?.setAttribute(attr, val);
  set('link[rel="canonical"]', "href", location.origin + location.pathname);
  set('meta[property="og:url"]', "content", location.origin + location.pathname + location.search);
  set('meta[property="og:title"]', "content", t);
  set('meta[name="twitter:title"]', "content", t);
}

/** Mark the links that stand for the current page (data-match lists their paths). */
function markNav(): void {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  document.querySelectorAll<HTMLAnchorElement>("[data-match]").forEach((a) => {
    const here = a.dataset.match!.split(" ").some((m) => m === path || (m !== "/" && path.startsWith(`${m}/`)));
    if (here) a.setAttribute("aria-current", a.pathname === path ? "page" : "true");
    else a.removeAttribute("aria-current");
  });
  document.querySelector(".site-header .search")!.classList.toggle("is-off", ["/omnisearch", "/search", "/transcripts"].includes(path));
}

/** The link that was followed is gone. Keyboards and screen readers go on from the same control
 *  if the new view has it too (sorting, filters), or from the heading. */
function moveFocus(control?: string): void {
  const again = control && [...app.querySelectorAll<HTMLElement>("[data-stay]")].find((el) => el.textContent === control);
  const target = again || app.querySelector("h1");
  if (!target) return;
  if (!again) target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

let shown = ""; // path of the view on screen

/** The cover of the show at `path` in the view on screen: on its own page or on its card. */
function coverOf(path: string): HTMLElement | null {
  if (shown === path) return app.querySelector(".show__cover");
  const link = [...app.querySelectorAll<HTMLAnchorElement>(".show-card__link, .resume__text a")].find((a) => a.pathname === path);
  return link?.closest(".show-card, .resume__item")?.querySelector<HTMLElement>(".cover") ?? null;
}

/** Replace the view: `paint` draws it, or returns false when a newer navigation has overtaken it.
 *  Between a list and a show, the cover travels from one to the other in browsers with view
 *  transitions; everywhere else this only paints. */
async function swap(paint: () => boolean): Promise<void> {
  const path = location.pathname;
  const update = () => {
    if (paint()) shown = path;
  };
  const show = [path, shown].find((p) => p.startsWith("/show/"));
  const from = show ? coverOf(show) : null;
  const box = from?.getBoundingClientRect();
  const visible = box && box.bottom > 0 && box.top < innerHeight;
  if (!show || !from || !visible || calm.matches || !("startViewTransition" in document)) {
    return update();
  }
  let to: HTMLElement | null = null;
  from.style.viewTransitionName = "cover";
  const move = document.startViewTransition(() => {
    update();
    to = coverOf(show);
    if (to) to.style.viewTransitionName = "cover";
  });
  move.ready.catch(() => {}); // skipped (another one started, the tab is hidden): only the motion is lost
  void move.finished.finally(() => to?.style.removeProperty("view-transition-name"));
  await move.updateCallbackDone;
}

let token = 0;
/** Draw the view for the current URL, scrolled to `y` (a place to come back to) or to the top.
 *  `control` is the text of the sort or filter link that caused it. */
async function render(y = 0, control?: string): Promise<void> {
  const mine = ++token;
  app.setAttribute("aria-busy", "true");
  closePlayer(false); // the phone's full screen would hide the new view
  markNav();
  try {
    const view = await resolve();
    if (mine !== token) return; // a newer navigation superseded this one
    document.title = `${view.title} — rozhlas.org`;
    updateMeta(view.title); // keep canonical/og:url/title in step with the SPA view
    await swap(() => {
      if (mine !== token) return false;
      app.innerHTML = view.html;
      syncNowPlaying(); // re-mark the now-playing díl in the freshly rendered view
      window.scrollTo(0, y);
      return true;
    });
    if (mine !== token) return;
    if (mine > 1) moveFocus(control); // not on the first load, where nobody has moved yet
    finishShow(); // tint the show page after its cover
    loadResumeCovers();
    void loadSimilar(); // lazily fill "Podobné pořady" if this view has the mount
    void mountOffline(); // lazily fill the detail page's download control
    document.getElementById("auth-pw")?.focus(); // /auth: focus the password field
  } catch (err) {
    if (mine !== token) return;
    shown = "";
    app.innerHTML = `<section>${emptyState("Nepodařilo se načíst data", "Zkontrolujte připojení a zkuste to znovu. Stažené pořady hrají i bez něj.", { href: location.pathname + location.search, label: "Zkusit znovu" }, "h1")}</section>`;
    console.error(err);
  } finally {
    if (mine === token) app.removeAttribute("aria-busy");
  }
}

function navigate(url: string, control?: string) {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin) {
    location.href = url;
    return;
  }
  keepScroll();
  document.querySelector<HTMLFormElement>(".site-header .search")!.reset(); // the query moves on with the view
  const next = target.pathname + target.search;
  // The same address again (a tab tapped twice, a retry) refreshes the view, it isn't a new step back.
  if (next === location.pathname + location.search) history.replaceState({}, "", next);
  else history.pushState({}, "", next);
  void render(control ? scrollY : 0, control);
}

// Views are drawn after a fetch, too late for the browser's own scroll restoration. So each
// history entry keeps its position, and going back to a list ends where you left it.
history.scrollRestoration = "manual";
let scrollT: ReturnType<typeof setTimeout> | undefined;
function keepScroll(): void {
  clearTimeout(scrollT);
  if (app.hasAttribute("aria-busy")) return; // on screen is still the view before this one
  try {
    history.replaceState({ ...history.state, y: Math.round(scrollY) }, "");
  } catch {
    /* Safari limits how often this may be called */
  }
}
window.addEventListener(
  "scroll",
  () => {
    clearTimeout(scrollT);
    scrollT = setTimeout(keepScroll, 150);
  },
  { passive: true },
);

// Intercept internal link clicks.
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  const href = a.getAttribute("href");
  if (!href || a.target === "_blank" || a.hasAttribute("download")) return;
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) return; // external (e.g. IPFS gateway) — let it through
  e.preventDefault();
  // Sorting or filtering changes the list under the control, so the page stays where it is.
  navigate(url.pathname + url.search, a.hasAttribute("data-stay") ? a.textContent! : undefined);
});

// Intercept GET forms (header search + omnisearch) for SPA navigation.
// The unlock form (/auth): check the password client-side, unlock forever, go home.
document.addEventListener("submit", (e) => {
  const form = e.target as HTMLFormElement;
  if (form.id !== "auth-form") return;
  e.preventDefault();
  const input = form.querySelector<HTMLInputElement>("#auth-pw");
  if (!input) return;
  void checkPassword(input.value).then((ok) => {
    if (ok) {
      setAuthed(); // removes html.no-play
      navigate("/"); // re-render restores the play controls (they read the flag live)
    } else {
      document.getElementById("auth-err")?.removeAttribute("hidden");
      input.setAttribute("aria-invalid", "true");
      input.select();
      input.focus();
    }
  });
});

document.addEventListener("submit", (e) => {
  const form = e.target as HTMLFormElement;
  if (form.id === "auth-form") return; // handled above
  if (form.method.toLowerCase() !== "get") return;
  const action = new URL(form.getAttribute("action") || "/", location.href);
  if (action.origin !== location.origin) return;
  e.preventDefault();
  const data = new FormData(form);
  const params = new URLSearchParams();
  for (const [k, v] of data.entries()) if (typeof v === "string" && v.trim()) params.set(k, v);
  const qs = params.toString();
  navigate(action.pathname + (qs ? `?${qs}` : ""));
});

window.addEventListener("popstate", () => {
  clearTimeout(scrollT); // its position belongs to the entry we've just left
  void render((history.state as { y?: number } | null)?.y);
});

// The name filter waits behind an icon on a phone.
document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>(".filter-toggle");
  if (!btn) return;
  const form = document.getElementById("filter")!;
  const open = form.classList.toggle("is-open");
  btn.setAttribute("aria-expanded", String(open));
  if (open) form.querySelector("input")!.focus();
});

// A cover that can't be loaded gives way to the placeholder (error events don't bubble).
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.closest(".cover")) img.remove();
}, true);

// "Vymazat" of the history, the favourites and the past searches (two-step confirm, then re-render).
document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".history-clear, .fav-clear, .search-clear");
  if (!btn) return;
  if (btn.dataset.confirm === "1") {
    if (btn.classList.contains("fav-clear")) clearFavourites();
    else if (btn.classList.contains("search-clear")) clearSearches();
    else clearHistory();
    void render();
  } else {
    btn.dataset.confirm = "1";
    btn.textContent = "Opravdu vymazat?";
  }
});

// Save/unsave a show ("Oblíbené"). The button carries the card fields on data-*, so
// no fetch. The star flips in place; on the Oblíbené page the card drops out.
document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".fav-toggle");
  if (!btn) return;
  e.preventDefault();
  const d = btn.dataset;
  if (!d.slug) return;
  const nowFav = toggleFavourite({
    slug: d.slug,
    title: d.title ?? d.slug,
    showName: d.showname || null,
    source: d.source ?? "",
    publishedAt: d.publishedat || null,
    durationSec: d.durationsec ? Number(d.durationsec) : null,
    artworkUrl: d.artwork || null,
    streamable: d.streamable === "1",
    streamablePartCount: Number(d.streamableparts ?? "0"),
    plays: Number(d.plays ?? "0"),
    displays: Number(d.displays ?? "0"),
  });
  if (location.pathname.replace(/\/+$/, "") === "/oblibene") {
    void render(scrollY); // no fetch, and the list stays where it was
    return;
  }
  btn.setAttribute("aria-pressed", String(nowFav));
  setIcon(btn, nowFav ? "star-on" : "star");
  const t = nowFav ? "Odebrat z oblíbených" : "Přidat do oblíbených";
  btn.setAttribute("aria-label", t);
  btn.setAttribute("title", t);
});

// (Play counting lives in player.ts now — it records once per track start using
// the playing track's slug, which is reliable across the single shared <audio>.)

// Theme switcher (System/Light/Dark) — pre-paint script in Base.astro already set the theme.
initTheme();

// Persist/restore per-díl playback progress (capture-phase, covers re-rendered audio).
wireAudioProgress();
// Persistent bottom player (lives in the shell, survives navigation).
initPlayer(followPlayer);
// "Rozposlouchané": swiping a row away. Search fields: past searches while typing.
wireResume();
wireSearches();
// Lazy "Přepis" disclosure on show detail pages.
wireTranscript();
// PWA: register the app-shell service worker + opt-in install link.
initPwa();
// Offline downloads: the show page's "Stáhnout" control + Stažené removals.
initOffline(() => void render(scrollY));
// "Načíst další" on omnisearch — append the next page of results in place.
wireOmniMore();

// Hidden unlock entry: press-and-hold the logo for 3s → /auth. A short tap still goes
// home. Pointer events cover mouse + touch; a capture-phase click swallows the click the
// hold would otherwise turn into a home-nav.
(function wireLogoUnlock() {
  const brand = document.querySelector<HTMLElement>(".site-header__brand");
  if (!brand) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let held = false;
  let sx = 0;
  let sy = 0;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  brand.addEventListener("pointerdown", (e) => {
    held = false;
    sx = e.clientX;
    sy = e.clientY;
    cancel();
    timer = setTimeout(() => {
      held = true;
      navigate("/auth");
    }, 3000);
  });
  brand.addEventListener("pointermove", (e) => {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); // a drag/scroll, not a hold
  });
  brand.addEventListener("pointerup", cancel);
  brand.addEventListener("pointerleave", cancel);
  brand.addEventListener("pointercancel", cancel);
  brand.addEventListener(
    "click",
    (e) => {
      if (held) {
        e.preventDefault();
        e.stopImmediatePropagation(); // don't also navigate home
        held = false;
      }
    },
    true,
  );
  brand.addEventListener("contextmenu", (e) => e.preventDefault());
})();

void render((history.state as { y?: number } | null)?.y); // a reload stays in place too
