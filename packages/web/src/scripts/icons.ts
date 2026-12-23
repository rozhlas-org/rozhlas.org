// Icons are <use> references into the sprite that Base.astro puts on every page, so neither the
// bundle nor the rendered lists carry path data.
import type { ICON_PATHS } from "../icons-data.ts";

export type IconName = keyof typeof ICON_PATHS;

export function icon(name: IconName, cls = ""): string {
  return `<svg class="icon${cls ? ` ${cls}` : ""}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

/** Show another icon in a button whose state changed (play/pause, plus/tick, empty/full star). */
export function setIcon(button: Element, name: IconName): void {
  button.querySelector("use")?.setAttribute("href", `#i-${name}`);
}
