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
const { setTimeout } = globalThis;
/** The twelve seconds of silence, or as many as given, take only a moment. */
const hurry = (sec = 12) => {
  globalThis.setTimeout = ((fn: () => void, ms: number, ...rest: []) => setTimeout(fn, ms === sec * 1000 ? 40 : ms, ...rest)) as typeof setTimeout;
};
afterEach(() => {
  rescue.stop();
  setSystemTime();
  globalThis.setTimeout = setTimeout;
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

test("moved back into what is in store while it waits, it plays at once", async () => {
  reachable = () => null;
  audio.store = [[0, 100]];
  audio.breakDown();
  await moment(80);
  expect([audio.loads, heard.at(-1)]).toEqual([[], "waiting true"]);
  rescue.moveTo(40);
  await moment(80);
  expect([audio.loads, audio.currentTime, heard.at(-1)]).toEqual([["gateway"], 42, "waiting false"]);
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

test("silence that the browser says nothing about is noticed", async () => {
  hurry();
  reachable = () => "from the device";
  audio.goOn(1); // Safari has played what it had
  await moment(80);
  expect([audio.loads, audio.currentTime]).toEqual([["from the device"], 103]);
});

test("…but not when the phone has slept meanwhile: nothing starts talking an hour later", async () => {
  hurry();
  audio.goOn(1);
  setSystemTime(Date.now() + 3_600_000);
  await moment(120);
  expect(audio.loads).toEqual([]);
  expect(heard).toContain("gave up false");
});

test("a computer that has slept for an hour goes on by itself, and nothing disturbs it", async () => {
  hurry();
  audio.goOn(1);
  setSystemTime(Date.now() + 3_600_000);
  await moment(60);
  audio.goOn(1);
  await moment(20);
  expect([audio.loads, heard]).toEqual([[], []]);
});

test("moved again before the last place came, it's loaded anew, and sooner", async () => {
  hurry(5);
  audio.readyState = 1;
  rescue.moveTo(500);
  audio.say("seeking");
  await moment(80);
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

test("one that only hung is given up too, and pressing play then loads it without waiting for the browser", async () => {
  reachable = () => null;
  audio.say("waiting");
  rescue.start(); // as after 12 s of silence
  await pauses(1);
  setSystemTime(Date.now() + 6 * 60_000);
  await pauses(1);
  expect(heard).toContain("gave up false");
  rescue.stop(); // the event about the player's pause comes only now
  expect(rescue.needed()).toBe(true);
  reachable = () => "gateway";
  wanted = true;
  rescue.start();
  await pauses(1);
  expect([audio.loads, audio.currentTime]).toEqual([["gateway"], 102]);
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

test("what came before it broke down again plays to its end, and only then it's loaded once more", async () => {
  audio.sound = () => audio.say("playing");
  audio.breakQuietly();
  await moment(800);
  expect(audio.loads).toEqual(["gateway"]);
  audio.goOn(0.3);
  audio.breakQuietly();
  const sound = setInterval(() => audio.goOn(0.25), 100);
  await moment(300);
  await pauses(3);
  await moment(800);
  expect(audio.loads).toEqual(["gateway"]);
  clearInterval(sound);
  await moment(1500);
  await pauses(1);
  expect(audio.loads).toEqual(["gateway", "gateway"]);
});

test("it doesn't say that it waits when it sounds", async () => {
  reachable = () => null;
  audio.breakQuietly();
  await moment(800);
  expect(heard.at(-1)).toBe("waiting true");
  audio.goOn(1); // moved in what is in store, or paused and resumed: Firefox plays it
  expect(heard.at(-1)).toBe("waiting false");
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

test("WebKit doesn't know the length yet when the metadata come, and it still goes on from there", async () => {
  audio.learnsLater = true;
  audio.breakDown();
  await pauses(1);
  audio.goOn(2);
  expect(audio.currentTime).toBe(102);
  void audio.load(); // another one
  rescue.moveTo(700);
  await moment();
  expect(rescue.at()).toBe(700); // it hasn't started yet
  void audio.play();
  audio.goOn(2);
  expect(audio.currentTime).toBe(702);
});

test("one that has just been put in starts where it's told to", async () => {
  void audio.load();
  rescue.moveTo(700);
  expect(rescue.at()).toBe(700); // before any of it has come
  await moment();
  expect(audio.currentTime).toBe(700);
  void audio.load();
  rescue.moveTo(0);
  await moment();
  expect(audio.currentTime).toBe(0);
  void audio.load();
  rescue.moveTo(5000); // the recording is shorter than it was
  await moment();
  expect(audio.currentTime).toBe(999.5);
});
