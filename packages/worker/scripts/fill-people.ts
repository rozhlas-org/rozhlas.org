/**
 * Read who wrote, performs in and directed the shows out of their texts (core/src/credits.ts), for
 * everything that is stored. The worker does it with each show it saves, so this is for when the
 * rules change.
 *
 * With --serials it first takes over the serials' own descriptions, which end with the credits and
 * which we didn't read before 2026-12-26. One that says more than ours replaces it; ours is kept in
 * a file next to the database and the show gets a new vector. What the source answers goes into
 * <file>, so that a dry run, or a run that didn't finish, isn't a reason to ask again.
 *
 * In the worker's container, where the database and the keys are:
 *   bun packages/worker/scripts/fill-people.ts [--serials <file>]            # nothing is written
 *   bun packages/worker/scripts/fill-people.ts [--serials <file>] --apply
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { count, eq, isNotNull } from "drizzle-orm";
import { cleanDescription, createLogger, databaseFile, db, personSlug, readCredits, schema, slugify, sqlite } from "@rozhlas/core";
import { embedShows, getProvider } from "@rozhlas/embeddings";
import { createScrapeCtx, longerDescription, serialDescription } from "@rozhlas/scrapers";
import { savePeople } from "../src/save-show.ts";

const { people, showEmbeddings, showPeople, shows } = schema;
const log = createLogger("fill-people");
const { serials: file, apply } = parseArgs({ options: { serials: { type: "string" }, apply: { type: "boolean" } } }).values;

if (file) await takeDescriptions(file);
fillPeople();
if (apply) await embedShows(getProvider()); // those without a vector
else log.info("dry run, nothing was written");
process.exit(0);

async function takeDescriptions(file: string): Promise<void> {
  const serials = db
    .select({ id: shows.id, uuid: shows.sourceId, description: shows.description, raw: shows.rawJson })
    .from(shows)
    .where(isNotNull(shows.rawJson))
    .all()
    .filter((s) => JSON.parse(s.raw!).serial === s.uuid);
  const own = new Map<string, string>(existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const ctx = createScrapeCtx({ log });
  for (const { uuid } of serials.filter((s) => !own.has(s.uuid))) {
    try {
      const text = await serialDescription(ctx, uuid);
      own.set(uuid, text);
      appendFileSync(file, `${JSON.stringify([uuid, text])}\n`);
      if (own.size % 100 === 0) log.info("read", { done: own.size, of: serials.length });
    } catch (err) {
      log.warn("not read", { serial: uuid, err: String(err) });
    }
    await Bun.sleep(300);
  }

  const changed = serials.flatMap(({ id, uuid, description }) => {
    const longer = cleanDescription(longerDescription(description ?? "", own.get(uuid) ?? ""));
    return longer === (description ?? "") ? [] : [{ id, description, longer }];
  });
  log.info("serials with a longer description at the source", { changed: changed.length, of: serials.length });
  if (!apply || !changed.length) return;
  const before = join(dirname(databaseFile), `descriptions-before-${new Date().toISOString().slice(0, 16)}.json`);
  writeFileSync(before, JSON.stringify(changed.map(({ id, description }) => ({ id, description }))));
  db.transaction((tx) => {
    for (const { id, longer } of changed) {
      tx.update(shows).set({ description: longer }).where(eq(shows.id, id)).run();
      tx.delete(showEmbeddings).where(eq(showEmbeddings.showId, id)).run(); // search has the old vector until there's a new one
    }
  }, { behavior: "immediate" });
}

function fillPeople(): void {
  const all = db.select({ id: shows.id, title: shows.title, description: shows.description, showName: shows.showName }).from(shows).all();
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
