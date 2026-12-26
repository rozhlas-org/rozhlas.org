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
  loadRelated,
  omnisearchView,
  programmeView,
  programmesView,
  peopleView,
  personView,
  categoryGroupView,
  selectionView,
  recommendationsAllView,
  authView,
  showView,
  transcriptSearchView,
  wireOmniMore,
  favHint,
  type ViewResult,
} from "./views.ts";
import { accessibilityView } from "./accessibility.ts";
import { API_BASE } from "./api.ts";
import { fewTries, watchConnection } from "./connection.ts";
import { successor } from "./focus.ts";
import { splitTitle } from "./format.ts";
import { failureView, initOffline, mountOffline, savedShowsView } from "./offline-ui.ts";
import { playableShows } from "./offline.ts";
import { wireAudioProgress } from "./progress.ts";
import { clearHistory } from "./history.ts";
import { clearFavourites, toggleFavourite } from "./favourites.ts";
import { setIcon } from "./icons.ts";
import { closePlayer, initPlayer, syncNowPlaying } from "./player.ts";
import { followPlayer, mountResume, wireResume } from "./resume.ts";
import { clearSearches, wireSearches } from "./searches.ts";
import { calm } from "./motion.ts";
import { announce, confirmed, notice } from "./notice.ts";
import { wireTranscript } from "./transcript.ts";
import { initTheme } from "./theme.ts";
import { initPwa } from "./pwa.ts";
import { checkPassword, locked, setAuthed } from "./auth.ts";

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
  if (path === "/autori") return peopleView("author");
  if (path === "/ucinkujici") return peopleView("performer");
  if (path === "/historie") return historyView(params);
  if (path === "/oblibene") return favouritesView();
  if (path === "/co-k-poslechu") return recommendationsAllView(params);
  if (path === "/auth") return authView(params);
  if (path === "/stazene") return savedShowsView();
  if (path === "/pristupnost") return accessibilityView();

  const show = path.match(/^\/show\/(.+)$/);
  if (show) return showView(decodeSeg(show[1]));

  const programme = path.match(/^\/programme\/(.+)$/);
  if (programme) return programmeView(decodeSeg(programme[1]));

  const person = path.match(/^\/osoba\/(.+)$/);
  if (person) return personView(decodeSeg(person[1]), params);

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

/** What was in focus is gone with the old view. Keyboards and screen readers go on from `el`, or
 *  from the heading of the results or of the page. */
function moveFocus(el?: HTMLElement | null): void {
  const heading = app.querySelector<HTMLElement>("[data-focus] h2") ?? app.querySelector("h1");
  if (heading) heading.tabIndex = -1;
  (el ?? heading)?.focus({ preventScroll: true });
}

// A history entry keeps where its view was scrolled to and which link was followed from it, so
// going back returns to both. The link is known by its address, and by its order when the view
// has more of the same.
interface Entry {
  y?: number;
  from?: [href: string, nth: number];
}
const linksTo = (href: string): HTMLElement[] => [...app.querySelectorAll<HTMLElement>("a")].filter((a) => a.getAttribute("href") === href);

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
interface Arrival {
  /** Scrolled to here, a place to come back to; otherwise to the top. */
  y?: number;
  /** What gets the focus once the view is drawn, if it isn't the heading. */
  focus?: () => HTMLElement | null | undefined;
  /** The focus stays on the control that changed the view, so say what the view shows now. */
  stay?: boolean;
  /** Nobody asked for it, so nothing else changes. */
  quiet?: boolean;
}
/** Draw the view for the current URL. */
async function render({ y = 0, focus, stay, quiet }: Arrival = {}): Promise<void> {
  const mine = ++token;
  const slow = quiet ? [] : [setTimeout(() => announce("Načítám…"), 1000), setTimeout(() => void offerSaved(mine), 4000)];
  app.setAttribute("aria-busy", "true");
  if (!quiet) closePlayer(false); // the phone's full screen would hide the new view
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
    if (mine > 1) moveFocus(focus?.()); // not on the first load, where nobody has moved yet
    if (stay && view.say) announce(view.say);
    finishShow(); // tint the show page after its cover
    mountResume();
    void loadRelated(); // the rows below a show
    mountOffline(view.show); // the download control of a show's page
    document.getElementById("auth-pw")?.focus(); // /auth: focus the password field
  } catch (err) {
    console.error(err);
    const view = await failureView();
    const title = `${view.title} — rozhlas.org`;
    if (mine !== token || (quiet && (shown || document.title === title))) return; // or what is on the screen is as good
    shown = "";
    app.innerHTML = view.html;
    document.title = title;
    syncNowPlaying();
    mountOffline();
    if (mine > 1) moveFocus(quiet ? focus?.() : undefined);
  } finally {
    slow.forEach(clearTimeout);
    if (mine === token) app.removeAttribute("aria-busy");
  }
}

/** The signal is weak and the view isn't coming. What is on the device doesn't have to wait. */
async function offerSaved(mine: number): Promise<void> {
  if (locked() || !(await playableShows()).length || mine !== token || !app.hasAttribute("aria-busy")) return;
  notice("Připojení je slabé", { label: "Stažené", run: () => navigate("/stazene") });
}

