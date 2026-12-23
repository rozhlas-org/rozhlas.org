/** Something left a list: a keyboard and a screen reader go on from what took its place. `at` is
 *  its former place among the elements that `sel` matches. */
export function successor(sel: string, at: number): HTMLElement | undefined {
  const left = document.querySelectorAll<HTMLElement>(sel);
  return left[Math.min(at, left.length - 1)];
}

/** Replace what's in `el`. If the focus was in there, it goes to the first control of the new content. */
export function refill(el: HTMLElement, html: string): void {
  const focused = el.contains(document.activeElement);
  el.innerHTML = html;
  if (focused) el.querySelector<HTMLElement>("button, a")?.focus({ preventScroll: true });
}
