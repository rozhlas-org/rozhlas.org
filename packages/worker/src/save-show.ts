import { and, asc, eq, isNull } from "drizzle-orm";
import { cleanDescription, db, personSlug, readCredits, schema, showSlug, slugify } from "@rozhlas/core";
import type { ScrapedPart, ScrapedShow } from "@rozhlas/scrapers";

const { shows, showParts, audioFiles, people, showPeople, categories, showCategories, artworks } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface SaveShowResult {
  showId: number;
  /** The show already exists under a *different* source (a station mirror); nothing was saved. */
  mirrored: boolean;
  /** An existing show's title, programme or description changed → its embedding is stale. */
  textChanged: boolean;
  /** Audio rows that still have no CID → fetch them. */
  acquire: number[];
  /** Cover row that still needs pinning. */
  artworkId: number | null;
}

/**
 * Save one scraped show — row, díly, audio, people, categories, cover — in one transaction,
 * writing only what changed. A scheduled crawl re-reads mostly known shows; rewriting them all
 * re-indexed their text and moved `updatedAt` (the sitemap's lastmod) for nothing. Queueing
 * follow-up jobs is the caller's business, after the commit.
 */
export function saveShow(sourceKey: string, s: ScrapedShow): SaveShowResult {
  // IMMEDIATE: we read before we write, and the API may commit a play count in between —
  // upgrading a stale read snapshot fails with SQLITE_BUSY without waiting.
  return db.transaction((tx) => save(tx, sourceKey, s), { behavior: "immediate" });
}

function save(tx: Tx, sourceKey: string, s: ScrapedShow): SaveShowResult {
  // Cross-source dedup: a source id is globally unique across stations, so the same id under
  // a different source is the same content (e.g. a fairy tale airing on both Dvojka `pohadka`
  // and `junior-pribehy`). Keep whichever source scraped it first; skip the mirror to avoid
  // duplicate catalog rows and redundant audio acquisition.
  const known = tx.select().from(shows).where(eq(shows.sourceId, s.sourceId)).all();
  const prev = known.find((r) => r.sourceKey === sourceKey);
  if (!prev && known.length) {
    return { showId: known[0]!.id, mirrored: true, textChanged: false, acquire: [], artworkId: null };
  }

  // A full scrape replaces stored values (but never erases one it lacks). A partial one saw
  // only a serial's newest díly — their title, description and cover are the díl's, not the
  // serial's — so it only fills gaps.
  const merge = <T>(scraped: T | null | undefined, stored: T | null | undefined): T | null =>
    (s.partial ? (stored ?? scraped) : (scraped ?? stored)) ?? null;
  const fields = {
    title: merge(s.title, prev?.title)!,
    description: merge(cleanDescription(s.description) || null, prev?.description),
    workAuthors: merge(s.workAuthors, prev?.workAuthors),
    showName: merge(s.showName, prev?.showName),
    rawJson: merge(s.raw ? JSON.stringify(s.raw) : null, prev?.rawJson),
  };
  const showId =
    prev?.id ??
    tx
      .insert(shows)
      .values({
        ...fields,
        sourceKey,
        sourceId: s.sourceId,
        slug: showSlug(s.title, sourceKey, s.sourceId),
        language: s.language ?? "cs",
      })
      .returning({ id: shows.id })
      .get().id;

  const acquire = s.parts?.length
    ? saveParts(tx, showId, s.parts)
    : s.media
      ? saveAudio(tx, showId, null, s.media)
      : [];

  // Length, air date and the díl titles (for full-text search) describe the whole serial, so
  // take them from all its stored díly — not from the ones this run happened to see.
  const whole = s.parts?.length ? serialTotals(tx, showId) : null;
  const want = {
    ...fields,
    durationSec: whole?.durationSec ?? s.durationSec ?? prev?.durationSec ?? null,
    publishedAt: whole?.publishedAt ?? s.publishedAt ?? prev?.publishedAt ?? null,
    partsText: whole?.partsText ?? null,
  };
  const textChanged =
    !!prev &&
    (prev.title !== want.title || prev.description !== want.description || prev.showName !== want.showName);
  if (
    !prev ||
    textChanged ||
    prev.workAuthors !== want.workAuthors ||
    prev.partsText !== want.partsText ||
    prev.durationSec !== want.durationSec ||
    prev.publishedAt?.getTime() !== want.publishedAt?.getTime()
  ) {
    tx.update(shows).set(want).where(eq(shows.id, showId)).run();
  }

  savePeople(tx, showId, want);
  for (const title of s.categories ?? []) saveCategory(tx, showId, title);
  const artworkId = s.artworkUrl ? saveCover(tx, showId, s.artworkUrl, !!s.partial) : null;
  return { showId, mirrored: false, textChanged, acquire, artworkId };
}

/** Length, latest air date and searchable díl titles over every stored díl of a serial. */
export function serialTotals(tx: Tx, showId: number) {
  const parts = tx
    .select({ title: showParts.title, durationSec: showParts.durationSec, publishedAt: showParts.publishedAt })
    .from(showParts)
    .where(eq(showParts.showId, showId))
    .orderBy(asc(showParts.idx))
    .all();
  return {
    durationSec: parts.reduce((n, p) => n + (p.durationSec ?? 0), 0) || null,
    publishedAt: parts.reduce<Date | null>((d, p) => (p.publishedAt && (!d || p.publishedAt > d) ? p.publishedAt : d), null),
    partsText: parts.map((p) => p.title?.trim()).filter(Boolean).join(" \n ") || null,
  };
}

