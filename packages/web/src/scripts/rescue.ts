// When a recording stops coming: the signal is gone, the gateway is slow, or the browser has given
// up. Chrome does so after half a minute without a network, however much sound it still has in
// store. Loading the recording again, at the same place, makes it play the rest of that, minutes of
// it. Firefox plays the rest by itself and then says that the recording is over (`cutShort`). When
// there's nothing left, the file is asked for first, because loading what can't be had only loses
// what the element knows. With no connection this waits for one, though not for long: a voice
// mustn't start talking in somebody's pocket an hour later.
//
// A broken element is wrong about where it was: Safari says at the beginning, Firefox at the end.
// So the place in the recording is kept here, and what the listener moves goes through here.

import { breather } from "./connection.ts";

const STUCK_MS = 12_000; // neither sound nor bytes for this long
const MOVED_MS = 5000; // no sound, after two quick moves
const ITSELF_MS = 2500; // Chrome asks again by itself, every two seconds or sooner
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
  /** Another recording, to be played from the second `at`. */
  put: (src: string, at: number) => void;
  start: () => void;
  /** The listener has paused it. */
  stop: () => void;
  /** The element won't play again without a rescue. */
  needed: () => boolean;
  /** Where the listener is, in seconds. */
  at: () => number;
  /** Go there, also when nothing plays now or the recording hasn't come yet. */
  moveTo: (sec: number) => void;
}

/** The gateway names the type of a file only when asked for its beginning, and without CORS Chrome may
 *  refuse the rest of it, for good, after two quick moves on a slow line. */
function loadFrom(audio: HTMLAudioElement, src: string): void {
  audio.crossOrigin = src.startsWith("blob:") ? null : "anonymous";
  audio.src = src;
  audio.load();
}

