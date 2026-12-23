import { afterEach, expect, test } from "bun:test";
import { nav } from "./browser.ts";

const { breather, online, watchConnection, within } = await import("../src/scripts/connection.ts");

const answers = (yes: boolean) => (globalThis.fetch = (async () => { if (!yes) throw new TypeError("no network"); return new Response(); }) as unknown as typeof fetch);
const moment = () => new Promise((r) => setTimeout(r, 2));
let backs = 0;
window.addEventListener("online", () => backs++);

afterEach(() => (nav.onLine = true));

test("offline counts only when the archive really can't be reached", async () => {
  nav.onLine = false;
  answers(false);
  watchConnection("https://api.rozhlas.org/healthz");
  await moment();
  expect([online(), backs]).toEqual([false, 0]);
  answers(true); // the browser is wrong
  window.dispatchEvent(new Event("offline"));
  await moment();
  expect([online(), backs]).toEqual([true, 1]);
  answers(false); // and now it's right
  window.dispatchEvent(new Event("offline"));
  await moment();
  expect(online()).toBe(false);
});

test("nothing is asked while the browser says it's online", async () => {
  let asked = 0;
  globalThis.fetch = (async () => (asked++, new Response())) as unknown as typeof fetch;
  window.dispatchEvent(new Event("offline"));
  await moment();
  expect([online(), asked]).toEqual([true, 0]);
});

test("work has a limit, a pause ends early", async () => {
  expect(await within(50, Promise.resolve(1))).toBe(1);
  await expect(within(5, new Promise(() => {}))).rejects.toThrow("No answer in time");
  const off = new AbortController();
  const from = Date.now();
  const pauses = [breather(5000, off.signal), breather(5000, new AbortController().signal)];
  off.abort();
  window.dispatchEvent(new Event("online"));
  await Promise.all([...pauses, breather(5000, off.signal)]);
  expect(Date.now() - from).toBeLessThan(100);
});
