// The show page's "Stáhnout" control: download a show's audio to the device with
// a progress bar, cancel, and remove. The state lives in IndexedDB (offline.ts);
// the service worker then plays saved shows with no network.

import { api, type ShowDetail } from "./api.ts";
import { locked } from "./auth.ts";
import { icon } from "./icons.ts";
import * as off from "./offline.ts";

const details = new Map<string, ShowDetail>(); // cached detail per slug (for the save action)
const aborters = new Map<string, AbortController>();

function renderIdle(el: HTMLElement, bytes: number): void {
  const hint = bytes ? `Stáhnout pro poslech offline (${off.fmtBytes(bytes)})` : "Stáhnout pro poslech offline";
  el.innerHTML = `<button class="action offline-toggle" type="button" data-act="save" aria-label="${hint}" title="${hint}">${icon("download")}<span>Stáhnout</span></button>`;
}
function renderSaved(el: HTMLElement, bytes: number): void {
  el.innerHTML =
    `<div class="offline-state">${icon("check", "icon--s")}<span>Staženo v tomto zařízení${bytes ? `, ${off.fmtBytes(bytes)}` : ""}</span>` +
    `<button class="btn offline-toggle" type="button" data-act="remove">Odebrat</button></div>`;
}
function renderProgress(el: HTMLElement): void {
  el.innerHTML =
    `<div class="offline-state"><div class="offline-progress"><span class="offline-progress__label">Stahuji 0 %</span>` +
    `<div class="offline-progress__track"><div class="offline-progress__bar" style="width:0%"></div></div></div>` +
    `<button class="btn offline-toggle" type="button" data-act="cancel">Zrušit</button></div>`;
}

/** Fill the detail page's offline control after the view renders (lazy, like Podobné). */
export async function mountOffline(): Promise<void> {
  if (locked()) return; // gate: offline save is a playback feature
  const el = document.querySelector<HTMLElement>(".offline[data-slug]");
  if (!el || el.dataset.ready) return;
  el.dataset.ready = "1";
  const slug = el.dataset.slug!;
  try {
    if (await off.isSaved(slug)) {
      renderSaved(el, (await off.getSavedShow(slug))?.totalBytes ?? 0);
      return;
    }
    const detail = await api.show(slug);
    details.set(slug, detail);
    if (!off.showParts(detail).length) {
      el.innerHTML = ""; // nothing streamable to save
      return;
    }
    renderIdle(el, off.estimateBytes(detail));
  } catch {
    el.innerHTML = "";
  }
}

async function startSave(el: HTMLElement, slug: string): Promise<void> {
  let detail = details.get(slug);
  if (!detail) {
    try {
      detail = await api.show(slug);
      details.set(slug, detail);
    } catch {
      return;
    }
  }
  const ac = new AbortController();
  aborters.set(slug, ac);
  renderProgress(el);
  const bar = el.querySelector<HTMLElement>(".offline-progress__bar");
  const lbl = el.querySelector<HTMLElement>(".offline-progress__label");
  try {
    await off.saveShow(detail, {
      signal: ac.signal,
      onProgress: (done, total) => {
        const pct = total ? Math.min(99, Math.round((done / total) * 100)) : 0;
        if (bar) bar.style.width = `${pct}%`;
        if (lbl) lbl.textContent = `Stahuji ${pct} %`;
      },
    });
    aborters.delete(slug);
    renderSaved(el, (await off.getSavedShow(slug))?.totalBytes ?? 0);
  } catch (err) {
    aborters.delete(slug);
    await off.removeShow(slug).catch(() => {}); // clear any partial download
    renderIdle(el, off.estimateBytes(detail));
    if ((err as { name?: string })?.name !== "AbortError") {
      const note = document.createElement("p");
      note.className = "offline-err";
      note.textContent = "Stažení se nepovedlo, možná došlo místo. Zkuste to znovu.";
      el.appendChild(note);
    }
  }
}

/** Install the delegated click handlers once at startup: the show page's control
 *  (.offline[data-slug] wrapper) and the remove button of a card on the Stažené page, which
 *  is redrawn by `onRemoved`. */
export function initOffline(onRemoved: () => void): void {
  document.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>(".offline-toggle");
    if (!btn) return;
    const wrap = btn.closest<HTMLElement>(".offline[data-slug]");
    const slug = wrap?.dataset.slug || btn.dataset.slug;
    if (!slug) return;
    const act = btn.dataset.act;
    if (act === "save" && wrap) {
      void startSave(wrap, slug);
    } else if (act === "cancel") {
      aborters.get(slug)?.abort();
    } else if (act === "remove") {
      await off.removeShow(slug).catch(() => {});
      if (btn.closest(".saved-card")) {
        onRemoved();
      } else if (wrap) {
        const detail = details.get(slug);
        renderIdle(wrap, detail ? off.estimateBytes(detail) : 0);
        if (!detail) void mountOffline();
      }
    }
  });
}
