// rozhlas.org service worker. Keeps one whole version of the app on the device, so that it opens
// with no signal, with a bad one, and right after a new version went out:
//   - installing stores everything the app needs to start. If any of it doesn't come, nothing
//     changes and the version from before stays, whole as well;
//   - opening the app takes the newest version, but only when all of it comes soon. Otherwise the
//     stored one opens, and the new one is there the next time.
// Downloaded recordings are played by the page itself (offline.ts). The way to them through here
// (`?offline=1` on the gateway's address) is a spare one, for when the page can't get to its
// database. No other audio, no covers and nothing from the API goes through this worker: when it
// did and the database stopped answering, no díl could load until the app was reloaded.
//
// stamp-sw.ts writes the build and its files in here. It's also how a browser finds out that there
// is a new version: it compares the bytes of this file.
const CACHE = "rozhlas-shell-__BUILD__";
const FILES = "__FILES__".split(" ");
const SOON_MS = 3000;

self.addEventListener("install", (e) => e.waitUntil(store().then(() => self.skipWaiting())));

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname === "ipfs.rozhlas.org") {
    const cid = url.searchParams.has("offline") && url.pathname.split("/ipfs/")[1]?.split("/")[0];
    if (cid) e.respondWith(recording(req, cid));
  } else if (url.origin === self.location.origin) {
    e.respondWith(req.mode === "navigate" ? openApp(req) : stored(req).then((file) => file || fetch(req)));
  }
});

// ---- the app ----

const stored = (what) => caches.match(what, { cacheName: CACHE });

/** The scripts and styles a page can't start without. */
const needs = (html) => [...new Set(html.match(/\/_astro\/[\w.-]+\.(?:js|css)/g))];

async function store() {
  const cache = await caches.open(CACHE);
  // past the browser's cache, where the page of the version before can still be
  const page = await fetch("/", { cache: "reload" });
  const files = needs(await page.clone().text());
  // For a while after a deploy some servers still send the old page, and that one needs other files.
  if (!page.ok || !files.length || !files.every((f) => FILES.includes(f))) throw new Error("The page is from another build");
  await Promise.all([cache.put("/", page), ...FILES.map((f) => add(cache, f))]);
}

/** A file in /_astro has another name when it changes, so what an older version has is good. */
async function add(cache, file) {
  const had = file.startsWith("/_astro/") && (await caches.match(file));
  return had ? cache.put(file, had) : cache.add(new Request(file, { cache: "no-cache" }));
}

/** Every address of the app is the same page, the scripts in it tell them apart. */
async function openApp(req) {
  const mine = await stored("/");
  const newest = fromServer(req);
  if (!mine) return newest;
  return Promise.race([newest.catch(() => mine), new Promise((res) => setTimeout(res, SOON_MS, mine))]);
}

/** A newer page is no use without its scripts and styles, so they come first: the signal could be
 *  gone before the page asks for them. */
async function fromServer(req) {
  const page = await fetch(req);
  if (page.type === "opaqueredirect" || (page.ok && !page.headers.get("content-type")?.includes("text/html"))) return page;
  const files = needs(await page.clone().text());
  if (!files.length) throw new Error("Not the app"); // the server's own page about a failure
  const cache = await caches.open(CACHE);
  await Promise.all(files.map(async (f) => (await stored(f)) || add(cache, f)));
  return page;
}

// ---- a downloaded recording ----

const DB_MS = 2000; // the database may not answer at all, and then the network is better than waiting

function savedBlob(cid) {
  return new Promise((resolve) => {
    setTimeout(resolve, DB_MS, null);
    const open = indexedDB.open("rozhlas-offline", 1);
    open.onerror = open.onblocked = () => resolve(null);
    // The same as in offline.ts. A database made here without them would stay without them.
    open.onupgradeneeded = () => ["audio", "shows"].forEach((name) => open.result.createObjectStore(name));
    open.onsuccess = () => {
      const tx = open.result.transaction("audio");
      const get = tx.objectStore("audio").get(cid);
      get.onsuccess = () => resolve(get.result?.blob ?? null);
      get.onerror = () => resolve(null);
      tx.oncomplete = () => open.result.close();
    };
  });
}

/** Browsers ask for recordings in ranges, and seek only when they get them. */
async function recording(req, cid) {
  const blob = await savedBlob(cid);
  if (!blob) return fetch(req);
  const headers = { "Content-Type": blob.type || "audio/mpeg", "Accept-Ranges": "bytes" };
  const [, from, to] = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range")) ?? [];
  if (from === undefined) return new Response(blob, { headers: { ...headers, "Content-Length": blob.size } });
  const start = from ? Number(from) : Math.max(0, blob.size - Number(to || blob.size)); // "-500" are the last 500 bytes
  const end = from && to ? Math.min(Number(to), blob.size - 1) : blob.size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${blob.size}` } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${blob.size}`, "Content-Length": end - start + 1 },
  });
}
