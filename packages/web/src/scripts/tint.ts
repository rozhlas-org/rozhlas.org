// A show's page and the full-screen player take their background tint from the cover: only the
// hue and how strong it is; the lightness comes from the theme (tokens.css), so text keeps its
// contrast. The visible <img> stays a plain one; this reads a second, CORS copy of the same
// (cached) file and gives up quietly when it can't.

import { local } from "./offline.ts";

const SIZE = 24; // the cover is averaged down to this many pixels a side
const SECTORS = 12;

interface Tint {
  hue: number; // OKLCH degrees
  strength: number; // 0 (grey cover) – 1 (vivid)
}
const cache = new Map<string, Promise<Tint | null>>();

function toLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** The hue that carries the most colour, not the average one (that is always brownish). */
function dominant(px: Uint8ClampedArray): Tint {
  const a = new Array<number>(SECTORS).fill(0);
  const b = new Array<number>(SECTORS).fill(0);
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, bl] = [toLinear(px[i]!), toLinear(px[i + 1]!), toLinear(px[i + 2]!)];
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * bl);
    const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * bl);
    const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * bl);
    const x = 1.978 * l - 2.4286 * m + 0.4506 * s;
    const y = 0.0259 * l + 0.7828 * m - 0.8087 * s;
    const sector = Math.floor(((Math.atan2(y, x) / (2 * Math.PI) + 1) % 1) * SECTORS) % SECTORS;
    a[sector]! += x;
    b[sector]! += y;
  }
  let best = 0;
  const sum = (i: number) => {
    // a sector with its neighbours, so a hue on a boundary isn't split in two
    const near = [(i + SECTORS - 1) % SECTORS, i, (i + 1) % SECTORS];
    return [near.reduce((t, n) => t + a[n]!, 0), near.reduce((t, n) => t + b[n]!, 0)] as const;
  };
  for (let i = 1; i < SECTORS; i++) if (Math.hypot(...sum(i)) > Math.hypot(...sum(best))) best = i;
  const [x, y] = sum(best);
  const chroma = Math.hypot(x, y) / (SIZE * SIZE);
  return { hue: Math.round((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, strength: Math.min(1, chroma / 0.06) };
}

function read(url: string): Promise<Tint | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => {
      cache.delete(url); // with a connection it may come the next time
      resolve(null);
    };
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = SIZE;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, SIZE, SIZE);
        resolve(dominant(ctx.getImageData(0, 0, SIZE, SIZE).data));
      } catch {
        resolve(null);
      }
    };
    img.src = local(url);
  });
}

/** Tint `el` after the cover at `url`; without a cover (or on failure) it stays neutral. */
export async function tint(el: HTMLElement, url: string | null | undefined): Promise<void> {
  el.dataset.tint = url ?? "";
  if (url && !cache.has(url)) cache.set(url, read(url));
  const t = url ? await cache.get(url)! : null;
  if (el.dataset.tint !== (url ?? "")) return; // another show took over meanwhile
  if (t) {
    el.style.setProperty("--tint-h", String(t.hue));
    el.style.setProperty("--tint-k", t.strength.toFixed(2));
  } else {
    el.style.removeProperty("--tint-h");
    el.style.removeProperty("--tint-k");
  }
}
