import { beforeEach, expect, test } from "bun:test";
import { stores } from "./browser.ts";

const SOURCE = await Bun.file(new URL("../public/sw.js", import.meta.url)).text();
const APP = "https://rozhlas.org";
const html = (...files: string[]) => `<html>${files.map((f) => `<script src="${f}"></script>`).join("")}</html>`;
const page = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });

let kept: Map<string, Map<string, Response>>;
const caches = {
  keys: async () => [...kept.keys()],
  delete: async (name: string) => kept.delete(name),
  open: async (name: string) => {
    if (!kept.has(name)) kept.set(name, new Map());
    const rows = kept.get(name)!;
    const put = async (key: string, res: Response) => void rows.set(key, res);
    return {
      put,
      add: async (req: Request) => {
        const res = await server(req);
        if (!res.ok) throw new TypeError("not ok");
        await put(new URL(req.url).pathname, res);
      },
    };
  },
  match: async (what: string | Request, { cacheName }: { cacheName?: string } = {}) => {
    const path = typeof what === "string" ? what : new URL(what.url).pathname;
    const found = [...kept].filter(([name]) => !cacheName || name === cacheName).map(([, rows]) => rows.get(path)).find(Boolean);
    return found?.clone();
  },
};

let asked: string[];
let server: (req: Request) => Promise<Response>;