/** Draw the view again in its place. The focus stays where it is, or on the same control. */
async function refresh(): Promise<void> {
  const had = document.activeElement as HTMLElement | null;
  const nameOf = (el: HTMLElement) => el.getAttribute("aria-label") ?? el.textContent;
  const name = had && app.contains(had) ? nameOf(had) : null;
  await render({ y: scrollY, quiet: true, focus: () => (name == null ? had : [...app.querySelectorAll<HTMLElement>("a, button")].find((el) => nameOf(el) === name)) });
}

// Back online: what couldn't be loaded, or was drawn only from what is on the device.
window.addEventListener("online", () =>
  fewTries(async () => {
    if (!app.querySelector("[data-stale]")) return true;
    if (!app.hasAttribute("aria-busy")) await refresh();
    return false;
  }),
);

/** Go to another view. `link` is what was followed, when it's in the present one. */
function navigate(url: string, link?: HTMLAnchorElement) {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin) {
    location.href = url;
    return;
  }
  const href = link?.getAttribute("href");
  keepPlace(href ? [href, linksTo(href).indexOf(link!)] : undefined);
  document.querySelector<HTMLFormElement>(".site-header .search")!.reset(); // the query moves on with the view
  const next = target.pathname + target.search;
  // The same address again (a tab tapped twice, a retry) refreshes the view, it isn't a new step back.
  if (next === location.pathname + location.search) history.replaceState({}, "", next);
  else history.pushState({}, "", next);
  // Sorting or filtering changes the list under the control, so the page stays where it is.
  if (!link?.hasAttribute("data-stay")) return void render();
  const label = link.textContent;
  void render({ y: scrollY, stay: true, focus: () => [...app.querySelectorAll<HTMLElement>("[data-stay]")].find((el) => el.textContent === label) });
}

// Views are drawn after a fetch, too late for the browser's own scroll restoration.
history.scrollRestoration = "manual";
let scrollT: ReturnType<typeof setTimeout> | undefined;
function keepPlace(from?: Entry["from"]): void {
  clearTimeout(scrollT);
  if (app.hasAttribute("aria-busy")) return; // on screen is still the view before this one
  try {
    history.replaceState({ y: Math.round(scrollY), from } satisfies Entry, "");
  } catch {
    /* Safari limits how often this may be called */
  }
}
window.addEventListener(
  "scroll",
  () => {
    clearTimeout(scrollT);
    scrollT = setTimeout(() => keepPlace((history.state as Entry | null)?.from), 150);
  },
  { passive: true },
);

/** A link within the page: to the heading of the content, to the player's main button or to a letter
 *  in a list. */
function skipTo(href: string): void {
  if (href === "#app") return moveFocus();
  if (href !== "#player") {
    const heading = document.getElementById(href.slice(1))!;
    heading.scrollIntoView();
    heading.tabIndex = -1;
    return heading.focus({ preventScroll: true });
  }
  const player = document.getElementById("player")!;
  const play = player.querySelector<HTMLButtonElement>("#player-toggle")!;
  player.tabIndex = -1; // with nothing to play the button can't take the focus
  (play.disabled ? player : play).focus({ preventScroll: true });
}

// Intercept internal link clicks.
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  const href = a.getAttribute("href");
  if (!href || a.target === "_blank" || a.hasAttribute("download")) return;
  if (href.startsWith("#")) {
    e.preventDefault();
    return skipTo(href);
  }
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) return; // external (e.g. IPFS gateway) — let it through
  e.preventDefault();
  navigate(url.pathname + url.search, app.contains(a) ? a : undefined);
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
      input.setAttribute("aria-describedby", "auth-err"); // only now, a hidden text would be read too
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
  const { y, from } = (history.state ?? {}) as Entry;
  void render({ y, focus: () => from && (linksTo(from[0])[from[1]] ?? linksTo(from[0])[0]) });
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
  if (!btn || !confirmed(e, btn)) return;
  if (btn.classList.contains("fav-clear")) clearFavourites();
  else if (btn.classList.contains("search-clear")) clearSearches();
  else clearHistory();
  announce("Vymazáno");
  void render();
});

/** Draw a list again after `btn` took its item out of it. It stays where it was, and so does the
 *  keyboard. */
function redraw(btn: HTMLElement, sel: string): void {
  const at = [...document.querySelectorAll(sel)].indexOf(btn);
  void render({ y: scrollY, focus: () => successor(sel, at) });
}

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
    announce(`Odebráno z oblíbených: ${splitTitle(d.title ?? d.slug).name}`);
    return redraw(btn, ".fav-toggle");
  }
  btn.setAttribute("aria-pressed", String(nowFav));
  setIcon(btn, nowFav ? "star-on" : "star");
  btn.querySelector("[title]")?.setAttribute("title", favHint(nowFav));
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
watchConnection(`${API_BASE}/healthz`);
// Offline downloads: the show page's "Stáhnout" control and the Stažené page.
initOffline(refresh, (btn) => redraw(btn, ".saved-list [data-act=remove]"));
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

void render({ y: (history.state as Entry | null)?.y }); // a reload stays in place too
