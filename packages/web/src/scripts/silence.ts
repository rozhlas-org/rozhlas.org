// Keeps the app running with the screen off while nothing plays for a moment. A phone lets an app in
// the background run only as long as it plays, and Chrome for Android takes even the gap between two
// díly for the end, or a recording that is loaded once more after an outage: its player leaves the
// lock screen, the system doesn't let it back, and mutes or closes the app. (Chrome 145–160 does it
// at once on a locked phone, other versions after half a second.) So a recording of silence plays
// over the gap. It has to start before the other one stops: by the time a page hears of the end, the
// phone has acted on it.

const SECONDS = 10; // it's looped; a sound under five seconds is a mere beep to Chrome and doesn't count
const RATE = 8000;

/** A WAV file of silence. */
function silence(): Blob {
  const size = SECONDS * RATE; // a byte per sample
  const head = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) => [...s].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  head.setUint32(4, 36 + size, true);
  text(8, "WAVEfmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true); // PCM
  head.setUint16(22, 1, true); // mono
  head.setUint32(24, RATE, true);
  head.setUint32(28, RATE, true);
  head.setUint16(32, 1, true);
  head.setUint16(34, 8, true); // bits
  text(36, "data");
  head.setUint32(40, size, true);
  return new Blob([head, new Uint8Array(size).fill(128)], { type: "audio/wav" });
}

let hush: HTMLAudioElement | undefined;
let on = false;

/** Get it ready, during a tap: an iPhone wouldn't let a script start it later. `stopped` is called
 *  when the phone pauses it (a call, headphones pulled out). */
export function prepareSilence(stopped: () => void): void {
  if (hush) return;
  const el = (hush = new Audio(URL.createObjectURL(silence())));
  el.loop = true;
  el.load();
  el.addEventListener("pause", () => {
    if (!on || !el.paused) return; // that was us
    on = false;
    stopped();
  });
  // after a call the phone starts again whatever it has paused
  el.addEventListener("play", () => on || el.pause());
}

export function playSilence(wish: boolean): void {
  const el = hush;
  if (!el || wish === on) return;
  on = wish;
  if (!on) el.pause();
  else el.play().catch(() => el.paused && (on = false)); // unless it was stopped and started again meanwhile
}
