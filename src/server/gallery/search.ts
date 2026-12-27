import Database from "better-sqlite3";
import type { Repository } from "@/server/db";

type Document = { rowid: number; text: string };
type Index = { db: Database.Database; revision?: string };
const runtime = globalThis as typeof globalThis & {
  galleryIndexes?: WeakMap<Database.Database, Index>;
};
const indexes = runtime.galleryIndexes ??= new WeakMap();

// unicode61 treats a whole Han sentence as one word. Space the characters
// before indexing and search each run as a phrase, e.g. "分 布" within "季 节 分 布".
function normalize(text: string) {
  return text.normalize("NFKC").replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, " $1 ");
}

export function matchedRows(repo: Repository, query: string, scan: () => Iterable<Document>) {
  // Generate every FTS operator ourselves, including on punctuation-only input.
  const terms = query.normalize("NFKC").match(/[\p{L}\p{N}]+/gu);
  if (!terms) return [];
  const expression = terms.map((term) => `"${normalize(term)}"*`).join(" AND ");
  let index = indexes.get(repo.client);
  if (!index) {
    const db = new Database(":memory:");
    db.exec("CREATE VIRTUAL TABLE gallery USING fts5(terms,content='')");
    index = { db };
    indexes.set(repo.client, index);
  }
  const { db } = index;
  // Observe local edits (including annotation and paper edits) and commits
  // by other connections. No postings or change counters in the library.
  const revision = repo.client.prepare(
    "SELECT total_changes() || ':' || data_version FROM pragma_data_version",
  ).pluck().get() as string;
  if (revision !== index.revision) {
    db.transaction(() => {
      db.exec("INSERT INTO gallery(gallery) VALUES('delete-all')");
      const add = db.prepare("INSERT INTO gallery(rowid,terms) VALUES(?,?)");
      for (const doc of scan()) add.run(doc.rowid, normalize(doc.text));
    })();
    index.revision = revision;
  }
  return db.prepare("SELECT rowid FROM gallery WHERE gallery MATCH ? ORDER BY rank,rowid")
    .pluck().all(expression);
}
