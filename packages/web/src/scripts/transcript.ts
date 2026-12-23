// The transcript on a show's page: a button that loads and shows it. Clicking the text, or a time in
// it, plays from there. And the buttons that share the page.

import type { ShowTranscriptPart } from "./api.ts";
import { attr } from "./format.ts";
import { icon } from "./icons.ts";
import { authActive, isAuthed, withUnlock } from "./auth.ts";
import { announce } from "./notice.ts";
import { findTranscript } from "./offline.ts";
import { clickedSec, transcriptHtml, wireAim } from "./paragraphs.ts";
import { playFromSlug } from "./player.ts";

const cache = new Map<string, ShowTranscriptPart[]>();

/** Copy text with a secure-context clipboard API, falling back to execCommand. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const focused = document.activeElement as HTMLElement | null;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    focused?.focus({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}

/** Small share row (copy the link, the system's share sheet), always visible on a show's page. */
export function shareRow(slug: string): string {
  const url = `${location.origin}/show/${encodeURIComponent(slug)}`;
  const btn = (attrs: string, ico: string, label: string) =>
    `<button class="btn btn--quiet" type="button" ${attrs}>${ico}<span>${label}</span></button>`;
  const copy = btn(`data-share-copy data-url="${attr(url)}"`, icon("link", "icon--s"), "Kopírovat odkaz");
  // Native share only where the OS sheet exists (mobile) — no dead button on desktop.
  const native =
    typeof navigator !== "undefined" && "share" in navigator
      ? btn(`data-share-native data-url="${attr(url)}"`, icon("share", "icon--s"), "Sdílet")
      : "";
  // Gate on + this device unlocked → offer the link "s odemčením": when pressed, both
  // buttons above share a URL that unlocks playback for the recipient straight away.
  const unlock =
    authActive() && isAuthed()
      ? btn(`data-share-unlock aria-pressed="false" title="Kdo odkaz otevře, může rovnou přehrávat"`, icon("unlock", "icon--s"), "Odemčený")
      : "";
  return `<div class="share" role="group" aria-label="Sdílení">${copy}${native}${unlock}</div>`;
}

const partId = (p: ShowTranscriptPart): string => String(p.partIdx ?? "single");

/** One text, or tabs with a text for each díl. */
function renderTranscript(parts: ShowTranscriptPart[]): string {
  if (!parts.length) return `<p class="muted">Přepis není k dispozici.</p>`;
  if (parts.length === 1) return `<div class="tx-panel" data-part="${partId(parts[0]!)}">${transcriptHtml(parts[0]!)}</div>`;
  const tabs = parts.map((p, i) => `<button class="chip" type="button" role="tab" id="tx-tab-${i}" aria-controls="tx-panel">${p.partIdx == null ? "Díl" : `${p.partIdx}. díl`}</button>`);
  return `<div class="chips transcript-nav" role="tablist" aria-label="Díly">${tabs.join("")}</div><div class="tx-panel" id="tx-panel" role="tabpanel"></div>`;
}

function pickTab(tab: HTMLElement): void {
  const tabs = [...tab.parentElement!.children] as HTMLElement[];
  const at = tabs.indexOf(tab);
  tabs.forEach((el, i) => {
    el.classList.toggle("is-active", i === at);
    el.setAttribute("aria-selected", String(i === at));
    el.tabIndex = i === at ? 0 : -1;
  });
  const part = cache.get(tab.closest<HTMLElement>(".transcript")!.dataset.slug!)![at]!;
  const panel = document.getElementById("tx-panel")!;
  panel.setAttribute("aria-labelledby", tab.id);
  panel.dataset.part = partId(part);
  panel.innerHTML = transcriptHtml(part);
  panel.scrollTop = 0;
}

/** Install the delegated handlers once at startup. */
export function wireTranscript(): void {
  document.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".transcript-toggle");
    if (!btn || btn.getAttribute("aria-busy") === "true") return;
    const box = btn.closest<HTMLElement>(".transcript")!;
    const body = box.querySelector<HTMLElement>(".transcript-body")!;
    const slug = box.dataset.slug!;
    const label = btn.querySelector("span")!;
    const show = (open: boolean) => {
      body.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      label.textContent = open ? "Skrýt přepis" : "Zobrazit přepis";
    };
    if (body.dataset.loaded) return show(body.hidden);

    label.textContent = "Načítám…";
    btn.setAttribute("aria-busy", "true"); // disabling it would take the focus away
    try {
      if (!cache.has(slug)) cache.set(slug, await findTranscript(slug));
      body.innerHTML = renderTranscript(cache.get(slug)!);
      body.dataset.loaded = "1";
      const tab = body.querySelector<HTMLElement>("[role=tab]");
      if (tab) pickTab(tab);
      show(true);
    } catch {
      body.innerHTML = `<p class="muted">Přepis se nepodařilo načíst.</p>`;
      body.hidden = false;
      label.textContent = "Zkusit znovu";
      announce("Přepis se nepodařilo načíst");
    } finally {
      btn.removeAttribute("aria-busy");
    }
  });

  // Tabs: a click, or arrows from the picked one (it is the only one Tab stops at).
  document.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>(".transcript [role=tab]");
    if (tab) pickTab(tab);
  });
  document.addEventListener("keydown", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>(".transcript [role=tab]");
    if (!tab || e.ctrlKey || e.metaKey || e.altKey) return;
    const tabs = [...tab.parentElement!.children] as HTMLElement[];
    const at = tabs.indexOf(tab);
    const to = { ArrowRight: tabs[at + 1] ?? tabs[0], ArrowLeft: tabs.at(at - 1), Home: tabs[0], End: tabs.at(-1) }[e.key];
    if (!to) return;
    e.preventDefault();
    pickTab(to);
    to.focus();
  });

  document.addEventListener("click", (e) => {
    const panel = (e.target as HTMLElement).closest<HTMLElement>(".tx-panel");
    const sec = panel ? clickedSec(e) : undefined;
    if (sec != null) void playFromSlug(panel!.closest<HTMLElement>(".transcript")!.dataset.slug!, panel!.dataset.part!, sec);
  });
  wireAim();

  // Share row under the transcript: copy-link (with feedback) + native OS share, and the
  // "Odemčený" toggle that switches both to the unlocking link.
  document.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement;
    const toggle = t.closest<HTMLButtonElement>("[data-share-unlock]");
    if (toggle) {
      toggle.setAttribute("aria-pressed", String(toggle.getAttribute("aria-pressed") !== "true"));
      return;
    }
    const b = t.closest<HTMLButtonElement>("[data-share-copy],[data-share-native]");
    if (!b) return;
    const unlocked = b.closest(".share")?.querySelector('[data-share-unlock][aria-pressed="true"]');
    const base = b.dataset.url ?? location.href;
    const url = unlocked ? withUnlock(base) : base;
    if (b.hasAttribute("data-share-native")) {
      try {
        await navigator.share({ title: document.title, url });
      } catch {
        /* user cancelled / unsupported — no-op */
      }
      return;
    }
    if (await copyText(url)) {
      const lbl = b.querySelector("span")!;
      lbl.textContent = "Zkopírováno";
      announce("Odkaz zkopírován");
      setTimeout(() => (lbl.textContent = "Kopírovat odkaz"), 1500);
    }
  });
}
