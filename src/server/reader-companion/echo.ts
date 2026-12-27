import type { OutputContext } from "@/i18n/core/locale";
import Database from "better-sqlite3";
import { z } from "zod";
import { id, type Paper } from "@/shared/domain";
import type { ReaderEchoItemV1, ReaderEchoResponseV1 } from "@/shared/reader-companion-v1";
import type { Repository } from "@/server/db";
import { stopping } from "@/server/lifecycle";
import { paperDetails, parsedPages, savedOneLiner, usableBrief } from "./material";

export const echoRequest = z.strictObject({
  paperId: id,
  page: z.string().regex(/^[1-9]\d{0,5}$/).transform(Number),
  query: z.string().trim().max(8192).optional(),
});

const stop = new Set((
  "an as at be by if in is it of on or so to up we " +
  "about above after also and are based been between can for from has have into " +
  "may more not our that the their these this those was were which will with " +
  "我们 他们 研究 以及 其中 通过 进行"
).split(" "));

// sqlite unicode61 treats a whole Han paragraph as one token. Supply
// overlapping character pairs for unsegmented text, whole words elsewhere.
// Restrict the MATCH grammar to quoted, generated terms.
function terms(text: string) {
  const counts = new Map<string, number>();
  function add(word: string) {
    if (word.length >= 2 && word.length <= 48 && !stop.has(word) && /\p{L}/u.test(word))
      counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  for (const match of text.normalize("NFKC").toLowerCase().matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+/gu,
  )) {
    const word = match[0];
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
      const chars = [...word];
      for (let i = 1; i < chars.length; i++) add(chars[i - 1] + chars[i]);
    } else add(word);
  }
  return counts;
}

type Anchor = {
  paperId: string;
  kind: ReaderEchoItemV1["kind"];
  sourceId: string;
  page: number | null;
};
type Document = Anchor & { body: string };

function summary(paper: Paper, output?: OutputContext) {
  // Index both saved briefs once. At read time prefer the requested language
  // and always keep PDF, note and highlight excerpts verbatim.
  const canonical = usableBrief(paper);
  const alternate = !output && paper.metadata.briefAlternate
    ? usableBrief(paper, { locale: paper.metadata.briefLocale === "en-US" ? "zh-CN" : "en-US", promptVersion: 1 })
    : "";
  return [paper.title, savedOneLiner(paper), output ? usableBrief(paper, output) || canonical : canonical,
    alternate, paper.abstract].filter(Boolean).join(" ");
}

const annotations = `
  SELECT paper_id AS paperId,'highlight' AS kind,id AS sourceId,page,
         text || ' ' || coalesce(annotation,'') AS body FROM highlights WHERE paper_id=?
  UNION ALL
  SELECT paper_id,'note',id,NULL,title || ' ' || markdown FROM notes WHERE paper_id=?`;

