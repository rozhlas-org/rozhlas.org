import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { ensureSearchIndex, searchTerms, stemTerm, toFtsQuery } from "../src/db/search.ts";

describe("stemTerm", () => {
  test("strips one Czech inflectional ending", () => {
    expect(stemTerm("drakovi")).toBe("drak");
    expect(stemTerm("Sherlockem")).toBe("sherlock");
    expect(stemTerm("Holmese")).toBe("holmes");
    expect(stemTerm("války")).toBe("valk");
  });
  test("never cuts below four chars", () => {
    expect(stemTerm("děti")).toBe("deti");
    expect(stemTerm("noci")).toBe("noci");
  });
});

describe("searchTerms / toFtsQuery", () => {
  test("drops stopwords, folds and stems", () => {
    expect(searchTerms("Válka s mloky")).toEqual(["valk", "mlok"]);
    expect(toFtsQuery("pohádka o drakovi")).toBe('"pohadk"* AND "drak"*');
  });
  test("keeps a stopword-only query and strips FTS syntax", () => {
    expect(searchTerms("o")).toEqual(["o"]);
    expect(toFtsQuery('"sherlock" (holmes)*')).toBe('"sherlock"* AND "holmes"*');
    expect(toFtsQuery("  ")).toBe("");
  });
});

describe("FTS update triggers", () => {
  const open = () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE shows (id INTEGER PRIMARY KEY, title TEXT, description TEXT, show_name TEXT, parts_text TEXT, plays INT DEFAULT 0);
      INSERT INTO shows (id, title) VALUES (1, 'Krakatit');`);
    ensureSearchIndex(sqlite);
    return sqlite;
  };
  const hits = (sqlite: Database, q: string) =>
    sqlite.query("SELECT rowid FROM shows_fts WHERE shows_fts MATCH ?").all(q).length;
  const triggerSql = (sqlite: Database) =>
    (sqlite.query("SELECT sql FROM sqlite_master WHERE name = 'shows_fts_au'").get() as { sql: string }).sql;

  test("follow the indexed text, not other columns", () => {
    const sqlite = open();
    sqlite.exec("UPDATE shows SET title = 'Kometa' WHERE id = 1");
    expect([hits(sqlite, "krakatit"), hits(sqlite, "kometa")]).toEqual([0, 1]);
    const before = sqlite.query("SELECT total_changes() AS n").get() as { n: number };
    sqlite.exec("UPDATE shows SET plays = plays + 1 WHERE id = 1");
    const after = sqlite.query("SELECT total_changes() AS n").get() as { n: number };
    expect(after.n - before.n).toBe(1); // just the row, no index rewrite
  });

  test("an old trigger that fires on every column is replaced, keeping the index", () => {
    const sqlite = open();
    const scoped = triggerSql(sqlite);
    sqlite.exec(`DROP TRIGGER shows_fts_au; ${scoped.replace(/AFTER UPDATE OF [^\n]* ON shows/, "AFTER UPDATE ON shows")}`);
    expect(triggerSql(sqlite)).not.toBe(scoped);
    ensureSearchIndex(sqlite);
    expect(triggerSql(sqlite)).toBe(scoped);
    expect(hits(sqlite, "krakatit")).toBe(1);
  });
});
