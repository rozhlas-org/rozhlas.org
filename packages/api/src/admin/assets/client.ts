// The admin in a browser: actions without a page reload, search as you type, a question before
// deleting, a fresh overview. The pages are complete without it. Bundled by ../assets.ts.
import { countOf, countShows } from "../../../../web/src/scripts/format.ts";
import { initTheme } from "../../../../web/src/scripts/theme.ts";

const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document) => [...root.querySelectorAll<T>(selector)];
const media = (query: string) => matchMedia(query).matches;

initTheme();

// ---- what the last action said ----

const said = $("#said");
if (said?.firstElementChild) said.replaceChildren(...said.children); // a screen reader reads only what's new in there

function sayError(text: string): void {
  if (said?.textContent === text) return;
  const p = document.createElement("p");
  p.className = "said said--error";
  p.textContent = text;
  said?.replaceChildren(p);
}

/** Without what was said, so that a reload doesn't say it again. */
function forgetSaid(url: URL): URL {
  url.searchParams.delete("flash");
  url.searchParams.delete("error");
  return url;
}
if (location.search) history.replaceState(history.state, "", forgetSaid(new URL(location.href)));

// ---- swapping: the server draws every state of a page, here only what differs is replaced ----

/** Make `cur` look like `next` and touch nothing else, so pictures don't blink and what's open
 *  stays open. Another id means another thing, which is replaced whole. */
function morph(cur: Element, next: Element): void {
  if (cur.isEqualNode(next)) return;
  if (cur.nodeName !== next.nodeName || cur.id !== next.id) return cur.replaceWith(next);
  for (const { name, value } of [...next.attributes]) if (cur.getAttribute(name) !== value) cur.setAttribute(name, value);
  for (const { name } of [...cur.attributes]) if (name !== "open" && !next.hasAttribute(name)) cur.removeAttribute(name);
  const [a, b] = [[...cur.childNodes], [...next.childNodes]];
  if (a.length !== b.length || a.some((n, i) => n.nodeName !== b[i]!.nodeName)) return cur.replaceChildren(...b);
  a.forEach((n, i) => (n instanceof Element ? morph(n, b[i] as Element) : n.nodeValue === b[i]!.nodeValue || (n.nodeValue = b[i]!.nodeValue)));
}

function draw(page: Document, url: string): void {
  const active = document.activeElement;
  const [id, part] = [active?.id, active?.closest("[data-live]")?.id];
  for (const cur of $$("[data-live]")) {
    const next = page.getElementById(cur.id);
    if (!next) continue;
    if (cur === said) cur.replaceChildren(...document.importNode(next, true).childNodes); // the same words again are news too
    else morph(cur, document.importNode(next, true));
  }
  history.replaceState(null, "", forgetSaid(new URL(url)));
  if (!part || document.activeElement === active) return;
  // The focused thing was redrawn. At the end of a list its button is off, so take the other one;
  // when it's gone, stay around.
  const same = id ? document.getElementById(id) : null;
  const target = same instanceof HTMLButtonElement && same.disabled ? $("button:enabled", same.form!) : same;
  const around = document.getElementById(part)!;
  if (!target) around.tabIndex = -1;
  (target ?? around).focus({ preventScroll: true });
}

async function load(url: string, init: RequestInit): Promise<void> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  // Logged out, or the thing is gone: go where the server sends us.
  if (new URL(res.url).pathname !== location.pathname) return location.assign(res.url);
  const page = new DOMParser().parseFromString(await res.text(), "text/html");
  init.signal?.throwIfAborted();
  if (init.method === "POST" && "startViewTransition" in document && !media("(prefers-reduced-motion: reduce)"))
    await document.startViewTransition(() => draw(page, res.url)).updateCallbackDone;
  else draw(page, res.url);
}

let turn: Promise<unknown> = Promise.resolve();
let lookup: AbortController | undefined;

/** One request at a time, so an old answer never draws over a newer one. Looking something up gives
 *  way to whatever comes next; an action is always seen through. False when it didn't work out. */
async function swap(url: string, body?: URLSearchParams): Promise<boolean> {
  lookup?.abort();
  const init = body ? { method: "POST", body } : { signal: (lookup = new AbortController()).signal };
  const mine = turn.then(() => load(url, init));
  turn = mine.catch(() => {});
  try {
    await mine;
    return true;
  } catch (err) {
    if ((err as Error).name === "AbortError") return true;
    console.error(err);
    return false;
  }
}

const attempt = async (work: Promise<boolean>) => (await work) || sayError("Nepovedlo se to, server neodpovídá. Zkuste to za chvíli.");

let typing = 0;
async function search(form: HTMLFormElement): Promise<void> {
  clearTimeout(typing);
  const url = new URL(form.action);
  const q = String(new FormData(form).get("q")).trim();
  url.search = q ? String(new URLSearchParams({ q })) : "";
  await attempt(swap(url.href));
  // On a phone the results would come up under the keyboard.
  const screen = window.visualViewport?.height ?? innerHeight;
  if (form.getBoundingClientRect().bottom > screen / 2) form.scrollIntoView({ block: "start", behavior: media("(prefers-reduced-motion: reduce)") ? "auto" : "smooth" });
}

for (const form of $$<HTMLFormElement>('form[data-swap="typing"]'))
  form.addEventListener("input", () => {
    clearTimeout(typing);
    typing = window.setTimeout(() => search(form), 250);
  });

document.addEventListener("click", (e) => {
  const link = (e.target as Element).closest<HTMLAnchorElement>("a[data-swap]");
  if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  void attempt(swap(link.href));
});

