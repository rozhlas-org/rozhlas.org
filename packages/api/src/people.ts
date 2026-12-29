// Who wrote, performs in and directed the shows, as core/credits.ts reads it, and the ways from a
// person to everything else they made.
import { and, count, countDistinct, eq, gte, sql } from "drizzle-orm";
import { db, getEmbedding, personSlug, readCredits, schema, type Role } from "@rozhlas/core";
import { fresh, l2, listShows, NEWEST, playable, showItemsByIds, similarShows, type Seen, type ShowListItem } from "./queries.ts";

const { people, showPeople, shows } = schema;

export const ROLES: readonly Role[] = ["author", "performer", "director"];

// Only somebody with this many shows has a place in a list, in the search or a link at a show: with
// one it would lead back to the same show. An author's name is a link always, as people expect it to be.
const MIN_SHOWS = 2;
const ROW_ITEMS = 6; // two full lines on a wide screen
const ROWS = 2; // of authors, when a show has more of them
const NEAREST_OF = 60; // the newest shows of an author that the nearest are picked from
const CACHE_MS = 5 * 60_000; // new shows come a few times a day

interface Person extends Record<Role, number> {
  id: number;
  slug: string;
  name: string;
  surname: string;
  /** What the surname is listed under. */
  letter: string;
  /** Shows in whatever role. */
  count: number;
}

const alphabet = new Intl.Collator("cs");
const SURNAME = /\S+(?: ze? \p{Lu}\S*| (?:st|ml)\.)?$/u; // "Čapek", "Teplý ml.", "Jiří z Poděbrad"

/** Ch, Č, Ř, Š and Ž are letters of their own in the Czech alphabet, other accents don't count. */
function letterOf(surname: string): string {
  const letter = /^(?:ch|[čřšž])/iu.exec(surname)?.[0] ?? surname.normalize("NFD")[0]!;
  return letter[0]!.toUpperCase() + letter.slice(1).toLowerCase();
}

let known: { at: number; people: Map<string, Person> } | undefined;

/** Everybody with enough shows by their slug, in the order of surnames. */
function linked(): Map<string, Person> {
  if (known && Date.now() - known.at < CACHE_MS) return known.people;
  const inRole = (role: Role) => sql<number>`sum(${showPeople.role} = ${role})`;
  const rows = db
    .select({
      id: people.id, slug: people.slug, name: people.name, count: countDistinct(showPeople.showId),
      author: inRole("author"), performer: inRole("performer"), director: inRole("director"),
    })
    .from(showPeople)
    .innerJoin(people, eq(people.id, showPeople.personId))
    .groupBy(people.id)
    .having(gte(countDistinct(showPeople.showId), MIN_SHOWS))
    .all();
  const all = rows.map((p): Person => {
    const surname = p.name.match(SURNAME)![0];
    return { ...p, surname, letter: letterOf(surname) };
  });
  all.sort((a, b) => alphabet.compare(a.surname, b.surname) || alphabet.compare(a.name, b.name));
  known = { at: Date.now(), people: new Map(all.map((p) => [p.slug, p])) };
  return known.people;
}

export const linkedSlugs = (): string[] => [...linked().keys()];

/** The list of authors, performers or directors by surname. */
export function listPeople(role: Role) {
  return [...linked().values()]
    .filter((p) => p[role] >= MIN_SHOWS)
    .map(({ slug, name, surname, letter, [role]: count }) => ({ slug, name, surname, letter, count }));
}

