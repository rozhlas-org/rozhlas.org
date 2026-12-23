// Dates, sizes and schedules as the admin shows them. The server runs in UTC, the people reading
// this don't, so every time here is Prague's.
import { formatCount, plural } from "../../../web/src/scripts/format.ts";

const PRAGUE = new Intl.DateTimeFormat("cs-CZ", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const NBSP = "\u00a0";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The parts of a moment on a Prague clock: { day: "23. 12.", year: "2026", hour: 9, time: "9:32" } */
function prague(at: Date | number) {
  const p = Object.fromEntries(PRAGUE.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.day}.${NBSP}${p.month}.`, year: p.year!, hour: Number(p.hour), time: `${Number(p.hour)}:${p.minute}` };
}

export const pragueHour = (at: Date | number): number => prague(at).hour;
export const clock = (at: Date | number): string => prague(at).time;

/** "23. 12. 2026 9:32" */
export function fullTime(at: Date): string {
  const p = prague(at);
  return `${p.day}${NBSP}${p.year} ${p.time}`;
}

/** "23. 12.", with the year when it isn't this one. */
export function shortDay(at: Date, now = new Date()): string {
  const p = prague(at);
  return p.year === prague(now).year ? p.day : `${p.day}${NBSP}${p.year}`;
}

/** "dnes", "včera", "21. 12.", "21. 12. 2025" */
export function day(at: Date, now = new Date()): string {
  const p = prague(at);
  const same = (d: Date | number) => prague(d).day === p.day && prague(d).year === p.year;
  return same(now) ? "dnes" : same(now.getTime() - DAY) ? "včera" : shortDay(at, now);
}

/** "dnes 9:32" */
export const dayTime = (at: Date, now = new Date()): string => `${day(at, now)}${NBSP}${prague(at).time}`;

/** "před 5 min"; anything older than a day gets a date. */
export function ago(at: Date, now = new Date()): string {
  const ms = now.getTime() - at.getTime();
  if (ms < 60_000) return "právě teď";
  if (ms < HOUR) return `před ${Math.floor(ms / 60_000)}${NBSP}min`;
  if (ms < DAY) return `před ${Math.floor(ms / HOUR)}${NBSP}h`;
  return shortDay(at, now);
}

/** "1,1 TB" */
export function formatBytes(bytes: number | null): string {
  const units = ["B", "kB", "MB", "GB", "TB"];
  let n = bytes ?? 0;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  const digits = n >= 100 || i === 0 ? 0 : 1;
  return `${n.toFixed(digits).replace(".", ",")}${NBSP}${units[i]}`;
}

/** "99,9 %"; never rounded up to a hundred. */
export function percent(part: number, total: number): string {
  if (!total) return `0${NBSP}%`;
  const p = Math.floor((part / total) * 1000) / 10;
  return `${String(p).replace(".", ",")}${NBSP}%`;
}

/** How long something took: "14 s", "3 min" */
export function took(from: Date, to: Date): string {
  const s = Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));
  return s < 90 ? `${s}${NBSP}s` : `${Math.round(s / 60)}${NBSP}min`;
}

/** A cron line that runs evenly through the day ("31 5,11,17,23 * * *"): every how many hours,
 *  and when next. Null for any other. The worker reads cron in UTC. */
export function evenSchedule(cron: string, now = new Date()): { everyHours: number; next: Date } | null {
  const m = cron.match(/^(\d+) (?:\*\/(\d+)|([\d,]+)) \* \* \*$/);
  if (!m) return null;
  const hours = m[3]
    ? m[3].split(",").map(Number).sort((a, b) => a - b)
    : Array.from({ length: Math.ceil(24 / Number(m[2])) }, (_, i) => i * Number(m[2]));
  const everyHours = 24 / hours.length;
  if (!hours.every((h, i) => h === hours[0]! + i * everyHours)) return null;
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const at = (day: number, h: number) => midnight + day * DAY + h * HOUR + Number(m[1]) * 60_000;
  const next = [...hours.map((h) => at(0, h)), at(1, hours[0]!)].find((t) => t > now.getTime())!;
  return { everyHours, next: new Date(next) };
}

/** Czech Radio's source names start with the station: "Český rozhlas Vltava — Akademie". */
export function splitSource(title: string): { name: string; station: string } {
  const cut = title.indexOf(" — ");
  if (cut < 0) return { name: title, station: "" };
  const name = title.slice(cut + 3);
  return { name: name[0]!.toUpperCase() + name.slice(1), station: title.slice(0, cut) };
}

export const countRuns = (n: number): string => `${formatCount(n)}${NBSP}${plural(n, "běh", "běhy", "běhů")}`;
export const countRecordings = (n: number): string => `${formatCount(n)}${NBSP}${plural(n, "nahrávka", "nahrávky", "nahrávek")}`;

/** "a · b · c" from the parts that exist; the dot stays with the word before it. */
export const dots = (parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(`${NBSP}· `);
