import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { online } from "./browser.ts";
import { Recording } from "./recording.ts";

const { wireRescue } = await import("../src/scripts/rescue.ts");

let audio: Recording;
let heard: string[];
let wanted: boolean;
let reachable: (tries: number) => string | null;
let rescue: ReturnType<typeof wireRescue>;

beforeEach(() => {
  audio = Object.assign(new Recording(), { readyState: 4, paused: false, currentTime: 100 });
  heard = [];
  wanted = true;
  reachable = () => "gateway";
  rescue = wireRescue(audio as unknown as HTMLAudioElement, {
    wanted: () => wanted,
    source: async (tries) => (heard.push(`asked ${tries}`), reachable(tries)),
    play: () => void audio.play(),
    onWaiting: (on) => heard.at(-1) !== `waiting ${on}` && heard.push(`waiting ${on}`),
    onGiveUp: (reached) => {
      heard.push(`gave up ${reached}`);
      wanted = false;
      rescue.stop(); // the player pauses
    },
  });
  audio.say("timeupdate"); // it plays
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

test("what comes from the gateway is loaded with CORS, what is on the device as before", async () => {
  reachable = (tries) => ["https://ipfs.rozhlas.org/ipfs/a", "blob:a"][tries]!;
  const modes: unknown[] = [];
  audio.plays = () => (modes.push((audio as any).crossOrigin), false);
  audio.breakDown();
  await pauses(3);
  expect(modes.slice(0, 2)).toEqual(["anonymous", null]);
});

test("moved while it waits, it goes on from the new place", async () => {
  reachable = () => null;
  audio.breakDown();
  await pauses(1);
  rescue.moveTo(500);
  expect(rescue.at()).toBe(500);
  reachable = () => "gateway";
  await pauses(1);
  expect(audio.currentTime).toBe(502);
});

test("moved just before it broke down, it goes on from the new place", async () => {
  audio.currentTime = 700;
  audio.seeking = true;
  audio.say("seeking"); // what is there hasn't come yet
  audio.breakDown();
  audio.seeking = false;
  await pauses(1);
  expect(audio.currentTime).toBe(702);
});

test("a browser that gets it going by itself isn't disturbed, one that doesn't is helped", async () => {
  audio.say("waiting");
  rescue.start(); // as after 12 s of silence
  await moment(50);
  audio.say("progress"); // the browser has got through
  await moment(2700);
  expect(audio.loads).toEqual([]);
  audio.sound();
  await moment();
  expect([audio.currentTime, heard.at(-1)]).toEqual([102, "waiting false"]);
  audio.say("waiting");
  rescue.start();
  await moment(2700);
  expect(audio.loads).toEqual(["gateway"]);
  expect(audio.currentTime).toBe(104);
}, 8000);

test("moved again before the last place came, it's loaded anew", async () => {
  audio.readyState = 1;
  audio.say("waiting");
  rescue.moveTo(500);
  rescue.start(); // as after 12 s of silence
  await moment(50);
  expect(audio.loads).toEqual(["gateway"]);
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

test("Firefox plays what it has in store and then says it's over: it goes on from there, not from the end", async () => {
  audio.breakQuietly();
  const sound = setInterval(() => audio.goOn(0.25), 100);
  await moment(900);
  clearInterval(sound);
  const heardTo = audio.currentTime;
  expect([audio.loads, heardTo > 101]).toEqual([[], true]); // loading it would lose the store
  audio.end();
  expect(rescue.at()).toBe(heardTo);
  await moment(800);
  expect(audio.loads).toEqual(["gateway"]);
  expect(audio.currentTime).toBe(heardTo + 2);
});

test("Safari forgets the place when it breaks down, and it goes on from there all the same", async () => {
  reachable = () => null;
  audio.forgets = true;
  audio.breakQuietly();
  audio.say("timeupdate");
  await moment(800);
  expect(rescue.at()).toBe(100);
  rescue.moveTo(300);
  reachable = () => "gateway";
  await pauses(1);
  expect(audio.currentTime).toBe(302);
});

test("a length that isn't known yet doesn't send it to the beginning", async () => {
  audio.duration = 0; // Safari's, when the metadata come
  audio.breakDown();
  await pauses(1);
  expect(audio.currentTime).toBe(102);
});

test("one that has just been put in starts where it was left, or where it's told to", async () => {
  rescue.moveTo(null);
  audio.addEventListener("loadedmetadata", () => {}, { once: true });
  await audio.load();
  expect(audio.currentTime).toBe(0); // that's for progress.ts
  void audio.load();
  rescue.moveTo(0);
  document.addEventListener("loadedmetadata", () => (audio.currentTime = 700), { once: true });
  await moment();
  expect(audio.currentTime).toBe(0);
});
