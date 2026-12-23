// The text of a recording. Speech recognition hands it over in pieces of a few seconds, often cut in
// the middle of a sentence. Here they are joined into paragraphs, each with a button that plays from
// its beginning.
//
// A paragraph's text is one piece. With an element around every few words, as it used to be, a
// screen reader found thousands of buttons and VoiceOver on a phone stopped at every one. A mouse
// can still play from the very words it points at, and the words being spoken are still marked:
// both go by the place in the text and are drawn with the CSS Custom Highlight API.

import type { ShowTranscriptPart } from "./api.ts";
import { esc, formatDuration } from "./format.ts";

type Mark = [at: number, sec: number];
export interface Paragraph {
  text: string;
  /** Where each piece begins in the text, and the second it's spoken at. */
  marks: Mark[];
}

const LONG = 320; // characters, about half a minute: from here on, a sentence's end ends the paragraph too
const TOO_LONG = 800; // no such end has come
const PAUSE_SEC = 2.5; // silence or music as long as this is a break in the text as well

export function paragraphs(pieces: ShowTranscriptPart["segments"]): Paragraph[] {
  const out: Paragraph[] = [];
  let now: Paragraph | undefined;
  let end = 0;
  for (const piece of pieces) {
    const text = piece.text.trim();
    if (!text) continue;
    const size = now?.text.length ?? 0;
    const over = size > TOO_LONG || (size > LONG && /[.!?…]["'“”’)]*$/.test(now!.text)) || piece.start - end > PAUSE_SEC;
    if (!now || over) out.push((now = { text: "", marks: [] }));
    else now.text += " ";
    now.marks.push([now.text.length, Math.max(0, Math.floor(piece.start))]);
    now.text += text;
    end = piece.end;
  }
  return out;
}

export function transcriptHtml(part: ShowTranscriptPart): string {
  const pieces = part.segments.length ? part.segments : [{ start: 0, end: 0, text: part.text }];
  return paragraphs(pieces)
    .map(({ text, marks }) => {
      const sec = marks[0]![1];
      const at = formatDuration(sec) || "0:00";
      return (
        `<p class="tx" data-marks="${marks.map((m) => m.join(":")).join(" ")}">` +
        `<button class="tx__time" type="button" data-sec="${sec}" aria-label="Přehrát od ${at}">${at}</button>${esc(text)}</p>`
      );
    })
    .join("");
}

/** A piece of a paragraph that is in the page. */
export interface Piece {
  sec: number;
  p: HTMLElement;
  range: Range;
}

export function piecesOf(p: HTMLElement): Piece[] {
  const text = p.lastChild as Text;
  const marks = p.dataset.marks!.split(" ").map((m) => m.split(":").map(Number) as Mark);
  return marks.map(([at, sec], i) => {
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, i + 1 < marks.length ? marks[i + 1]![0] - 1 : text.length);
    return { sec, p, range };
  });
}

/** The piece under the mouse. */
function pieceAt(e: MouseEvent): Piece | undefined {
  const p = (e.target as Element).closest<HTMLElement>(".tx");
  if (!p) return;
  const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  const old = caret ? null : document.caretRangeFromPoint?.(e.clientX, e.clientY); // Safari before 26.2
  const [node, offset] = caret ? [caret.offsetNode, caret.offset] : [old?.startContainer, old?.startOffset ?? 0];
  if (node !== p.lastChild) return;
  return piecesOf(p).findLast((piece) => piece.range.startOffset <= offset);
}

/** From which second a click in the text wants to play. Selecting some of it is not a click. */
export function clickedSec(e: MouseEvent): number | undefined {
  const time = (e.target as Element).closest<HTMLElement>(".tx__time");
  if (time) return Number(time.dataset.sec);
  return getSelection()?.isCollapsed === false ? undefined : pieceAt(e)?.sec;
}

/** Mark words in the text (::highlight in styles.css), or with no range unmark them. */
export function mark(name: "tx-now" | "tx-aim", range?: Range): void {
  if (!("highlights" in CSS)) return;
  if (range) CSS.highlights.set(name, new Highlight(range));
  else CSS.highlights.delete(name);
}

/** Show with a mouse which words a click would play from. */
export function wireAim(): void {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  document.addEventListener("pointermove", (e) => mark("tx-aim", pieceAt(e)?.range), { passive: true });
}
