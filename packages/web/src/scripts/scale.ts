// The player's tuning scale: every tick is real time, so a long recording looks long. One tick
// is a minute on a usual díl; the step grows with the length so that ticks never crowd.

// [ticks up to this many minutes, minutes per tick, ticks per long one]
const STEPS: [number, number, number][] = [
  [6, 0.25, 4],
  [70, 1, 5],
  [150, 2, 5],
  [360, 5, 6],
  [Infinity, 15, 4],
];
const EMPTY_MIN = 30; // nothing loaded: a plain half hour

export function fitScale(scale: HTMLElement, labels: HTMLElement, durationSec: number): void {
  const min = durationSec > 0 ? durationSec / 60 : EMPTY_MIN;
  const key = String(Math.round(min * 60));
  if (scale.dataset.sec === key) return;
  scale.dataset.sec = key;
  const [, step, long] = STEPS.find(([upTo]) => min <= upTo)!;
  let ticks = "";
  let marks = "";
  for (let i = 0; i * step <= min; i++) {
    const x = `${((i * step) / min) * 100}%`;
    const isLong = i % long === 0;
    ticks += `<line x1="${x}" x2="${x}" y1="0" y2="${isLong ? "100%" : "50%"}"/>`;
    // a label closer than this to the end would run out of the scale
    if (isLong && durationSec > 0 && (i * step) / min < 0.97) marks += `<span style="left:${x}">${i * step}</span>`;
  }
  scale.querySelectorAll("svg").forEach((svg) => (svg.innerHTML = ticks));
  labels.innerHTML = marks;
}
