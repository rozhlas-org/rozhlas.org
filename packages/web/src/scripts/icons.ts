// Icons are <use> references into the sprite that Base.astro puts on every page, so neither the
// bundle nor the rendered lists carry path data.
import type { ICON_PATHS } from "../icons-data.ts";
import { attr } from "./format.ts";

export type IconName = keyof typeof ICON_PATHS;

export function icon(name: IconName, cls = ""): string {
  return `<svg class="icon${cls ? ` ${cls}` : ""}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

/** The inside of a button with a hint for a mouse. On the button itself a screen reader would read
 *  the hint after the name, which says the same. */
export const tip = (hint: string, inner: string): string => `<span title="${attr(hint)}">${inner}</span>`;

/** Show another icon in a button whose state changed (play/pause, plus/tick, empty/full star). */
export function setIcon(button: Element, name: IconName): void {
  button.querySelector("use")?.setAttribute("href", `#i-${name}`);
}