// ---- forms: a question first, no sending twice, no reload where the answer can be swapped in ----

const sent = new Set<HTMLFormElement>();
addEventListener("pageshow", () => sent.clear()); // back from the next page

document.addEventListener("submit", async (e) => {
  const form = e.target as HTMLFormElement;
  if (form.method === "dialog") return;
  if (form.dataset.confirm && !form.dataset.confirmed) {
    e.preventDefault();
    return ask(form);
  }
  delete form.dataset.confirmed;
  if (form.dataset.swap !== undefined) e.preventDefault();
  if (form.method === "get") {
    if (media("(pointer: coarse)")) (document.activeElement as HTMLElement).blur(); // puts the keyboard away
    return search(form);
  }
  if (sent.has(form)) return e.preventDefault(); // a double click
  if (form.dataset.swap === undefined) return void sent.add(form);
  if (!form.matches(".move")) sent.add(form); // moving something by three is three clicks
  await attempt(swap(form.action, new URLSearchParams(new FormData(form, e.submitter) as never)));
  sent.delete(form);
});

function ask(form: HTMLFormElement): void {
  const dialog = $<HTMLDialogElement>("#confirm")!;
  $("#confirm-title")!.textContent = form.dataset.confirm!;
  $("#confirm-text")!.textContent = form.dataset.consequence!;
  $("#confirm-yes")!.textContent = form.dataset.label!;
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "yes") return;
    form.dataset.confirmed = "yes";
    form.requestSubmit();
  };
  dialog.showModal();
}
// A tap beside the dialog closes it; one inside always lands on something in it.
$("#confirm")?.addEventListener("click", (e) => e.target === e.currentTarget && (e.target as HTMLDialogElement).close());

// ---- a picked picture is shown before it's uploaded ----

document.addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.dataset.preview && input.files?.[0];
  if (!file) return;
  const img = new Image();
  img.src = URL.createObjectURL(file);
  img.alt = "";
  document.getElementById(input.dataset.preview!)!.replaceChildren(img);
});

// ---- the rubrics of a category ----

const picks = $("#picks");
if (picks) {
  const boxes = $$<HTMLInputElement>("input[name=programme]", picks);
  const filter = $<HTMLInputElement>("#picks-filter")!;
  const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  filter.closest("label")!.hidden = false;
  filter.addEventListener("input", () => {
    const q = plain(filter.value.trim());
    let any = false;
    for (const box of boxes) {
      const match = plain(box.value).includes(q);
      box.closest("li")!.hidden = !match;
      any ||= match;
    }
    $("#picks-none")!.hidden = any;
  });
  filter.addEventListener("keydown", (e) => e.key === "Enter" && e.preventDefault()); // not the form's Save
  picks.addEventListener("change", () => {
    const on = boxes.filter((b) => b.checked);
    $("#picks-sum")!.textContent = `Vybráno ${countOf(on.length, "rubrika", "rubriky", "rubrik")}\u00a0· ${countShows(on.reduce((n, b) => n + Number(b.dataset.shows), 0))}`;
    const published = $<HTMLInputElement>("#published")!;
    published.disabled = !on.length && !published.checked;
    const hint = $("#published-hint");
    if (hint) hint.hidden = !!on.length;
  });
}

// ---- the job board: names for its buttons that only have an icon ----

const board = $("#root");
if (board) {
  const tools = ["Údaje o Redisu", "Na celou obrazovku", "Nastavení"]; // in its header, in this order
  new MutationObserver(() => {
    for (const button of $$("button:not([aria-label])", board)) {
      if (button.innerText) continue;
      const tooltip = button.closest<HTMLElement>("[data-title]")?.dataset.title;
      const own = button.ariaHasPopup ? "Další akce" : button.matches('[class*="copyBtn-"]') ? "Zkopírovat" : tools[$$("header ul button", board).indexOf(button)];
      if (tooltip ?? own) button.ariaLabel = tooltip ?? own!;
      if (own && !tooltip) button.title = own;
    }
  }).observe(board, { childList: true, subtree: true });
}

// ---- the overview ----

const overview = $("[data-refresh]");
if (overview) {
  const refresh = async () => {
    if (!document.hidden && !(await swap(location.href))) sayError(`Server neodpovídá. ${$("#fresh")!.textContent}.`);
  };
  setInterval(refresh, Number(overview.dataset.refresh) * 1000);
  document.addEventListener("visibilitychange", refresh);

  // The nearest long tick within reach of the pointer says what it is.
  const point = (e: PointerEvent) => {
    const tip = $(".runs__tip");
    const plot = (e.target as Element).closest(".runs__plot");
    if (!tip) return;
    const box = plot?.getBoundingClientRect() ?? new DOMRect();
    const place = (tick: SVGLineElement) => (tick.x1.baseVal.valueInSpecifiedUnits / 100) * box.width;
    const far = (tick: SVGLineElement) => Math.abs(place(tick) - (e.clientX - box.left));
    const near = plot && $$<SVGLineElement>("[data-tip]", plot).filter((t) => far(t) < 24).sort((a, b) => far(a) - far(b))[0];
    tip.hidden = !near;
    if (!near) return;
    tip.textContent = near.dataset.tip!;
    tip.style.left = `${Math.max(0, Math.min(box.width - tip.offsetWidth, place(near) - tip.offsetWidth / 2))}px`;
  };
  overview.addEventListener("pointermove", point);
  overview.addEventListener("pointerdown", point);
}
