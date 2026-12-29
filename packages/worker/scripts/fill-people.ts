/**
 * Work out who wrote, performs in and directed the shows (core/src/credits.ts) for everything that is
 * stored. The worker does it with each show it saves, so this is for when the rules change.
 *
 * In the worker's container, where the database is:
 *   bun packages/worker/scripts/fill-people.ts            # nothing is written
 *   bun packages/worker/scripts/fill-people.ts --apply
 */
import { count } from "drizzle-orm";
import { createLogger, db, personSlug, readCredits, schema, slugify, sqlite } from "@rozhlas/core";
import { savePeople } from "../src/save-show.ts";

const { people, showPeople, shows } = schema;
const log = createLogger("fill-people");
const apply = process.argv.includes("--apply");

fillPeople();
if (!apply) log.info("dry run, nothing was written");
process.exit(0);

function fillPeople(): void {
  const all = db
    .select({ id: shows.id, title: shows.title, description: shows.description, showName: shows.showName, workAuthors: shows.workAuthors })
    .from(shows)
    .all();
  const spellings = new Map<string, Map<string, number>>(); // slug → how many shows write the name like this
  let credited = 0;
  for (const show of all) {
    const names = new Set(readCredits(show).people.map((p) => p.name));
    if (names.size) credited++;
    for (const name of names) {
      const counts = spellings.get(personSlug(name)) ?? new Map<string, number>();
      spellings.set(personSlug(name), counts.set(name, (counts.get(name) ?? 0) + 1));
    }
  }
  log.info("found", { people: spellings.size, shows: credited, of: all.length });
  if (!apply) return;

  const cs = new Intl.Collator("cs");
  db.transaction((tx) => {
    for (const [slug, counts] of spellings) {
      // The most common spelling, but not another name of theirs (SAME_PERSON in credits.ts).
      const own = (name: string) => Number(slugify(name) === slug);
      const [name] = [...counts].sort(([a, n], [b, m]) => own(b) - own(a) || m - n || cs.compare(a, b))[0]!;
      tx.insert(people).values({ slug, name }).onConflictDoUpdate({ target: people.slug, set: { name } }).run();
    }
  }, { behavior: "immediate" });
  for (let i = 0; i < all.length; i += 500) {
    db.transaction((tx) => all.slice(i, i + 500).forEach((show) => savePeople(tx, show.id, show)), { behavior: "immediate" });
  }
  sqlite.run("DELETE FROM people WHERE id NOT IN (SELECT person_id FROM show_people)");
  const roles = db.select({ role: showPeople.role, shows: count() }).from(showPeople).groupBy(showPeople.role).all();
  log.info("stored", Object.fromEntries(roles.map((r) => [r.role, r.shows])));
}