export function wireRescue(audio: HTMLAudioElement, d: Deps): Rescue {
  let running: AbortController | null = null;
  let waiting = false; // for a connection
  let loading = false;
  let gaveUp = false; // and the element may go on waiting for an answer that won't come
  let place = 0; // where it sounded last, or where the listener has gone since
  let astray = false; // loaded, and can't be sent there yet
  let moved = false; // from a place that hasn't come: Chrome may then read the whole file up to the new one
  let stuck: ReturnType<typeof setTimeout> | undefined;
  const inStore = () =>
    [...Array(audio.buffered.length).keys()].some((i) => audio.buffered.start(i) <= place && audio.buffered.end(i) > place + 2);
  const sounding = () => audio.readyState > 0 && !audio.paused && !audio.seeking;
  /** Does it still sound, although it broke down? */
  const goesOn = async () => {
    if (audio.paused) return false;
    const was = audio.currentTime;
    const moment = () => new Promise((end) => setTimeout(end, 700));
    await moment();
    if (audio.seeking) await moment(); // the listener has just moved in what is in store
    return sounding() && audio.currentTime !== was;
  };
  /** Until the rest of what is in store has played, where the browser goes on with it by itself.
   *  Resolves to whether there was any. */
  const playsOut = async (signal: AbortSignal) => {
    let any = false;
    while (!signal.aborted && (await goesOn())) any = true;
    return any;
  };

  /** WebKit (on Linux) may know how long a recording is only a moment after its metadata. Until then it
   *  takes any place for the beginning, and no event tells when it does know. */
  const sendThere = () => {
    astray = !(audio.duration > 1);
    if (!astray) audio.currentTime = Math.min(place, audio.duration - 0.5);
  };

  const calmDown = () => {
    clearTimeout(stuck);
    stuck = undefined;
  };
  /** It should sound, or something of it should come, before long. */
  const watch = () => {
    calmDown();
    if (running) return;
    const since = Date.now();
    const ms = moved ? MOVED_MS : STUCK_MS;
    const help = () => void start(since);
    // a computer that has slept meanwhile may go on by itself, so it gets once more as long
    stuck = setTimeout(() => (Date.now() - since > 2 * ms ? (stuck = setTimeout(help, ms)) : help()), ms);
  };
  const stop = () => {
    calmDown();
    running?.abort();
    running = null;
    loading = false;
    d.onWaiting((waiting = false));
  };
  /** There's something in store to play, no need to wait for a connection. */
  const again = () => {
    stop();
    void start();
  };

  /** `since` when it's silent: a phone may stop the page for hours in the middle of this. */
  async function start(since = Date.now()): Promise<void> {
    if (running || !d.wanted()) return;
    calmDown();
    const { signal } = (running = new AbortController());
    let tries = 0;
    /** Resolves to whether that's all: it plays, or it was called off. */
    const attempt = async (src: string) => {
      const plays = await reload(src, signal);
      if (plays) stop();
      else if (await playsOut(signal)) [since, tries] = [Date.now(), 0]; // a bit of it has come
      else tries++;
      return signal.aborted;
    };
    if (audio.error) {
      await breather(50, signal); // the browser first finishes telling about its failure
      await playsOut(signal);
      since = Date.now();
      if (signal.aborted || (inStore() && (await attempt(audio.currentSrc)))) return;
      tries = 0;
    }
    for (let pause = 1000; ; pause = Math.min(pause * 2, 15_000)) {
      const src = await d.source(tries, signal);
      if (signal.aborted) return;
      if (Date.now() - since > PATIENCE_MS) break;
      d.onWaiting((waiting = !src));
      if (src) {
        // when the browser gets it going too, loading it anew would throw away what is on its way
        if (!audio.error && !moved && !gaveUp && src === audio.currentSrc && (await playsOn(ITSELF_MS, signal))) return stop();
        if (signal.aborted || (await attempt(src))) return;
        if (tries === TRIES) break;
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
    moved = gaveUp = false;
    const plays = playsOn(STUCK_MS, signal);
    loadFrom(audio, src);
    return plays.finally(() => (loading = false));
  }

  /** Resolves to whether there is sound. It's given up when nothing of it comes for `ms`, and once
   *  something does, when nothing more comes for long. */
  function playsOn(ms: number, signal: AbortSignal): Promise<boolean> {
    const off = new AbortController();
    return new Promise<boolean>((resolve) => {
      let timer = setTimeout(resolve, ms, false);
      let from = Infinity; // where it started to sound
      const on = (ev: string, fn: () => void) => audio.addEventListener(ev, fn, { signal: off.signal });
      on("loadedmetadata", d.play);
      on("progress", () => {
        if (moved) return;
        clearTimeout(timer);
        timer = setTimeout(resolve, STUCK_MS, false);
      });
      on("playing", () => (from = audio.currentTime));
      on("timeupdate", () => sounding() && audio.currentTime > from + 1 && resolve(true));
      on("ended", () => resolve(!audio.error));
      on("error", () => resolve(false));
      signal.addEventListener("abort", () => resolve(false), { signal: off.signal });
    }).finally(() => off.abort());
  }

  audio.addEventListener("loadedmetadata", () => {
    astray = false;
    if (place > 0) sendThere();
  });
  audio.addEventListener("waiting", watch);
  audio.addEventListener("stalled", watch);
  audio.addEventListener("progress", () => stuck && !moved && watch()); // bytes are coming, only slowly
  audio.addEventListener("playing", () => {
    watch();
    d.onWaiting(false);
  });
  audio.addEventListener("pause", calmDown);
  audio.addEventListener("seeking", () => {
    if (!loading && !audio.error) place = audio.currentTime;
    watch(); // Safari doesn't say that it's waiting there
  });
  audio.addEventListener("timeupdate", () => {
    if (astray && audio.readyState) sendThere();
    const at = audio.currentTime;
    if (astray || loading || !sounding() || at === place) return;
    watch(); // Safari says nothing at all when it has played what it had and no more comes
    moved = gaveUp = false;
    if (audio.error) {
      if (at < place || at > place + 10) return; // wrong; what plays on from the store goes from here
      place = at;
      if (waiting) again();
    } else if (!running || at > place + 1) {
      place = at;
      if (running) stop(); // it got going by itself
    }
  });
  audio.addEventListener("ended", () => audio.error || (place = 0)); // once more is from the beginning
  audio.addEventListener("error", () => !loading && void start());

  return {
    put: (src, at) => {
      stop();
      place = at;
      astray = moved = gaveUp = false;
      loadFrom(audio, src);
    },
    start: () => void start(),
    stop,
    needed: () => gaveUp || !!audio.error,
    at: () => (audio.error || !audio.readyState || astray ? place : audio.currentTime),
    moveTo: (sec) => {
      place = sec;
      moved = !loading && audio.readyState > 0 && (audio.seeking || audio.readyState < 3);
      if (audio.readyState) sendThere();
      if (running && audio.error && inStore()) again();
    },
  };
}
