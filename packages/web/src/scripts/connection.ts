// Is there a network, and waiting for one that is slow or gone for a while.

let proved = false; // there is one, whatever the browser says
/** Not that it works, only that it may. */
export const online = (): boolean => navigator.onLine || proved;

/** A browser may go on saying "offline" with a working network, on some computers or after a phone
 *  wakes up. Much here won't even be tried without one, so then the archive is asked. If it answers,
 *  the connection counts as back. `address`: something small there. */
export function watchConnection(address: string): void {
  const check = async () => {
    proved = false;
    if (navigator.onLine) return;
    try {
      await within(3000, fetch(address, { mode: "no-cors", cache: "no-store" }));
    } catch {
      return;
    }
    proved = true;
    window.dispatchEvent(new Event("online"));
  };
  window.addEventListener("offline", check);
  void check();
}

/** `work`, or a failure when it takes longer than `ms`. */
export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, rej) => (timer = setTimeout(rej, ms, new Error("No answer in time"))));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Try it until it says that it's done, though not for long. The first try often comes too early: a
 *  network that is back takes a moment to work. */
export async function fewTries(work: () => Promise<boolean>): Promise<void> {
  for (const sec of [0, 3, 10]) {
    if (sec) await new Promise((end) => setTimeout(end, sec * 1000));
    if ((sec && !online()) || (await work())) return;
  }
}

/** The pause between two tries: `ms`, less when the connection comes back, or until `signal` ends it. */
export function breather(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      window.removeEventListener("online", end);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    window.addEventListener("online", end);
    signal.addEventListener("abort", end);
  });
}
