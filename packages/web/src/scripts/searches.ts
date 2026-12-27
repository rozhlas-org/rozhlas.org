// What was searched for, kept in this browser only. An empty search page lists it, and every
// search field offers it while typing.

import { attr, countOf, esc } from "./format.ts";
import { icon, tip } from "./icons.ts";
import { announce } from "./notice.ts";

const NS = "rozhlas:searches:v1";
const CAP = 50;
const SHOWN = 6;

function read(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(NS) || "[]") as unknown;
    return Array.isArray(v) ? v.filter((q): q is string => typeof q === "string") : [];
  } catch {
    return [];
  }
}

function write(list: string[]): void {
  try {
    localStorage.setItem(NS, JSON.stringify(list));
  } catch {
    /* private mode / quota exceeded: only the suggestions are lost */
  }
}

/** Only the words, without case and accents, so that "capek" finds "Karel Čapek". */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Keep a search that found something. A repeated one moves to the front. */
export function rememberSearch(q: string): void {
  const text = q.trim().replace(/\s+/g, " ");
  if (!fold(text) || text.length > 120) return;
  write([text, ...read().filter((old) => fold(old) !== fold(text))].slice(0, CAP));
}

export function forgetSearch(q: string): void {
  write(read().filter((old) => old !== q));
}

export function clearSearches(): void {
  write([]);
}

/** Past searches to offer for the text in a field, the latest first: those that begin with it,
 *  then those with a word that does. Untouched text (`typed` false) doesn't narrow them. */
export function pastSearches(value = "", typed = true): string[] {
  const now = fold(value);
  const want = typed ? now : "";
  const rest = read().filter((q) => fold(q) !== now);
  const begin = rest.filter((q) => fold(q).startsWith(want));
  const within = rest.filter((q) => !begin.includes(q) && fold(q).includes(` ${want}`));
  return [...begin, ...within].slice(0, SHOWN);
}

function rows(items: string[], action: string): string {
  return items
    .map(
      (q) =>
        `<li><a href="${attr(`${action}?q=${encodeURIComponent(q)}`)}">${icon("history", "icon--s")}<span>${esc(q)}</span></a>` +
        `<button class="icon-btn" type="button" data-forget="${attr(q)}" aria-label="${attr(`Odebrat z hledaných: ${q}`)}">${tip("Odebrat z hledaných", icon("close", "icon--s"))}</button></li>`,
    )
    .join("");
}

/** The list on an empty search page, or "" when nothing was searched for yet. */
export function searchedBefore(action: string): string {
  const items = pastSearches();
  if (!items.length) return "";
  return (
    `<div class="recent"><div class="recent__head"><h2>Nedávno hledané</h2><button class="btn btn--danger search-clear" type="button">Vymazat</button></div>` +
    `<ul role="list">${rows(items, action)}</ul></div>`
  );
}

const FORM = 'form[action="/omnisearch"], form[action="/transcripts"]';

/** Offer past searches for what's in the form's field: in the search page's list if it's there,
 *  otherwise in a list that drops down from the field. */
function offer(form: HTMLFormElement): void {
  const input = form.querySelector("input")!;
  const html = rows(pastSearches(input.value, input.value !== input.defaultValue), form.getAttribute("action")!);
  const page = form.parentElement!.querySelector<HTMLElement>(".recent");
  if (page) {
    page.hidden = !html;
    page.querySelector("ul")!.innerHTML = html;
    return;
  }
  let drop = form.querySelector<HTMLElement>(".recent-drop");
  if (!drop) {
    drop = document.createElement("ul");
    drop.className = "drop recent-drop";
    drop.setAttribute("role", "list");
    drop.hidden = true;
    drop.setAttribute("aria-label", "Nedávno hledané");
    form.append(drop);
  }
  const opens = drop.hidden && html;
  drop.innerHTML = html;
  drop.hidden = !html;
  if (opens) announce(`Pod polem: ${countOf(drop.children.length, "nedávné hledání", "nedávná hledání", "nedávných hledání")}`);
}

/** Only hidden: taking a focused link out of the page would fire focusout and close it again. */
const closeDrop = (): void => document.querySelectorAll<HTMLElement>(".recent-drop").forEach((drop) => (drop.hidden = true));

/** Install the delegated handlers once at startup. */
export function wireSearches(): void {
  const formOf = (e: Event) => (e.target as Element).closest<HTMLFormElement>(FORM);
  const isField = (e: Event) => (e.target as Element).matches("input");

  for (const type of ["focusin", "input", "click"]) {
    document.addEventListener(type, (e) => {
      const form = formOf(e);
      if (form && isField(e)) offer(form);
    });
  }
  document.addEventListener("focusout", (e) => {
    if (!formOf(e)?.contains((e as FocusEvent).relatedTarget as Node | null)) closeDrop();
  });
  // On the way to the results a phone's keyboard needn't cover the page.
  const leave = (form: HTMLFormElement) => {
    closeDrop();
    form.querySelector("input")!.blur();
  };
  document.addEventListener("submit", (e) => {
    const form = formOf(e);
    if (form) leave(form);
  });
  // Pressing in the list must not take the focus from the field, or it would close first.
  document.addEventListener("mousedown", (e) => {
    if ((e.target as Element).closest(".recent-drop")) e.preventDefault();
  });

  document.addEventListener("click", (e) => {
    const t = e.target as Element;
    const pick = t.closest(".recent-drop a"); // the router opens the results
    if (pick) {
      const form = pick.closest("form")!;
      form.querySelector("input")!.value = pick.textContent!;
      return leave(form);
    }
    const btn = t.closest<HTMLElement>("[data-forget]");
    if (!btn) return;
    const drop = btn.closest(".recent-drop");
    const form = (drop ?? btn.closest("section")!.querySelector("form")!).closest("form")!;
    const input = form.querySelector("input")!;
    const at = [...btn.closest("ul")!.querySelectorAll("[data-forget]")].indexOf(btn);
    const focused = btn === document.activeElement;
    forgetSearch(btn.dataset.forget!);
    if (focused && drop) input.focus(); // the list would close when the focused button goes
    offer(form);
    if (!focused) return;
    // a keyboard goes on from the row that took its place
    const left = form.parentElement!.querySelectorAll<HTMLElement>("[data-forget]");
    (left[Math.min(at, left.length - 1)] ?? input).focus();
  });

  // Arrows walk between the field and the list under it, Escape closes it, typing goes on.
  document.addEventListener("keydown", (e) => {
    const form = formOf(e);
    const drop = form?.querySelector(".recent-drop:not([hidden])");
    if (!form || !drop) return;
    const input = form.querySelector("input")!;
    const stops = [input, ...drop.querySelectorAll<HTMLElement>("a")];
    const at = stops.indexOf((e.target as Element).closest<HTMLElement>("li")?.querySelector("a") ?? input);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      stops[(at + (e.key === "ArrowDown" ? 1 : -1) + stops.length) % stops.length]!.focus();
    } else if (e.key === "Escape") {
      e.preventDefault(); // it would also clear the field
      input.focus();
      closeDrop();
    } else if (at > 0 && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === "Backspace")) {
      if (e.key === " " && (e.target as Element).matches("button")) return; // a space presses it
      input.focus();
    }
  });
}
