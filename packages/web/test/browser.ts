// The parts of a browser that the offline modules need, in memory. Import it before them.

const mem: Record<string, string> = {};
const g = globalThis as unknown as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => mem[k] ?? null,
  setItem: (k: string, v: string) => void (mem[k] = v),
  removeItem: (k: string) => void delete mem[k],
};
g.window = new EventTarget();
g.document = Object.assign(new EventTarget(), { hidden: false, querySelector: () => null });
export const nav = { onLine: true, storage: { estimate: async () => ({ quota: 1e12, usage: 0 }) } };
Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });

/** The connection is back: a pause between two tries ends. */
export const online = (): void => void (g.window as EventTarget).dispatchEvent(new Event("online"));

// ---- IndexedDB, as much of it as is used ----

type Stores = Map<string, Map<string, unknown>>;
export const stores: Stores = new Map();
/** Set it to make the next transaction with a file fail the way a full device does. */
export const device = { full: false };

const request = (work: () => unknown) => {
  const req: Record<string, any> = {};
  queueMicrotask(() => {
    req.result = work();
    req.onsuccess?.();
  });
  return req;
};

function transaction() {
  const tx: Record<string, any> = {};
  const before = new Map([...stores].map(([name, rows]) => [name, new Map(rows)]));
  let waiting = 0;
  let wrote = false;
  const ask = (work: () => unknown) => {
    waiting++;
    const req = request(work);
    setTimeout(() => {
      if (--waiting) return;
      if (wrote && device.full) {
        before.forEach((rows, name) => stores.set(name, rows));
        tx.error = new DOMException("full", "QuotaExceededError");
        tx.onabort?.();
      } else tx.oncomplete?.();
    }, 1);
    return req;
  };
  tx.objectStore = (name: string) => {
    const rows = () => stores.get(name)!;
    return {
      get: (k: string) => ask(() => rows().get(k)),
      getKey: (k: string) => ask(() => (rows().has(k) ? k : undefined)),
      getAll: () => ask(() => [...rows().values()]),
      getAllKeys: () => ask(() => [...rows().keys()]),
      put: (v: unknown, k: string) => ask(() => ((wrote ||= name === "audio"), rows().set(k, structuredClone(v)))),
      delete: (k: string) => ask(() => rows().delete(k)),
    };
  };
  return tx;
}

g.indexedDB = {
  open: () => {
    const db = {
      createObjectStore: (name: string) => stores.set(name, new Map()),
      transaction,
      close: () => {},
    };
    const req: Record<string, any> = { result: db };
    queueMicrotask(() => {
      if (!stores.size) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  },
};