function createIndex(repo: Repository) {
  // A separate, disposable index keeps text and postings out of app.db,
  // WAL, exports and backups, and does not increment the library revision.
  const memory = new Database(":memory:");
  memory.exec(`
    CREATE VIRTUAL TABLE search USING fts5(terms,content='',contentless_delete=1);
    CREATE TABLE anchors(doc INTEGER PRIMARY KEY, paperId TEXT, kind TEXT, sourceId TEXT, page INTEGER);
    CREATE INDEX by_paper ON anchors(paperId);
  `);
  const add = memory.prepare("INSERT INTO anchors(paperId,kind,sourceId,page) VALUES (?,?,?,?)");
  const post = memory.prepare("INSERT INTO search(rowid,terms) VALUES (?,?)");
  const remove = memory.prepare("DELETE FROM search WHERE rowid IN (SELECT doc FROM anchors WHERE paperId=?)");
  const removeAnchors = memory.prepare("DELETE FROM anchors WHERE paperId=?");
  const annotated = repo.client.prepare<[string, string, number], Document>(
    annotations + " ORDER BY kind, sourceId LIMIT 24 OFFSET ?",
  );
  function insert(doc: Document) {
    const tokens = terms(doc.body.slice(0, 64_000));
    if (!tokens.size) return;
    const row = add.run(doc.paperId, doc.kind, doc.sourceId, doc.page);
    post.run(row.lastInsertRowid, [...tokens.keys()].join(" "));
  }
  function* documents(paperId: string) {
    const paper = repo.getPaper(paperId);
    if (!paper) return;
    const base = { paperId, kind: "paper_snippet" as const, sourceId: paperId };
    yield { ...base, page: null, body: summary(paper) };
    // Never hold a library statement or read lock across an event-loop turn.
    for (let offset = 0; ; offset += 24) {
      const batch = annotated.all(paperId, paperId, offset);
      yield* batch;
      if (batch.length < 24) break;
    }
    for (const { page, text } of parsedPages(paper)) yield { ...base, page, body: text };
  }

  const dirty = new Set<string>();
  let partial: { id: string; docs: Generator<Document> } | undefined;
  // Yield within long PDFs too. Discard the iterator on edits and start that
  // paper again from the current attachment on the next turn.
  const batch = memory.transaction(() => {
    const start = performance.now();
    const completed: string[] = [];
    let count = 0;
    for (const paperId of dirty) {
      if (!partial) {
        remove.run(paperId);
        removeAnchors.run(paperId);
        partial = { id: paperId, docs: documents(paperId) };
      }
      for (;;) {
        const doc = partial.docs.next();
        if (doc.done) break;
        insert(doc.value);
        count++;
        if (count >= 32 || (count >= 8 && performance.now() - start > 10)) return completed;
      }
      partial = undefined;
      completed.push(paperId);
    }
    return completed;
  });
  // TEMP hooks are connection-local. A rollback can only cause a harmless
  // reread of committed state. Never rebuild during a source transaction.
  repo.client.function("reader_echo_changed", { directOnly: true }, (paperId: unknown) => {
    if (typeof paperId === "string") {
      if (partial?.id === paperId) partial = undefined;
      dirty.add(paperId);
      scheduleReaderEcho(repo);
    }
    return null;
  });
  for (const table of ["papers", "highlights", "notes"]) {
    const key = table === "papers" ? "id" : "paper_id";
    const update = table === "papers"
      ? "UPDATE OF title, abstract, brief_md, parsed_md_path, pdf_status, metadata_json" : "UPDATE";
    for (const [op, sql] of [["insert", "INSERT"], ["delete", "DELETE"], ["update", update]]) {
      repo.client.exec(`CREATE TEMP TRIGGER echo_${table}_${op} AFTER ${sql} ON main.${table}
        BEGIN
          ${op === "insert" ? "" : `SELECT reader_echo_changed(OLD.${key});`}
          ${op === "delete" ? "" : `SELECT reader_echo_changed(NEW.${key});`}
        END`);
    }
  }
  const next = repo.client.prepare<[number], { rowid: number; id: string }>(
    "SELECT rowid,id FROM papers WHERE rowid>? ORDER BY rowid LIMIT 24",
  );
  let version = repo.client.pragma("data_version", { simple: true });
  let cursor = 0, scanned = false;
  function advance() {
    if (repo.client.inTransaction) return dirty.size > 0 || !scanned;
    const current = repo.client.pragma("data_version", { simple: true });
    if (version !== current) {
      // Imports or another writer may have bypassed this connection's hooks.
      version = current;
      cursor = 0;
      scanned = false;
      partial = undefined;
      memory.exec("DELETE FROM anchors; INSERT INTO search(search) VALUES ('delete-all')");
    }
    if (!scanned && dirty.size < 24) {
      const batch = next.all(cursor);
      for (const row of batch) {
        cursor = row.rowid;
        dirty.add(row.id);
      }
      scanned = batch.length < 24;
    }
    if (dirty.size) {
      try {
        for (const id of batch()) dirty.delete(id);
      } catch (error) {
        // Keep the entire rolled-back batch queued if a source read failed.
        partial = undefined;
        throw error;
      }
    }
    return dirty.size > 0 || !scanned;
  }
  return {
    advance,
    scheduled: false,
    search: memory.prepare<[string, string], Anchor & { score: number }>(`
      SELECT paperId,kind,sourceId,page,-rank AS score
        FROM search JOIN anchors ON doc=search.rowid
       WHERE search MATCH ? AND paperId<>?
       ORDER BY rank,doc LIMIT 16`),
  };
}

