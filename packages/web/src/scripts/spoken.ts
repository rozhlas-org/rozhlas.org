// How the texts sound. Short forms made for the eye come out of a Czech voice as letters ("1 h
// 52 min"), as a time of day ("12:34") or as a row of numbers ("22. 12."), so a screen reader gets
// the same fact in words.

import { dots, esc, MONTHS, plural } from "./format.ts";

type Forms = readonly [one: string, few: string, many: string];
const LENGTH: readonly Forms[] = [
  ["hodina", "hodiny", "hodin"],
  ["minuta", "minuty", "minut"],
  ["sekunda", "sekundy", "sekund"],
];
const GENITIVE: readonly Forms[] = [
  ["hodiny", "hodin", "hodin"],
  ["minuty", "minut", "minut"],
  ["sekundy", "sekund", "sekund"],
];

/** [1, 52, 0] → "1 hodina 52 minut" */
function units(amounts: readonly number[], forms: readonly Forms[]): string {
  return amounts.map((n, i) => (n ? `${n} ${plural(n, ...forms[i]!)}` : "")).filter(Boolean).join(" ");
}

const split = (sec: number): number[] => {
  const s = Math.max(0, Math.floor(sec || 0));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
};

/** A place in a recording, which is written as a clock (formatDuration): "12 minut 34 sekund". */
export const sayTime = (sec: number): string => units(split(sec), LENGTH) || "začátek";
/** The same after "od" and "z": "1 minuty 2 sekund". */
export const sayTimeFrom = (sec: number): string => units(split(sec), GENITIVE) || "začátku";

/** The words for a text put together by format.ts. Its non-breaking spaces tell our own lengths,
 *  dates and counts from numbers that happen to be in a title. */
export function aloud(text: string): string {
  return text
    .replace(/\u00a0· /g, ", ")
    .replace(/(\d)\u00a0(?=\d{3}(?!\d))/g, "$1") // "32 454" would be read as two numbers
    .replace(/(\d{1,2})\.\u00a0(\d{1,2})\.(?:\u00a0(\d{4}))?/g, (_, day, month, year) => `${day}. ${MONTHS[month - 1]}${year ? ` ${year}` : ""}`)
    .replace(/(zbývá )?(\d+)\u00a0(h|min|s)(?:\u00a0(\d+)\u00a0min)?(?!\p{L})/gu, (_, left, n, unit, min) => {
      const amounts = { h: [+n, +(min ?? 0), 0], min: [0, +n, 0], s: [0, 0, +n] }[unit as "h" | "min" | "s"];
      return (left ? `${plural(+n, "zbývá", "zbývají", "zbývá")} ` : "") + units(amounts, LENGTH);
    })
    .replace(/\u00a0/g, " ");
}

/** A text for the page: written in its short form, said in words. The words lie over what they
 *  stand for (.say), so a finger finds them in the same place, and they are one piece of text, so
 *  a phone's screen reader takes the whole line in one go.
 *  Not for a button or a link: what is written on those has to be in their name as it is, or
 *  they can't be operated by voice. */
export function spoken(text: string, said = aloud(text)): string {
  if (said === text.replace(/\u00a0/g, " ")) return esc(text);
  return `<span aria-hidden="true">${esc(text)}</span><span class="say">${esc(said)}</span>`;
}

/** A line of facts: "Paula Hawkins · 22. 12. · 10 dílů". */
export const factLine = (parts: Parameters<typeof dots>[0]): string => spoken(dots(parts));
