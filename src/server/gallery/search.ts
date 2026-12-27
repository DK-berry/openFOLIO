import Database from "better-sqlite3";
import type { Repository } from "@/server/db";
import { projectionRevision } from "@/server/db/read-model";
import type { FigureClipTypeV1, FigureGalleryCountsV1 } from "@/shared/figure-gallery-v1";

type Document = { rowid: number; text: string };
type CountRow = { rowid: number; clipType: FigureClipTypeV1; captionZh: string; captionStatus?: string; captionEn?: string };
type Selection = {
  counts: FigureGalleryCountsV1;
  rows: Record<"all" | FigureClipTypeV1, number[]>;
};
type Index = {
  db?: Database.Database;
  revision: string | number;
  ready: boolean;
  selections: Map<string, Selection>;
};
const runtime = globalThis as typeof globalThis & {
  galleryIndexes?: WeakMap<Database.Database, Index>;
};
const indexes = runtime.galleryIndexes ??= new WeakMap();

// unicode61 treats a whole Han sentence as one word. Space the characters
// before indexing and search each run as a phrase, e.g. "分 布" within "季 节 分 布".
function normalize(text: string) {
  return text.normalize("NFKC").replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, " $1 ");
}

function matchedRows(index: Index, query: string, scan: () => Iterable<Document>) {
  // Generate every FTS operator ourselves, including on punctuation-only input.
  const terms = query.normalize("NFKC").match(/[\p{L}\p{N}]+/gu);
  if (!terms) return [];
  const expression = terms.map((term) => `"${normalize(term)}"*`).join(" AND ");
  if (!index.db) {
    const db = new Database(":memory:");
    db.exec("CREATE VIRTUAL TABLE gallery USING fts5(terms,content='')");
    index.db = db;
  }
  const { db } = index;
  if (!index.ready) {
    db.transaction(() => {
      db.exec("INSERT INTO gallery(gallery) VALUES('delete-all')");
      const add = db.prepare("INSERT INTO gallery(rowid,terms) VALUES(?,?)");
      for (const doc of scan()) add.run(doc.rowid, normalize(doc.text));
    })();
    index.ready = true;
  }
  return db.prepare("SELECT rowid FROM gallery WHERE gallery MATCH ? ORDER BY rank,rowid")
    .pluck().all(expression);
}

// Cache only IDs and pre-filter counts. Changes to the requested category or
// limit can reuse them, but every page is hydrated from the current snapshot.
export function gallerySelection(
  repo: Repository, nested: boolean, query: string, paperId: string | undefined,
  scan: () => Iterable<Document>, list: (matches?: string) => Iterable<CountRow>, en = false,
) {
  const revision = (en ? "en:" : "zh:") + projectionRevision(repo.client, "gallery_version", nested);
  let index = indexes.get(repo.client);
  if (index?.revision !== revision) {
    index = { db: index?.db, revision, ready: false, selections: new Map() };
    indexes.set(repo.client, index);
  }
  const key = JSON.stringify([query, paperId]);
  const cached = index.selections.get(key);
  if (cached) return cached;
  const result: Selection = {
    counts: { all: 0, architecture: 0, chart: 0, table: 0, formula: 0, other: 0, uncaptioned: 0 },
    rows: { all: [], architecture: [], chart: [], table: [], formula: [], other: [] },
  };
  const matches = query ? JSON.stringify(matchedRows(index, query, scan)) : undefined;
  for (const row of list(matches)) {
    result.rows.all.push(row.rowid);
    result.rows[row.clipType].push(row.rowid);
    result.counts.all++;
    result.counts[row.clipType]++;
    const caption = en ? row.captionEn ?? (row.captionStatus === "manual" ? row.captionZh : undefined) : row.captionZh;
    if (!caption?.trim()) result.counts.uncaptioned++;
  }
  if (result.counts.all <= 50_000) {
    if (index.selections.size >= 8) index.selections.delete(index.selections.keys().next().value!);
    index.selections.set(key, result);
  }
  return result;
}