/** Upsert the scraped díly and their audio; returns the audio rows still without a CID. */
function saveParts(tx: Tx, showId: number, parts: ScrapedPart[]): number[] {
  const stored = tx.select().from(showParts).where(eq(showParts.showId, showId)).all();
  const byIdx = new Map(stored.map((p) => [p.idx, p]));
  const acquire: number[] = [];
  const saveOne = (idx: number, p: ScrapedPart) => {
    const prev = byIdx.get(idx);
    const want = { title: p.title ?? null, durationSec: p.durationSec ?? null, publishedAt: p.publishedAt ?? null };
    let partId = prev?.id;
    if (partId === undefined) {
      const row = tx.insert(showParts).values({ showId, idx, ...want }).returning().get();
      byIdx.set(idx, row);
      partId = row.id;
    } else if (
      prev!.title !== want.title ||
      prev!.durationSec !== want.durationSec ||
      prev!.publishedAt?.getTime() !== want.publishedAt?.getTime()
    ) {
      tx.update(showParts).set(want).where(eq(showParts.id, partId)).run();
    }
    acquire.push(...saveAudio(tx, showId, partId, p.media));
  };

  for (const p of parts) if (p.idx !== undefined) saveOne(p.idx, p);
  // The source left these unnumbered. A position guessed from what this run saw would, in an
  // incremental run, land on díl 1 — so recognise the díl by its audio, else append it.
  for (const p of parts) {
    if (p.idx !== undefined) continue;
    const same = tx
      .select({ idx: showParts.idx })
      .from(audioFiles)
      .innerJoin(showParts, eq(showParts.id, audioFiles.partId))
      .where(and(eq(audioFiles.showId, showId), eq(audioFiles.manifestUrl, p.media.url)))
      .get();
    saveOne(same?.idx ?? Math.max(0, ...byIdx.keys()) + 1, p);
  }
  return acquire;
}

/** Upsert the audio row of a show (`partId` null) or díl; returns its id if it has no CID yet. */
function saveAudio(tx: Tx, showId: number, partId: number | null, media: { kind: string; url: string }): number[] {
  const prev = tx
    .select({ id: audioFiles.id, cid: audioFiles.ipfsCid, url: audioFiles.manifestUrl, kind: audioFiles.manifestKind })
    .from(audioFiles)
    .where(and(eq(audioFiles.showId, showId), partId === null ? isNull(audioFiles.partId) : eq(audioFiles.partId, partId)))
    .get();
  const source = { manifestUrl: media.url, manifestKind: media.kind };
  if (!prev) {
    return [tx.insert(audioFiles).values({ showId, partId, ...source }).returning({ id: audioFiles.id }).get().id];
  }
  if (prev.url !== media.url || prev.kind !== media.kind) {
    tx.update(audioFiles).set(source).where(eq(audioFiles.id, prev.id)).run();
  }
  return prev.cid === null ? [prev.id] : [];
}

/** Who made the show, as its stored text says. */
export function savePeople(tx: Tx, showId: number, text: Parameters<typeof readCredits>[0]): void {
  const want = new Map(readCredits(text).people.map((p) => [`${p.role} ${personSlug(p.name)}`, p]));
  const stored = tx
    .select({ personId: people.id, slug: people.slug, role: showPeople.role })
    .from(showPeople)
    .innerJoin(people, eq(people.id, showPeople.personId))
    .where(eq(showPeople.showId, showId))
    .all();
  for (const { personId, slug, role } of stored) {
    if (want.delete(`${role} ${slug}`)) continue;
    tx.delete(showPeople)
      .where(and(eq(showPeople.showId, showId), eq(showPeople.personId, personId), eq(showPeople.role, role)))
      .run();
  }
  for (const { name, role } of want.values()) {
    const slug = personSlug(name);
    tx.insert(people).values({ slug, name }).onConflictDoNothing().run();
    const { id } = tx.select({ id: people.id }).from(people).where(eq(people.slug, slug)).get()!;
    tx.insert(showPeople).values({ showId, personId: id, role }).run();
  }
}

function saveCategory(tx: Tx, showId: number, title: string): void {
  const key = slugify(title) || title;
  tx.insert(categories).values({ key, title }).onConflictDoNothing().run();
  const { id } = tx.select({ id: categories.id }).from(categories).where(eq(categories.key, key)).get()!;
  tx.insert(showCategories).values({ showId, categoryId: id }).onConflictDoNothing().run();
}

/** Upsert the show's cover; returns its row id when it has yet to be pinned. */
function saveCover(tx: Tx, showId: number, sourceUrl: string, keepExisting: boolean): number | null {
  const prev = tx
    .select({ id: artworks.id, sourceUrl: artworks.sourceUrl, cid: artworks.ipfsCid })
    .from(artworks)
    .where(and(eq(artworks.showId, showId), eq(artworks.role, "cover")))
    .get();
  if (!prev) {
    return tx.insert(artworks).values({ showId, sourceUrl, role: "cover" }).returning({ id: artworks.id }).get().id;
  }
  if (prev.sourceUrl === sourceUrl || (keepExisting && prev.sourceUrl)) return prev.cid ? null : prev.id;
  // Source image changed → the pinned thumbnail is stale; reset and re-pin.
  tx.update(artworks)
    .set({ sourceUrl, ipfsCid: null, width: null, height: null })
    .where(eq(artworks.id, prev.id))
    .run();
  return prev.id;
}