/** The worker of one build. The time in it runs a hundred times faster. */
function worker(build: string, files: string[]) {
  const on: Record<string, (e: any) => void> = {};
  const self = { addEventListener: (type: string, fn: (e: any) => void) => (on[type] = fn), skipWaiting: async () => {}, clients: { claim: async () => {} }, location: { origin: APP } };
  const quick = (fn: (...a: unknown[]) => void, ms: number, ...args: unknown[]) => setTimeout(fn, ms / 100, ...args);
  class PathRequest extends Request {
    constructor(url: string, init?: RequestInit) {
      super(new URL(url, APP), init);
    }
  }
  const fetch = (what: string | Request, init?: RequestInit) => {
    const req = typeof what === "string" ? new PathRequest(what, init) : what;
    asked.push(new URL(req.url).pathname);
    return server(req);
  };
  new Function("self", "caches", "fetch", "setTimeout", "Request", SOURCE.replace("__BUILD__", build).replace("__FILES__", files.join(" ")))(self, caches, fetch, quick, PathRequest);
  const life = async (type: string) => {
    let work: Promise<unknown> = Promise.resolve();
    on[type]!({ waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  return {
    install: () => life("install"),
    activate: () => life("activate"),
    /** What it answers, or undefined when it leaves the request to the browser. */
    get: async (url: string, { mode = "cors", headers = {} } = {}): Promise<Response | undefined> => {
      const request = Object.defineProperty(new Request(new URL(url, APP), { headers }), "mode", { value: mode });
      let answer: Promise<Response> | undefined;
      on.fetch!({ request, respondWith: (p: Promise<Response>) => (answer = p) });
      return answer;
    },
  };
}

const ONE = ["/favicon.svg", "/_astro/a.1.js", "/_astro/font.woff2"];
const TWO = ["/favicon.svg", "/_astro/a.2.js", "/_astro/font.woff2"];
/** A server with the build whose script this is. */
const serve = (script: string) => (server = async (req) => (new URL(req.url).pathname.includes(".") ? new Response(req.url) : page(html(script))));
const gone = () => (server = async () => { throw new TypeError("no network"); });
const open = (sw: ReturnType<typeof worker>, path = "/show/x") => sw.get(path, { mode: "navigate" }).then((r) => r!.text());

beforeEach(() => {
  kept = new Map();
  asked = [];
  serve("/_astro/a.1.js");
});

test("installing stores the page and everything it needs, and then it opens with no network", async () => {
  const sw = worker("one", ONE);
  await sw.install();
  gone();
  expect(await open(sw)).toBe(html("/_astro/a.1.js"));
  for (const file of ONE) expect((await sw.get(file))!.ok).toBe(true);
});

test("a page from another build isn't stored, and the version from before stays", async () => {
  const old = worker("one", ONE);
  await old.install();
  await expect(worker("two", TWO).install()).rejects.toThrow("another build"); // the server still has the old page
  gone();
  expect(await open(old)).toBe(html("/_astro/a.1.js"));
});

test("a new version takes over only the files that haven't changed, and throws the old ones out", async () => {
  await worker("one", ONE).install();
  serve("/_astro/a.2.js");
  asked = [];
  const sw = worker("two", TWO);
  await sw.install();
  await sw.activate();
  expect([...kept.keys()]).toEqual(["rozhlas-shell-two"]);
  expect([...kept.get("rozhlas-shell-two")!.keys()].sort()).toEqual(["/", ...TWO].sort());
});

test("a newer page opens only with its files, which are stored before it's shown", async () => {
  const sw = worker("one", ONE);
  await sw.install();
  serve("/_astro/a.2.js");
  expect(await open(sw)).toBe(html("/_astro/a.2.js"));
  gone();
  expect((await sw.get("/_astro/a.2.js"))!.ok).toBe(true);
  // its page is there, but a file of it doesn't come
  serve("/_astro/a.3.js");
  const whole = server;
  server = async (req) => (req.url.endsWith("a.3.js") ? new Response("", { status: 503 }) : whole(req));
  expect(await open(sw)).toBe(html("/_astro/a.1.js"));
});

test("a signal that brings nothing: the stored version opens after a moment", async () => {
  const sw = worker("one", ONE);
  await sw.install();
  server = () => new Promise(() => {});
  expect(await open(sw)).toBe(html("/_astro/a.1.js"));
});

test("the server's error page is no app, and a file is just a file", async () => {
  const sw = worker("one", ONE);
  await sw.install();
  server = async () => page("<h1>503</h1>", { status: 503, headers: { "content-type": "text/html" } });
  expect(await open(sw)).toBe(html("/_astro/a.1.js"));
  server = async () => new Response("User-agent: *", { headers: { "content-type": "text/plain" } });
  expect(await open(sw, "/robots.txt")).toBe("User-agent: *");
});

test("recordings, covers and the API are left to the browser", async () => {
  const sw = worker("one", ONE);
  await sw.install();
  expect(await sw.get("https://ipfs.rozhlas.org/ipfs/abc")).toBeUndefined();
  expect(await sw.get("https://api.rozhlas.org/api/shows")).toBeUndefined();
});

test("?offline=1 plays a downloaded recording, in ranges too", async () => {
  stores.set("shows", new Map());
  stores.set("audio", new Map([["abc", { blob: new Blob(["0123456789"], { type: "audio/mpeg" }), size: 10 }]]));
  gone();
  const sw = worker("one", ONE);
  const get = async (range?: string) => {
    const res = (await sw.get("https://ipfs.rozhlas.org/ipfs/abc?offline=1", { headers: range ? { range } : {} }))!;
    return [res.status, res.headers.get("content-range"), await res.text()];
  };
  expect(await get()).toEqual([200, null, "0123456789"]);
  expect(await get("bytes=0-0")).toEqual([206, "bytes 0-0/10", "0"]);
  expect(await get("bytes=4-")).toEqual([206, "bytes 4-9/10", "456789"]);
  expect(await get("bytes=8-99")).toEqual([206, "bytes 8-9/10", "89"]);
  expect(await get("bytes=-3")).toEqual([206, "bytes 7-9/10", "789"]);
  expect(await get("bytes=10-")).toEqual([416, "bytes */10", ""]);
  // not downloaded: from the network
  server = async () => new Response("from the gateway");
  expect(await (await sw.get("https://ipfs.rozhlas.org/ipfs/other?offline=1"))!.text()).toBe("from the gateway");
});