export interface FoundPerson {
  slug: string;
  name: string;
  count: number;
}
/** People a search asks for: every word of it is one of their names, and not only the first name. */
export function findPeople(query: string): FoundPerson[] {
  const words = personSlug(query).split("-");
  return [...linked().values()]
    .filter(({ slug }) => {
      const names = slug.split("-");
      return words.every((w) => names.includes(w)) && words.some((w) => w.length > 1 && names.includes(w, 1));
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map(({ slug, name, count }) => ({ slug, name, count }));
}

/** A person and a page of their shows, in one role or in any; null when there is nobody like that. */
export async function getPerson(slug: string, opts: { role?: string; page?: number }) {
  const [person] = await db.select().from(people).where(eq(people.slug, personSlug(slug))).limit(1);
  if (!person) return null;
  const theirs = eq(showPeople.personId, person.id);
  const [all] = await db.select({ count: countDistinct(showPeople.showId) }).from(showPeople).where(theirs);
  const counts = await db.select({ role: showPeople.role, count: count() }).from(showPeople).where(theirs).groupBy(showPeople.role);
  if (!all?.count) return null;
  const roles = ROLES.flatMap((role) => counts.filter((c) => c.role === role));
  const role = roles.find((r) => r.role === opts.role)?.role;
  const list = await listShows({ person: { id: person.id, role }, page: opts.page });
  return { slug: person.slug, name: person.name, count: all.count, roles, role: role ?? null, ...list };
}

type Texts = Parameters<typeof readCredits>[0];

/** What a show's page says about its people. */
export function showCredits(show: Texts) {
  const { people, about, lines } = readCredits(show);
  return {
    // The site from before 2026-12-26, which phones may still have, prints all of these as authors.
    people: people.filter((p) => p.role === "author").map(({ name, role }) => ({ name, role })),
    credits: {
      /** The description without the credits at its end, and those line by line. */
      about,
      lines,
      /** Whose name is a link, as it stands in the texts, and if they wrote other shows as well. */
      people: people
        .map(({ name, role, written = name }) => ({ name: written, slug: personSlug(name), role }))
        .filter((p) => p.role === "author" || linked().has(p.slug))
        .map((p) => (p.role === "author" ? { ...p, more: (linked().get(p.slug)?.author ?? 0) >= MIN_SHOWS } : p)),
    },
  };
}

export interface RelatedShows {
  /** Others by the same authors. */
  authors: (FoundPerson & { items: ShowListItem[] })[];
  similar: ShowListItem[];
}
/** Where to go from a show: a row from each of its authors, then what is like it. Nothing is there
 *  twice, and nothing by those authors is among the similar ones. */
export async function relatedShows(slug: string): Promise<RelatedShows> {
  const [show] = await db
    .select({ id: shows.id, title: shows.title, description: shows.description, showName: shows.showName, workAuthors: shows.workAuthors })
    .from(shows)
    .where(eq(shows.slug, slug))
    .limit(1);
  if (!show) return { authors: [], similar: [] };
  const seen: Seen = new Set();
  fresh(seen, show);
  const vector = getEmbedding(show.id);
  const distance = (id: number): number => {
    const other = getEmbedding(id);
    return vector && other?.length === vector.length ? l2(vector, other) : Infinity;
  };

  const authors: RelatedShows["authors"] = [];
  for (const { name, role } of readCredits(show).people) {
    const author = role === "author" ? linked().get(personSlug(name)) : undefined;
    if (!author || authors.length === ROWS) continue;
    const theirs = await db
      .select({ id: shows.id, title: shows.title })
      .from(showPeople)
      .innerJoin(shows, eq(shows.id, showPeople.showId))
      .where(and(eq(showPeople.personId, author.id), eq(showPeople.role, "author")))
      .orderBy(...NEWEST);
    const others = theirs.filter((s) => fresh(seen, s)).slice(0, NEAREST_OF);
    const far = new Map(others.map((s) => [s.id, distance(s.id)]));
    const nearest = [...far.keys()].sort((a, b) => far.get(a)! - far.get(b)! || 0);
    const cards = await showItemsByIds(nearest);
    const items = nearest.map((id) => cards.get(id)!).filter(playable).slice(0, ROW_ITEMS);
    if (items.length) authors.push({ slug: author.slug, name: author.name, count: author.count, items });
  }
  return { authors, similar: await similarShows(show.id, 8, seen) };
}
