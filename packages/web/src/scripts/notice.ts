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

let timer: ReturnType<typeof setTimeout> | undefined;

/** Show it and say it. An action stays in the page after the line has gone, for those who take
 *  longer to get to it: it shows again when the focus reaches it. */
export function notice(text: string, action?: { label: string; run: () => void }): void {
  const el = document.getElementById("player-notice")!;
  const hide = () => {
    // not while it's being read or reached for; a focus that came after a tap doesn't count
    if (el.matches(":hover") || el.querySelector(":focus-visible")) timer = setTimeout(hide, 1000);
    else {
      el.classList.remove("is-shown");
      if (!action) el.textContent = "";
    }
  };
  const show = () => {
    el.classList.add("is-shown");
    clearTimeout(timer);
    timer = setTimeout(hide, 4000 + 70 * text.length); // time to read it and to reach the button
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
    btn.addEventListener("focus", show);
    el.append(" ", btn);
  }
  announce(action ? `${text.replace(/\.?$/, ".")} Tlačítko ${action.label} je v přehrávači.` : text);
  show();
}

const DOUBLE_MS = 500;
let asking: { btn: HTMLButtonElement; since: number; callOff: () => void } | undefined;

/** A button that deletes things asks first: one press turns it into the question, the next one
 *  counts. Going elsewhere or Escape calls it off. A double click or a key held down is one press. */
export function confirmed(press: Event, btn: HTMLButtonElement, question = "Opravdu vymazat?"): boolean {
  if (asking?.btn === btn) {
    // when it was pressed, not now: a busy phone gets to the second half of a double tap late
    if (press.timeStamp - asking.since < DOUBLE_MS) return false;
    asking.callOff();
    return true;
  }
  asking?.callOff();
  const label = btn.innerHTML;
  const over = new AbortController();
  const callOff = () => {
    asking = undefined;
    over.abort();
    delete btn.dataset.confirm;
    btn.innerHTML = label;
  };
  asking = { btn, since: press.timeStamp, callOff };
  btn.dataset.confirm = "";
  btn.textContent = question;
  announce("Potvrdíte dalším stisknutím.");
  const { signal } = over;
  btn.addEventListener("blur", callOff, { signal });
  // Safari doesn't focus a button that is tapped, so it doesn't blur either
  document.addEventListener("pointerdown", (e) => btn.contains(e.target as Node) || callOff(), { signal });
  btn.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") callOff();
      if (e.key === "Escape" || e.repeat) e.preventDefault();
    },
    { signal },
  );
  return false;
}
