import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { online } from "./browser.ts";

const { wireRescue } = await import("../src/scripts/rescue.ts");

/** An <audio> that does what the test says. */
class Recording extends EventTarget {
  currentTime = 100;
  duration = 1000;
  paused = false;
  seeking = false;
  error: { code: number } | null = null;
  src = "gateway";
  loads: string[] = [];
  store: [from: number, to: number][] = [];
  /** What comes of loading it: does it play? */
  plays = (_src: string): boolean => true;
  get currentSrc() {
    return this.src;
  }
  get buffered() {
    return { length: this.store.length, start: (i: number) => this.store[i]![0], end: (i: number) => this.store[i]![1] };
  }
  say(type: string) {
    this.dispatchEvent(new Event(type));
  }
  breakDown() {
    this.error = { code: 2 };
    this.paused = true;
    this.say("error");
  }
  load() {
    this.loads.push(this.src);
    this.error = null;
    this.paused = true;
    this.currentTime = 0;
    queueMicrotask(() => {
      if (!this.plays(this.src)) return this.breakDown();
      this.say("loadedmetadata");
      this.say("playing");
      this.currentTime += 2;
      this.say("timeupdate");
    });
  }
}

let audio: Recording;
let heard: string[];
let wanted: boolean;
let reachable: (tries: number) => string | null;
let rescue: ReturnType<typeof wireRescue>;

beforeEach(() => {
  audio = new Recording();
  heard = [];
  wanted = true;
  reachable = () => "gateway";
  rescue = wireRescue(audio as unknown as HTMLAudioElement, {
    wanted: () => wanted,
    source: async (tries) => (heard.push(`asked ${tries}`), reachable(tries)),
    play: () => void (audio.paused = false),
    onWaiting: (on) => heard.at(-1) !== `waiting ${on}` && heard.push(`waiting ${on}`),
    onGiveUp: (reached) => {
      heard.push(`gave up ${reached}`);
      wanted = false;
      rescue.stop(); // the player pauses
    },
  });
});
afterEach(() => {
  rescue.stop();
  setSystemTime();
});
const moment = (ms = 5) => new Promise((r) => setTimeout(r, ms));
/** Time passes and pauses between tries end. */
const pauses = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await moment();
    online();
  }
  await moment();
};

test("what the browser still has in store plays on at once, from the same place", async () => {
  audio.store = [[0, 300]];
  audio.breakDown();
  await moment(80);
  expect(audio.loads).toEqual(["gateway"]);
  expect(audio.currentTime).toBe(102);
  expect(heard).not.toContain("asked 0");
});

test("with nothing in store it waits for a connection and goes on from the same place", async () => {
  reachable = () => null;
  audio.breakDown();
  await pauses(3);
  expect(audio.loads).toEqual([]); // loading what can't be had would only lose the place
  expect(heard).toContain("waiting true");
  reachable = () => "from the device";
  await pauses(1);
  expect(audio.loads).toEqual(["from the device"]);
  expect(audio.currentTime).toBe(102);
  expect(heard.at(-1)).toBe("waiting false");
});

test("moved while it waits, it goes on from the new place", async () => {
  reachable = () => null;
  audio.breakDown();
  await pauses(1);
  audio.currentTime = 500;
  reachable = () => "gateway";
  await pauses(1);
  expect(audio.currentTime).toBe(502);
});

test("paused while it waits, it stays quiet when the connection is back", async () => {
  reachable = () => null;
  audio.breakDown();
  await pauses(1);
  wanted = false;
  rescue.stop();
  reachable = () => "gateway";
  await pauses(3);
  expect(audio.loads).toEqual([]);
  expect(heard.at(-1)).toBe("waiting false");
});

test("a file that can be had but doesn't play is loaded three times, each time another way", async () => {
  audio.plays = () => false;
  reachable = (tries) => `way ${tries}`;
  audio.breakDown();
  await pauses(6);
  expect(audio.loads).toEqual(["way 0", "way 1", "way 2"]);
  expect(heard).toContain("gave up true");
  expect(rescue.needed()).toBe(true); // so pressing play starts a rescue, not a dead element
  audio.plays = () => true;
  wanted = true;
  rescue.start();
  await pauses(1);
  expect(audio.currentTime).toBe(102);
});

test("after five minutes without a connection it gives up", async () => {
  reachable = () => null;
  audio.breakDown();
  await pauses(2);
  expect(heard).not.toContain("gave up false");
  setSystemTime(Date.now() + 6 * 60_000);
  await pauses(1);
  expect(heard).toContain("gave up false");
  reachable = () => "gateway";
  await pauses(2);
  expect(audio.loads).toEqual([]);
  wanted = true;
  rescue.start();
  await pauses(1);
  expect(audio.currentTime).toBe(102);
  expect(rescue.needed()).toBe(false);
});

test("a recording that nobody wants to hear isn't rescued", async () => {
  wanted = false;
  audio.breakDown();
  await pauses(2);
  expect(heard).toEqual([]);
  expect(rescue.needed()).toBe(true);
});
