/**
 * Pictures of the category groups (the tiles on /programmes), drawn as the logo's tuning scale:
 * 13 ticks on one grid, whose lengths make the picture, and the needle in the middle.
 *
 *   bun scripts/category-icons/generate.ts
 *
 * writes <slug>.svg (kept in git) and <slug>.png (not kept) next to this file. Upload the PNG in
 * /admin/category-groups; the admin makes the thumbnail and pins it to IPFS.
 */
import sharp from "sharp";

const SIZE = 400;
const MIDDLE = SIZE / 2;
const STEP = 24;
const TICKS_A_SIDE = 6;

/** A stroke from y to y; the same number twice is a dot. */
type Stroke = [from: number, to: number];

interface Picture {
  /** Strokes of the tick `d` steps from the middle (1–6), the same on both sides. */
  tick: (d: number) => Stroke[];
  needle: Stroke[];
  /** Cyan strokes in the needle's column. */
  middle?: Stroke[];
}

/** Values for d = 1…6. */
const at = (d: number, values: number[]): number => values[d - 1]!;

const PICTURES: Record<string, Picture> = {
  // an open book, the needle is the ribbon in its spine
  cetba: {
    tick: (d) => {
      const top = at(d, [142, 120, 105, 97, 95, 98]);
      return [[top, top + 176]];
    },
    needle: [[160, 344]],
  },
  // a crown, the needle is its middle point
  pohadky: {
    tick: (d) => [
      ...(d === 6 ? [[102, 102] as Stroke] : []),
      [at(d, [186, 220, 240, 210, 174, 136]), 272],
      [304, 316],
    ],
    needle: [[84, 84], [124, 272], [304, 316]],
  },
  // an hourglass, the needle is the falling sand
  historie: {
    tick: (d) => {
      const frame: Stroke[] = [[76, 76], [324, 324]];
      if (d === 6) return frame;
      const end = at(d, [182, 164, 146, 126, 108]);
      return [[76, 76], [108, end], [SIZE - end, 292], [324, 324]];
    },
    needle: [[150, 292]],
    middle: [[76, 76], [324, 324]],
  },
  // a stage with the curtain drawn aside, the needle is the actor
  "rozhlasove-hry": {
    tick: (d) => [[80, at(d, [112, 124, 152, 196, 252, 288])], [320, 320]],
    needle: [[182, 182], [218, 288]],
    middle: [[80, 108], [320, 320]],
  },
};

// a round cap needs some length to be drawn
const path = (x: number, strokes: Stroke[]) => strokes.map(([a, b]) => `M${x} ${a}v${Math.max(b - a, 0.01)}`).join("");

function svg({ tick, needle, middle = [] }: Picture): string {
  let ticks = path(MIDDLE, middle);
  for (let n = -TICKS_A_SIDE; n <= TICKS_A_SIDE; n++) if (n) ticks += path(MIDDLE + n * STEP, tick(Math.abs(n)));
  // --brand-tile, --brand and --brand-needle of the light theme, as in favicon.svg
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">
  <rect width="${SIZE}" height="${SIZE}" fill="#0e212e"/>
  <g fill="none" stroke-linecap="round">
    <path stroke="#00aeef" stroke-width="12" d="${ticks}"/>
    <path stroke="#ff3d94" stroke-width="16" d="${path(MIDDLE, needle)}"/>
  </g>
</svg>
`;
}

for (const [slug, picture] of Object.entries(PICTURES)) {
  const source = svg(picture);
  await Bun.write(`${import.meta.dir}/${slug}.svg`, source);
  await sharp(Buffer.from(source), { density: 192 }).resize(800, 800).png().toFile(`${import.meta.dir}/${slug}.png`);
}
