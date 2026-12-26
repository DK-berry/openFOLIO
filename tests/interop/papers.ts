import type Database from "better-sqlite3";
import { maxYear } from "../../src/shared/backfill-range";

const year = maxYear();
export function insertPapers(db: Database.Database, titles: string[], offset = 0) {
  const insert = db.prepare(`INSERT INTO papers
    (id, unique_key, title, external_url, published_at, created_at, updated_at)
    VALUES (?, ?, ?, 'https://example.org/sample', ?, ?, ?)`);
  const now = new Date().toISOString();
  titles.forEach((title, i) => {
    const id = "paper-" + (i + offset);
    insert.run(id, "title:" + id, title, (i + offset ? year : 2000) + "-01-01", now, now);
  });
}
