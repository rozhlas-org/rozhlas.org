// When a recording stops coming: the signal is gone, the gateway is slow, or the browser has given
// up. Chrome does so after half a minute without a network, however much sound it still has in
// store. Loading the recording again, at the same place, makes it play the rest of that, minutes of
// it. Firefox plays the rest by itself and then says that the recording is over (`cutShort`). When
// there's nothing left, the file is asked for first, because loading what can't be had only loses
// what the element knows. With no connection this waits for one, though not for long: a voice
// mustn't start talking in somebody's pocket an hour later.
//
// A broken element is wrong about where it was: Safari says at the beginning, Firefox at the end.
// So the place in the recording is kept here, and everything that moves it goes through here.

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
  /** Where the listener is, in seconds. */
  at: () => number;
  /** Go there, also when nothing plays now or the recording hasn't come yet. null, for one that has
   *  just been put in: where it was left (progress.ts). */
  moveTo: (sec: number | null) => void;
}

export function wireRescue(audio: HTMLAudioElement, d: Deps): Rescue {
  let running: AbortController | null = null;
  let loading = false;
  let gaveUp = false;
  let place: number | null = null; // where it sounded last, or where the listener has gone since
  let stuck: ReturnType<typeof setTimeout> | undefined;
  const inStore = () => {
    const at = place ?? audio.currentTime;
    return [...Array(audio.buffered.length).keys()].some((i) => audio.buffered.start(i) <= at && audio.buffered.end(i) > at + 2);
  };
  const sounding = () => !audio.paused && !audio.seeking;
  /** The rest of what is in store plays, without a rescue. */
  const goesOn = async () => {
    const was = audio.currentTime;
    if (sounding()) await new Promise((end) => setTimeout(end, 700));
    return sounding() && audio.currentTime !== was;
  };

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
    if (audio.error) {
      await breather(50, signal); // the browser first finishes telling about its failure
      while (!signal.aborted && (await goesOn()));
      if (!signal.aborted && inStore() && (await reload(audio.currentSrc, signal))) return stop();
      if (signal.aborted) return;
    }
    const since = Date.now(); // a phone may stop the page for hours in the middle of this
    let tries = 0;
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
    const off = new AbortController();
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      let from = Infinity; // where it started to sound
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(resolve, STUCK_MS, false);
      };
      const on = (ev: string, fn: () => void) => audio.addEventListener(ev, fn, { signal: off.signal });
      on("loadedmetadata", d.play);
      on("progress", alive);
      on("playing", () => (from = audio.currentTime));
      on("timeupdate", () => sounding() && audio.currentTime > from + 1 && resolve(true));
      on("ended", () => resolve(!audio.error));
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

  // after progress.ts, which goes to where it was left
  audio.addEventListener("loadedmetadata", () => {
    if (place != null) audio.currentTime = Math.min(place, audio.duration - 0.5);
  });
  audio.addEventListener("waiting", watch);
  audio.addEventListener("stalled", watch);
  audio.addEventListener("progress", () => stuck && watch()); // bytes are coming, only slowly
  audio.addEventListener("playing", () => {
    calmDown();
    d.onWaiting(false);
  });
  audio.addEventListener("pause", calmDown);
  audio.addEventListener("timeupdate", () => {
    if (loading || !sounding()) return;
    calmDown();
    const at = audio.currentTime;
    const before = place ?? 0;
    if (audio.error) {
      if (at > before && at < before + 10) place = at; // it plays on; any other time is wrong
    } else if (!running) place = at;
    else if (at > before + 1) stop(); // it got going by itself
  });
  audio.addEventListener("ended", () => audio.error || (place = null)); // once more is from the beginning
  audio.addEventListener("error", () => !loading && void start());

  return {
    start: () => void start(),
    stop,
    needed: () => gaveUp || !!audio.error,
    at: () => (audio.error || !audio.readyState ? (place ?? 0) : audio.currentTime),
    moveTo: (sec) => {
      place = sec;
      if (sec != null && audio.readyState) audio.currentTime = sec;
    },
  };
}
