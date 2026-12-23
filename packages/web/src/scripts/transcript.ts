// Lazy "Přepis" disclosure on the show detail page. The toggle (rendered by
// views.showView when a transcript exists) fetches the transcript on first open
// and renders it as clickable segments — clicking one seeks the player to that
// moment (player.ts handles `.tx-seg`, same as transcript-search `.tx-hit`).

import { api, type ShowTranscriptPart } from "./api.ts";
import { attr, esc, formatDuration } from "./format.ts";
import { icon } from "./icons.ts";
import { authActive, isAuthed, withUnlock } from "./auth.ts";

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
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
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

/** Clickable, timestamped segments for one part's transcript text. */
function renderSegments(slug: string, p: ShowTranscriptPart): string {
  const part = p.partIdx == null ? "single" : String(p.partIdx);
  const source = p.segments.length ? p.segments : [{ start: 0, end: 0, text: p.text }];
  const segs = source
    .map((s) => {
      const at = Math.floor(s.start);
      return `<span class="tx-seg" role="button" tabindex="0" data-slug="${attr(slug)}" data-part="${attr(part)}" data-seek="${at}" title="Přehrát od ${esc(formatDuration(at))}">${esc(s.text)} </span>`;
    })
    .join("");
  return `<p class="transcript-text">${segs}</p>`;
}

function renderTranscript(slug: string, parts: ShowTranscriptPart[]): string {
  if (!parts.length) return `<p class="muted">Přepis není k dispozici.</p>`;
  // Single audio (or only one díl transcribed) → just the text, no submenu.
  if (parts.length === 1) {
    return `<div class="transcript-part">${renderSegments(slug, parts[0]!)}</div>`;
  }
  // Multi-part: a díl submenu; only the selected díl's transcript is shown, so the
  // page isn't a single huge wall of every part merged together.
  const label = (p: ShowTranscriptPart) => (p.partIdx == null ? "Díl" : `${p.partIdx}. díl`);
  const nav = parts
    .map(
      (p, i) =>
        `<button class="chip transcript-nav__item${i === 0 ? " is-active" : ""}" type="button" role="tab" aria-selected="${i === 0}" data-panel="${i}">${esc(label(p))}</button>`,
    )
    .join("");
  const panels = parts
    .map(
      (p, i) =>
        `<div class="transcript-panel" data-panel="${i}"${i === 0 ? "" : " hidden"}>${renderSegments(slug, p)}</div>`,
    )
    .join("");
  return `<div class="chips transcript-nav" role="tablist" aria-label="Díly přepisu">${nav}</div><div class="transcript-panels">${panels}</div>`;
}

/** Install the delegated handlers once at startup. */
export function wireTranscript(): void {
  document.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".transcript-toggle");
    if (!btn) return;
    const body = btn.closest(".transcript")?.querySelector<HTMLElement>(".transcript-body");
    const slug = btn.dataset.slug;
    const label = btn.querySelector("span");
    if (!body || !slug || !label) return;

    // Already rendered → just toggle visibility.
    if (body.dataset.loaded) {
      const open = !body.hidden;
      body.hidden = open;
      btn.setAttribute("aria-expanded", String(!open));
      label.textContent = open ? "Zobrazit přepis" : "Skrýt přepis";
      return;
    }

    label.textContent = "Načítám…";
    btn.disabled = true;
    try {
      let parts = cache.get(slug);
      if (!parts) {
        parts = (await api.showTranscript(slug)).parts;
        cache.set(slug, parts);
      }
      body.innerHTML = renderTranscript(slug, parts);
      body.dataset.loaded = "1";
      body.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      label.textContent = "Skrýt přepis";
    } catch {
      body.innerHTML = `<p class="muted">Přepis se nepodařilo načíst.</p>`;
      body.hidden = false;
      label.textContent = "Zkusit znovu";
    } finally {
      btn.disabled = false;
    }
  });

  // Díl submenu: show only the picked part's transcript (multi-part shows).
  document.addEventListener("click", (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>(".transcript-nav__item");
    if (!item) return;
    const nav = item.closest(".transcript-nav");
    const panels = nav?.parentElement?.querySelector(".transcript-panels");
    const idx = item.dataset.panel;
    if (!nav || !panels || idx == null) return;
    nav.querySelectorAll<HTMLElement>(".transcript-nav__item").forEach((b) => {
      const on = b === item;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    panels.querySelectorAll<HTMLElement>(".transcript-panel").forEach((p) => {
      p.hidden = p.dataset.panel !== idx;
    });
  });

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
      setTimeout(() => (lbl.textContent = "Kopírovat odkaz"), 1500);
    }
  });

  // Keyboard: Enter/Space on a focused segment seeks (it's role="button").
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const seg = (e.target as HTMLElement).closest<HTMLElement>(".tx-seg");
    if (seg) {
      e.preventDefault();
      seg.click();
    }
  });
}
