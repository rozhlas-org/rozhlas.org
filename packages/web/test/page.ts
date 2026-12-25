// The page around the player, as much of it as the player asks for. Import it before the player.

import "./browser.ts";
import { Recording } from "./recording.ts";

class Classes extends Set<string> {
  contains = (name: string) => this.has(name);
  remove = (name: string) => void this.delete(name);
  toggle = (name: string, on = !this.has(name)) => void (on ? this.add(name) : this.delete(name));
}

export class El extends EventTarget {
  dataset: Record<string, string> = {};
  classList = new Classes();
  style = { setProperty() {}, removeProperty() {} };
  hidden = false;
  disabled = false;
  value = "1";
  max = "1";
  textContent = "";
  innerHTML = "";
  offsetHeight = 0;
  #attributes = new Map<string, string>();
  #inside = new Map<string, El>();
  setAttribute = (name: string, value: string) => void this.#attributes.set(name, value);
  getAttribute = (name: string) => this.#attributes.get(name) ?? null;
  removeAttribute = (name: string) => void this.#attributes.delete(name);
  querySelector = (sel: string) => this.#inside.get(sel) ?? this.#inside.set(sel, new El()).get(sel)!;
  querySelectorAll = () => [];
  contains = () => false;
  matches = () => false;
  append() {}
  remove() {}
  focus() {}
}

export const audio = new Recording();
const byId = new Map<string, unknown>([["player-audio", audio]]);
export const el = (id: string) => (byId.get(id) ?? byId.set(id, new El()).get(id)) as El;
for (const id of ["player-queue", "player-transcript"]) el(id).hidden = true;

/** The recording of silence (silence.ts). Browsers tell what became of it a moment later. */
export const hush = Object.assign(new EventTarget(), {
  paused: true,
  starts: 0,
  load() {},
  async play() {
    if (hush.paused) queueMicrotask(() => hush.dispatchEvent(new Event("play")));
    hush.paused = false;
    hush.starts++;
  },
  pause() {
    if (!hush.paused) queueMicrotask(() => hush.dispatchEvent(new Event("pause")));
    hush.paused = true;
  },
});

/** What the lock screen and the headphones can press. */
export const lock: Record<string, () => void> = {};
Object.assign(navigator, {
  mediaSession: { setActionHandler: (name: string, act: () => void) => (lock[name] = act), setPositionState() {} },
});
Object.assign(document, { getElementById: el, querySelectorAll: () => [], createElement: () => new El(), documentElement: new El() });
Object.assign(window, { matchMedia: () => Object.assign(new EventTarget(), { matches: true }) });
Object.assign(globalThis, {
  HTMLAudioElement: Recording,
  Audio: function () { return hush; },
  ResizeObserver: class { observe() {} },
  Image: class {},
  MediaMetadata: class {},
  CSS: { escape: (s: string) => s },
});
