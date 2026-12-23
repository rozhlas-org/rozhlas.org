// When a recording stops coming: the signal is gone, the gateway is slow, or the browser has given
// up. Chrome does so after half a minute without a network, however much sound it still has in
// store. Loading the recording again, at the same place, makes it play the rest of that, minutes of
// it. When there's nothing left, the file is asked for first, because loading what can't be had
// only loses what the element knows. With no connection this waits for one, though not for long:
// a voice mustn't start talking in somebody's pocket an hour later.

import { breather } from "./connection.ts";

const STUCK_MS = 12_000; // neither sound nor bytes for this long
const PATIENCE_MS = 5 * 60_000;
const TRIES = 3; // to load a file that can be had and still doesn't play

interface Deps {
  /** The listener wants it to play. */
  wanted: () => boolean;
  /** Where the recording can be had now, or null. `tries`: how many times it has been loaded in vain. */
  source: (tries: number, signal: AbortSignal) => Promise<string | null>;
  play: () => void;
  /** It's waiting for a connection, or not any more. */
  onWaiting: (on: boolean) => void;
  /** Nothing helped. `reached`: the file could be had. */
  onGiveUp: (reached: boolean) => void;
}

export interface Rescue {
  start: () => void;
  /** Another recording, or the listener has paused this one. */
  stop: () => void;
  /** The element won't play again without a rescue. */
  needed: () => boolean;
}

export function wireRescue(audio: HTMLAudioElement, d: Deps): Rescue {
  let running: AbortController | null = null;
  let loading = false;
  let gaveUp = false;
  let place = 0; // where the sound stopped
  let stuck: ReturnType<typeof setTimeout> | undefined;
  const inStore = () => [...Array(audio.buffered.length).keys()].some((i) => audio.buffered.start(i) <= audio.currentTime && audio.buffered.end(i) > audio.currentTime + 2);
  const sounding = () => !audio.paused && !audio.seeking;

  const calmDown = () => {
    clearTimeout(stuck);
    stuck = undefined;
  };
  const watch = () => {
    calmDown();
    if (!running) stuck = setTimeout(start, STUCK_MS);
  };
  const stop = () => {
    calmDown();
    running?.abort();
    running = null;
    loading = gaveUp = false;
    d.onWaiting(false);
  };

  async function start(): Promise<void> {
    if (running || !d.wanted()) return;
    calmDown();
    const { signal } = (running = new AbortController());
    const since = Date.now(); // a phone may stop the page for hours in the middle of this
    let tries = 0;
    place = audio.currentTime || (gaveUp ? place : 0); // loading in vain has lost it
    if (audio.error && inStore()) {
      await breather(50, signal); // the browser first finishes telling about its failure
      if (!signal.aborted && (await reload(audio.currentSrc, signal))) return stop();
      if (signal.aborted) return;
    }
    for (let pause = 1000; ; pause = Math.min(pause * 2, 15_000)) {
      const src = await d.source(tries, signal);
      if (signal.aborted) return;
      if (Date.now() - since > PATIENCE_MS) break;
      d.onWaiting(!src);
      if (src) {
        if (await reload(src, signal)) return stop();
        if (signal.aborted) return;
        if (++tries === TRIES) break;
      }
      await breather(pause, signal);
      if (signal.aborted) return;
    }
    stop();
    d.onGiveUp(tries === TRIES);
    gaveUp = true;
  }

  /** Load it again and play on from the same place. Resolves to whether there is sound. */
  function reload(src: string, signal: AbortSignal): Promise<boolean> {
    loading = true;
    place = audio.currentTime || place; // the listener may have moved it meanwhile
    const off = new AbortController();
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      let from = Infinity; // where it started to sound
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(resolve, STUCK_MS, false);
      };
      const on = (ev: string, fn: () => void) => audio.addEventListener(ev, fn, { signal: off.signal });
      on("loadedmetadata", () => {
        if (place > 0) audio.currentTime = Math.min(place, audio.duration - 0.5);
        d.play();
      });
      on("progress", alive);
      on("playing", () => (from = audio.currentTime));
      on("timeupdate", () => sounding() && audio.currentTime > from + 1 && resolve(true));
      on("ended", () => resolve(true));
      on("error", () => resolve(false));
      signal.addEventListener("abort", () => resolve(false), { signal: off.signal });
      alive();
      audio.src = src;
      audio.load();
    }).finally(() => {
      off.abort();
      loading = false;
    });
  }

  audio.addEventListener("waiting", watch);
  audio.addEventListener("stalled", watch);
  audio.addEventListener("progress", () => stuck && watch()); // bytes are coming, only slowly
  audio.addEventListener("playing", () => {
    calmDown();
    d.onWaiting(false);
  });
  audio.addEventListener("pause", calmDown);
  audio.addEventListener("timeupdate", () => {
    calmDown();
    if (running && !loading && sounding() && audio.currentTime > place + 1) stop(); // it got going by itself
  });
  audio.addEventListener("error", () => !loading && void start());

  return { start: () => void start(), stop, needed: () => gaveUp || !!audio.error };
}
