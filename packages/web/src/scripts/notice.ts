// One line above the player. A screen reader always gets it; it shows on the screen when
// something went wrong (a button that silently does nothing would be worse) or when there is
// something to take back.

const SHOWN_MS = 6000;
let timer: ReturnType<typeof setTimeout> | undefined;

export function notice(text: string, opts: { show?: boolean; action?: { label: string; run: () => void } } = {}): void {
  const el = document.getElementById("player-status")!;
  const { action, show = !!action } = opts;
  const hide = () => {
    // not while it's being read or reached for
    if (el.matches(":hover, :focus-within")) timer = setTimeout(hide, 1000);
    else el.classList.remove("is-shown");
  };
  el.textContent = text;
  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      el.classList.remove("is-shown");
      el.textContent = "";
      action.run();
    });
    el.append(" ", btn);
  }
  el.classList.toggle("is-shown", show);
  clearTimeout(timer);
  if (show) timer = setTimeout(hide, SHOWN_MS);
}
