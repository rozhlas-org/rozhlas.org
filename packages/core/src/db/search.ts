import type { Database } from "bun:sqlite";

/**
 * FTS5 full-text index over shows (title, description, programme name), kept in
 * sync by triggers. Accent-insensitive (`remove_diacritics 2`) so Czech queries
 * match regardless of diacritics. External-content table mirrors `shows`.
 */
const FTS_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS shows_fts USING fts5(
  title, description, show_name, parts_text,
  content='shows', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS shows_fts_ai AFTER INSERT ON shows BEGIN
  INSERT INTO shows_fts(rowid, title, description, show_name, parts_text)
  VALUES (new.id, new.title, new.description, new.show_name, new.parts_text);
END;

CREATE TRIGGER IF NOT EXISTS shows_fts_ad AFTER DELETE ON shows BEGIN
  INSERT INTO shows_fts(shows_fts, rowid, title, description, show_name, parts_text)
  VALUES ('delete', old.id, old.title, old.description, old.show_name, old.parts_text);
END;

CREATE TRIGGER IF NOT EXISTS shows_fts_au
AFTER UPDATE OF title, description, show_name, parts_text ON shows BEGIN
  INSERT INTO shows_fts(shows_fts, rowid, title, description, show_name, parts_text)
  VALUES ('delete', old.id, old.title, old.description, old.show_name, old.parts_text);
  INSERT INTO shows_fts(rowid, title, description, show_name, parts_text)
  VALUES (new.id, new.title, new.description, new.show_name, new.parts_text);
END;
`;

// FTS5 columns can't be ALTERed, so when the column set changes we drop + recreate
// the (derived, external-content) index and rebuild from `shows`.
const RESET_SQL = `
DROP TRIGGER IF EXISTS shows_fts_ai;
DROP TRIGGER IF EXISTS shows_fts_ad;
DROP TRIGGER IF EXISTS shows_fts_au;
DROP TABLE IF EXISTS shows_fts;
`;

/**
 * Swap an UPDATE trigger that fires on every column for the column-scoped one, so counting a
 * play or marking a chunk embedded no longer re-indexes its text. In one transaction: another
 * process may be writing, and a row updated between the two statements would miss the index.
 */
function scopeUpdateTrigger(sqlite: Database, name: string, ddl: string): void {
  const cur = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as
    | { sql: string }
    | undefined;
  if (!cur || /AFTER UPDATE OF/i.test(cur.sql)) return;
  sqlite.exec(`BEGIN IMMEDIATE; DROP TRIGGER ${name}; ${ddl} COMMIT;`);
}

/**
 * Create the FTS table + triggers, and rebuild from existing rows only when the index
 * is new (or was reset for a column change) or `force` is set. The triggers keep an
 * existing index in sync, and a full rebuild of the 3 GB DB takes minutes — run on
 * every API start it kept the API down for the whole deploy.
 */
export function ensureSearchIndex(sqlite: Database, force = false): void {
  // If an older index (without parts_text) exists, drop it so the new columns
  // take effect.
  const cols = sqlite
    .prepare("SELECT name FROM pragma_table_info('shows_fts')")
    .all()
    .map((r) => (r as { name: string }).name);
  const stale = cols.length > 0 && !cols.includes("parts_text");
  if (stale) sqlite.exec(RESET_SQL);
  scopeUpdateTrigger(sqlite, "shows_fts_au", FTS_SQL);
  sqlite.exec(FTS_SQL);
  if (force || stale || !cols.length) sqlite.exec("INSERT INTO shows_fts(shows_fts) VALUES('rebuild');");
}

/**
 * FTS5 over transcript chunks (text only), external-content on `transcript_chunks`,
 * kept in sync by triggers. Accent-insensitive like the shows index. A hit's rowid
 * == transcript_chunks.id, which carries startSec for a timestamped deep-link.
 */
const TRANSCRIPT_FTS_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS transcript_fts USING fts5(
  text,
  content='transcript_chunks', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS transcript_fts_ai AFTER INSERT ON transcript_chunks BEGIN
  INSERT INTO transcript_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS transcript_fts_ad AFTER DELETE ON transcript_chunks BEGIN
  INSERT INTO transcript_fts(transcript_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS transcript_fts_au
AFTER UPDATE OF text ON transcript_chunks BEGIN
  INSERT INTO transcript_fts(transcript_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO transcript_fts(rowid, text) VALUES (new.id, new.text);
END;
`;

/** Create the transcript FTS table + triggers; rebuild from existing chunks only when
 *  the index is new or `force` is set (triggers keep it in sync — see ensureSearchIndex). */
export function ensureTranscriptIndex(sqlite: Database, force = false): void {
  const exists = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'transcript_fts'").get();
  scopeUpdateTrigger(sqlite, "transcript_fts_au", TRANSCRIPT_FTS_SQL);
  sqlite.exec(TRANSCRIPT_FTS_SQL);
  if (force || !exists) sqlite.exec("INSERT INTO transcript_fts(transcript_fts) VALUES('rebuild');");
}

// Czech diacritic fold (matches the FTS tokenizer's `remove_diacritics 2`).
const FOLD: Record<string, string> = {
  á: "a", č: "c", ď: "d", é: "e", ě: "e", í: "i", ň: "n", ó: "o", ř: "r",
  š: "s", ť: "t", ú: "u", ů: "u", ý: "y", ž: "z", ä: "a", ö: "o", ü: "u",
};

// Function words that carry no topic; as FTS prefix terms ("s"*, "na"*) they match
// nearly every row, so they only add noise to an AND query.
const STOPWORDS = new Set([
  "a", "i", "o", "u", "v", "ve", "s", "se", "z", "ze", "k", "ke", "na", "do", "od",
  "po", "pro", "pri", "za", "je", "to", "ten", "ta", "ty", "co", "jak", "kdo",
  "nebo", "ale", "aby", "by", "si", "mi", "the", "of", "and",
]);

// Inflectional endings (folded), longest first. Stripping one turns a declined form
// into a prefix shared by its siblings: drakovi → drak* (drak, draka, drakem),
// války → valk* (válka, válku), Sherlockem → sherlock*.
const ENDINGS = [
  "atech", "etem", "ovi", "ych", "ich", "ach", "ech", "ami", "emi", "imi", "ymi",
  "eho", "ymu", "emu", "em", "om", "ou", "um", "ym", "im",
  "y", "a", "e", "i", "u", "o",
];
const MIN_STEM = 4; // never cut below 4 chars — short stems match too much

/** Light Czech stemmer for prefix search: fold, then strip one inflectional ending. */
export function stemTerm(word: string): string {
  let w = "";
  for (const ch of word.toLowerCase()) w += FOLD[ch] ?? ch;
  if (w.length <= MIN_STEM) return w;
  for (const e of ENDINGS) {
    if (w.endsWith(e) && w.length - e.length >= MIN_STEM) return w.slice(0, -e.length);
  }
  return w;
}

/** Significant search terms of a query: folded, stemmed, stopwords dropped. Falls
 *  back to the plain words when the query is nothing but stopwords. */
export function searchTerms(input: string): string[] {
  const words = input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const content = words.filter((w) => !STOPWORDS.has(stemTerm(w)));
  return [...new Set((content.length ? content : words).map(stemTerm))];
}

/** Escape a user query into a safe FTS5 prefix match (each stemmed term ANDed). */
export function toFtsQuery(input: string): string {
  const terms = searchTerms(input);
  if (!terms.length) return "";
  return terms.map((t) => `"${t}"*`).join(" AND ");
}
