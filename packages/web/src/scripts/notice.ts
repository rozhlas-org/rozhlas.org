// What the page says of its own accord: to a screen reader (announce), or to everybody in one line
// above the player (notice). A line shows only when something went wrong (a button that silently
// does nothing would be worse) or when there is something to take back.

const AFTER_MS = 150; // when the focus moves as well, what it lands on is read first
const SAID_MS = 8000; // then it goes, or it would be found when reading on to the end of the page
/** Say it to a screen reader. The focus stays where it is and nothing shows. */
export function announce(text: string): void {
  const line = document.createElement("p"); // a new one each time, so a repeated message is read again
  line.textContent = text;
  setTimeout(() => document.getElementById("live")!.append(line), AFTER_MS);
  setTimeout(() => line.remove(), SAID_MS);
}

const SHOWN_MS = 6000;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Show it and say it. An action stays in the page after the line has gone, for those who take
 *  longer to get to it: it shows again when the focus reaches it (styles.css). */
export function notice(text: string, action?: { label: string; run: () => void }): void {
  const el = document.getElementById("player-notice")!;
  const hide = () => {
    // not while it's being read or reached for
    if (el.matches(":hover, :focus-within")) timer = setTimeout(hide, 1000);
    else {
      el.classList.remove("is-shown");
      if (!action) el.textContent = "";
    }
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
  announce(action ? `${text}. Tlačítko ${action.label} je v přehrávači.` : text);
  el.classList.add("is-shown");
  clearTimeout(timer);
  timer = setTimeout(hide, SHOWN_MS);
}

/** A button that deletes things asks first: one press changes its label, the next one counts.
 *  Going elsewhere calls it off. */
export function confirmed(btn: HTMLButtonElement): boolean {
  if (btn.dataset.confirm) return true;
  const label = btn.textContent;
  btn.dataset.confirm = "1";
  btn.textContent = "Opravdu vymazat?";
  announce("Potvrdíte dalším stisknutím.");
  btn.addEventListener(
    "blur",
    () => {
      delete btn.dataset.confirm;
      btn.textContent = label;
    },
    { once: true },
  );
  return false;
}