// Route handlers and the startup hook may be bundled separately by Next.
type Index = ReturnType<typeof createIndex>;
const runtime = globalThis as typeof globalThis & {
  readerEchoIndexes?: WeakMap<Repository["client"], Index>;
};
const indexes = runtime.readerEchoIndexes ??= new WeakMap();
function indexFor(repo: Repository): Index {
  let index = indexes.get(repo.client);
  if (!index) {
    index = createIndex(repo);
    indexes.set(repo.client, index);
  }
  return index;
}

export function scheduleReaderEcho(repo: Repository) {
  if (!repo.isOpen() || stopping()) return;
  const index = indexFor(repo);
  if (index.scheduled) return;
  index.scheduled = true;
  setImmediate(() => {
    index.scheduled = false;
    if (!repo.isOpen() || stopping()) return;
    try {
      if (index.advance()) scheduleReaderEcho(repo);
    } catch {
      // A busy library can resume warming on the next reader request.
    }
  }).unref();
}

function candidates(repo: Repository, source: string, words: string[], output?: OutputContext) {
  const index = indexFor(repo);
  const warming = index.advance();
  if (warming) scheduleReaderEcho(repo);
  const hits = index.search.all(words.map((w) => `"${w}"`).join(" OR "), source);
  const items: ReaderEchoItemV1[] = [];
  const pages = new Map<string, ReturnType<typeof parsedPages>>();
  const annotation = repo.client.prepare<[string, string, string, string], Document>(
    `SELECT * FROM (${annotations}) WHERE kind=? AND sourceId=?`,
  );
  for (const hit of hits) {
    const { paperId, kind, sourceId, page } = hit;
    const paper = repo.getPaper(paperId);
    if (!paper) continue;
    let text: string | undefined;
    if (kind !== "paper_snippet")
      text = annotation.get(paperId, paperId, kind, sourceId)?.body;
    else if (!page) text = summary(paper, output);
    else {
      if (!pages.has(paperId)) pages.set(paperId, parsedPages(paper));
      text = pages.get(paperId)?.find((p) => p.page === page)?.text;
    }
    if (!text) continue;
    const plain = text.normalize("NFKC").replace(/\s+/g, " ").trim();
    const lower = plain.toLowerCase();
    const matchedTerms = words.filter((w) => lower.includes(w));
    if (!matchedTerms.length) continue;
    const from = Math.max(0, lower.indexOf(matchedTerms[0]) - 65);
    items.push({
      id: `${kind}:${sourceId}:${page ?? 0}`, paperId, kind,
      paperTitle: paper.title, ...paperDetails(repo, paper),
      page: page ?? undefined, excerpt: plain.slice(from, from + 200),
      matchedTerms, score: hit.score,
    });
    if (items.length === 4) break;
  }
  return { items, ...(warming && { warming }) };
}

export function echo(
  repo: Repository, { paperId, page, query }: z.infer<typeof echoRequest>, output?: OutputContext,
): ReaderEchoResponseV1 | undefined {
  const start = performance.now();
  const source = repo.getPaper(paperId);
  if (!source) return;
  const text = query || parsedPages(source).find((p) => p.page === page)?.text || "";
  const words = [...terms(text.slice(0, 16_384))]
    .sort((a, b) => b[1] - a[1]).slice(0, 16).map(([word]) => word);
  const result = words.length ? candidates(repo, paperId, words, output) : { items: [] };
  return { paperId, page, ...result, elapsedMs: Math.round(performance.now() - start) };
}
