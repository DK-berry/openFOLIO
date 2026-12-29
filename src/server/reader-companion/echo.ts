import type { OutputContext } from "@/i18n/core/locale";
import Database from "better-sqlite3";
import { z } from "zod";
import { id, type Paper } from "@/shared/domain";
import { pageText, quotePreview, quoteRange, readerSource } from "@/shared/reader-source";
import type { ReaderEchoItemV1, ReaderEchoResponseV1 } from "@/shared/reader-companion-v1";
import type { Repository } from "@/server/db";
import { InvalidInput } from "@/server/http";
import { stopping } from "@/server/lifecycle";
import { material, revision } from "@/server/research/work/evidence";
import { sourceView, type SourceView } from "@/server/synthesis/source-view";
import { paperDetails, savedOneLiner, usableBrief } from "./material";
import { readingOrder } from "../discover/reading-order";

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

function projectedNoteBody(note: SourceView["notes"][number]): string | undefined {
  // Never surface a stale or needs_review note whose projected body is empty.
  if (note.evidenceStatus !== "personal" && !note.markdown) return undefined;
  const body = [note.title, note.markdown].filter(Boolean).join(" ").trim();
  return body || undefined;
}

async function verifiedPages(paper: Paper, view: SourceView) {
  if (view.status === "stale" || view.status === "needs_review") return [];
  const doc = await material(paper);
  return doc.available ? doc.pages : [];
}

function hasTable(repo: Repository, name: string) {
  return Boolean(
    repo.client
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(name),
  );
}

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

  function insert(doc: Document) {
    // Index the same restored words as discovery, including pages from
    // libraries imported before column-aware extraction.
    const tokens = terms(doc.kind === "paper_snippet" && doc.page
      ? readingOrder(doc.body)
      : doc.body.slice(0, 64_000));
    if (!tokens.size) return;
    const row = add.run(doc.paperId, doc.kind, doc.sourceId, doc.page);
    post.run(row.lastInsertRowid, [...tokens.keys()].join(" "));
  }

  async function buildDocuments(paperId: string): Promise<Document[] | undefined> {
    const paper = repo.getPaper(paperId);
    if (!paper) return [];
    let view: SourceView;
    try {
      view = await sourceView(repo, paperId);
    } catch {
      // Source changed mid-read; retry cleanly on the next turn.
      return undefined;
    }
    const docs: Document[] = [];
    const base = { paperId, kind: "paper_snippet" as const, sourceId: paperId };
    docs.push({ ...base, page: null, body: summary(paper) });
    for (const note of view.notes) {
      const body = projectedNoteBody(note);
      if (body) docs.push({ paperId, kind: "note", sourceId: note.id, page: null, body });
    }
    for (const mark of view.highlights) {
      const body = [mark.text, mark.annotation].filter(Boolean).join(" ").trim();
      if (body) docs.push({ paperId, kind: "highlight", sourceId: mark.id, page: mark.page, body });
    }
    for (const { page, text } of await verifiedPages(paper, view)) {
      docs.push({ ...base, page, body: text });
    }
    try {
      view.check();
    } catch {
      return undefined;
    }
    return docs;
  }

  const dirty = new Set<string>();
  const generation = new Map<string, number>();
  let partial: { id: string; gen: number; docs: Document[]; index: number; cleared: boolean } | undefined;

  function markDirty(paperId: string) {
    if (partial?.id === paperId) partial = undefined;
    generation.set(paperId, (generation.get(paperId) ?? 0) + 1);
    dirty.add(paperId);
    scheduleReaderEcho(repo);
  }

  // Yield within long PDFs too. Discard the staged batch on edits and start
  // that paper again from the current projected source on the next turn.
  const insertSlice = memory.transaction((start: number, initialCount: number) => {
    let count = initialCount;
    if (!partial) return { count, yielded: false };
    if (!partial.cleared) {
      remove.run(partial.id);
      removeAnchors.run(partial.id);
      partial.cleared = true;
    }
    while (partial.index < partial.docs.length) {
      insert(partial.docs[partial.index++]!);
      count++;
      if (count >= 32 || (count >= 8 && performance.now() - start > 10)) {
        return { count, yielded: true };
      }
    }
    const finished = partial;
    partial = undefined;
    if ((generation.get(finished.id) ?? 0) === finished.gen) dirty.delete(finished.id);
    return { count, yielded: false };
  });

  // TEMP hooks are connection-local. A rollback can only cause a harmless
  // reread of committed state. Never rebuild during a source transaction.
  repo.client.function("reader_echo_changed", { directOnly: true }, (paperId: unknown) => {
    if (typeof paperId === "string") markDirty(paperId);
    return null;
  });
  for (const table of ["papers", "highlights", "notes"]) {
    const key = table === "papers" ? "id" : "paper_id";
    const update = table === "papers"
      ? "UPDATE OF title, abstract, brief_md, pdf_path, parsed_md_path, pdf_status, metadata_json" : "UPDATE";
    for (const [op, sql] of [["insert", "INSERT"], ["delete", "DELETE"], ["update", update]]) {
      repo.client.exec(`CREATE TEMP TRIGGER echo_${table}_${op} AFTER ${sql} ON main.${table}
        BEGIN
          ${op === "insert" ? "" : `SELECT reader_echo_changed(OLD.${key});`}
          ${op === "delete" ? "" : `SELECT reader_echo_changed(NEW.${key});`}
        END`);
    }
  }
  for (const table of ["artifact_note_receipts", "artifact_evidence", "research_artifact_sources"]) {
    if (!hasTable(repo, table)) continue;
    for (const [op, sql] of [["insert", "INSERT"], ["delete", "DELETE"], ["update", "UPDATE"]]) {
      repo.client.exec(`CREATE TEMP TRIGGER echo_${table}_${op} AFTER ${sql} ON main.${table}
        BEGIN
          ${op === "insert" ? "" : "SELECT reader_echo_changed(OLD.paper_id);"}
          ${op === "delete" ? "" : "SELECT reader_echo_changed(NEW.paper_id);"}
        END`);
    }
  }
  if (hasTable(repo, "artifact_note_receipts")) {
    for (const [table, col] of [["research_artifacts", "id"], ["artifact_editions", "artifact_id"]] as const) {
      if (!hasTable(repo, table)) continue;
      for (const [op, sql] of [["insert", "INSERT"], ["delete", "DELETE"], ["update", "UPDATE"]]) {
        repo.client.exec(`CREATE TEMP TRIGGER echo_${table}_${op} AFTER ${sql} ON main.${table}
          BEGIN
            ${op === "insert" ? "" : `SELECT reader_echo_changed(paper_id) FROM main.artifact_note_receipts WHERE artifact_id=OLD.${col};`}
            ${op === "delete" ? "" : `SELECT reader_echo_changed(paper_id) FROM main.artifact_note_receipts WHERE artifact_id=NEW.${col};`}
          END`);
      }
    }
  }

  const next = repo.client.prepare<[number], { rowid: number; id: string }>(
    "SELECT rowid,id FROM papers WHERE rowid>? ORDER BY rowid LIMIT 24",
  );
  let version = repo.client.pragma("data_version", { simple: true });
  let cursor = 0, scanned = false;
  let advancing: Promise<boolean> | undefined;

  function advance(): Promise<boolean> {
    if (advancing) return advancing;
    const run = (async () => {
      if (!repo.isOpen() || repo.client.inTransaction) return dirty.size > 0 || !scanned;
      const current = repo.client.pragma("data_version", { simple: true });
      if (version !== current) {
        // Imports or another writer may have bypassed this connection's hooks.
        version = current;
        cursor = 0;
        scanned = false;
        partial = undefined;
        dirty.clear();
        memory.exec("DELETE FROM anchors; INSERT INTO search(search) VALUES ('delete-all')");
      }
      if (!scanned && dirty.size < 24) {
        const rows = next.all(cursor);
        for (const row of rows) {
          cursor = row.rowid;
          dirty.add(row.id);
        }
        scanned = rows.length < 24;
      }
      if (dirty.size) {
        const start = performance.now();
        let count = 0;
        while (dirty.size) {
          if (!repo.isOpen() || repo.client.inTransaction) return true;
          if (!partial) {
            const paperId = dirty.values().next().value!;
            const gen = generation.get(paperId) ?? 0;
            const docs = await buildDocuments(paperId);
            if (!repo.isOpen()) return false;
            if (!docs || (generation.get(paperId) ?? 0) !== gen || repo.client.inTransaction) {
              return true;
            }
            partial = { id: paperId, gen, docs, index: 0, cleared: false };
          }
          try {
            const step = insertSlice(start, count);
            count = step.count;
            if (step.yielded) return true;
          } catch (error) {
            partial = undefined;
            throw error;
          }
          if (count >= 32 || (count >= 8 && performance.now() - start > 10)) break;
        }
      }
      return dirty.size > 0 || !scanned;
    })();
    advancing = run.finally(() => {
      advancing = undefined;
    });
    return advancing;
  }

  return {
    advance,
    invalidate: markDirty,
    scheduled: false,
    search: memory.prepare<[string, string, number], Anchor & { score: number }>(`
      SELECT paperId,kind,sourceId,page,-rank AS score
        FROM search JOIN anchors ON doc=search.rowid
       WHERE search MATCH ? AND paperId<>?
       ORDER BY rank,doc LIMIT 32 OFFSET ?`),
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
    void index
      .advance()
      .then((more) => {
        if (more && repo.isOpen() && !stopping()) scheduleReaderEcho(repo);
      })
      .catch(() => {
        // A busy library can resume warming on the next reader request.
      });
  }).unref();
}

// Discovery reuses the same library-scoped, disposable index. These are
// candidate IDs only. Consumers must hydrate and validate their own sources.
export async function echoCandidates(repo: Repository, query: string, exclude: string) {
  const words = [...terms(query).keys()].slice(0, 80);
  if (!words.length) return { ids: [], warming: false, limited: false };
  const index = indexFor(repo);
  const warming = await index.advance();
  if (warming) scheduleReaderEcho(repo);
  const expression = words.map(w => `"${w}"`).join(" OR ");
  const ids = new Set<string>();
  for (let offset = 0; offset < 256; offset += 32) {
    const hits = index.search.all(expression, exclude, offset);
    for (const { paperId } of hits) ids.add(paperId);
    if (hits.length < 32) return { ids: [...ids], warming, limited: false };
  }
  return { ids: [...ids], warming, limited: true };
}

// Keep the card and its ranking intact. Use a single line around its first hit
// so layout extraction cannot silently join adjacent columns into a quote.
function bodyEvidence(paper: Paper, page: number, text: string, term: string, excerpt: string) {
  const source = readerSource.safeParse({
    paperId: paper.id, pdfSha256: paper.metadata.pdfSha256, pages: [page],
  });
  if (!source.success) return;
  for (const run of text.split(/\n|[ \t]{3,}/)) {
    const line = pageText(run).trim();
    const hit = line.toLowerCase().indexOf(term);
    if (hit < 0) continue;
    const start = hit > 22 ? line.lastIndexOf(" ", hit - 22) + 1 : 0;
    const quote = quotePreview(line.slice(start), 44);
    if (
      quote.length < 20 || !quote.toLowerCase().includes(term) ||
      !excerpt.includes(quote) ||
      !quoteRange(text, { page, quote, context: { before: "", after: "" } })
    ) return;
    return { source: source.data, quote };
  }
}

async function candidates(repo: Repository, source: string, words: string[], output?: OutputContext) {
  const index = indexFor(repo);
  const warming = await index.advance();
  if (warming) scheduleReaderEcho(repo);
  const matchQuery = words.map((w) => `"${w}"`).join(" OR ");
  const items: ReaderEchoItemV1[] = [];
  const views = new Map<string, SourceView>();
  const pages = new Map<string, Awaited<ReturnType<typeof verifiedPages>>>();

  for (let offset = 0; items.length < 4 && offset < 256; offset += 32) {
    const hits = index.search.all(matchQuery, source, offset);
    for (const hit of hits) {
      const { paperId, kind, sourceId, page } = hit;
      const paper = repo.getPaper(paperId);
      if (!paper) {
        index.invalidate(paperId);
        continue;
      }
      let view = views.get(paperId);
      if (!view) {
        view = await sourceView(repo, paperId);
        views.set(paperId, view);
      }
      let text: string | undefined;
      if (kind === "note") {
        const note = view.notes.find((n) => n.id === sourceId);
        text = note ? projectedNoteBody(note) : undefined;
      } else if (kind === "highlight") {
        const mark = view.highlights.find((h) => h.id === sourceId);
        text = mark ? [mark.text, mark.annotation].filter(Boolean).join(" ").trim() || undefined : undefined;
      } else if (!page) {
        text = summary(paper, output);
      } else {
        if (!pages.has(paperId)) pages.set(paperId, await verifiedPages(paper, view));
        text = pages.get(paperId)?.find((p) => p.page === page)?.text;
      }
      if (!text) {
        index.invalidate(paperId);
        continue;
      }
      const plain = text.normalize("NFKC").replace(/\s+/g, " ").trim();
      const lower = plain.toLowerCase();
      const matchedTerms = words.filter((w) => lower.includes(w));
      if (!matchedTerms.length) continue;
      const from = Math.max(0, lower.indexOf(matchedTerms[0]) - 65);
      const excerpt = plain.slice(from, from + 200);
      items.push({
        id: `${kind}:${sourceId}:${page ?? 0}`, paperId, kind,
        paperTitle: paper.title, ...paperDetails(repo, paper),
        page: page ?? undefined, excerpt,
        ...(kind === "paper_snippet" && page
          ? bodyEvidence(paper, page, text, matchedTerms[0], excerpt)
          : undefined),
        matchedTerms, score: hit.score,
      });
      if (items.length === 4) break;
    }
    if (hits.length < 32) break;
  }

  for (const view of views.values()) view.check();
  return { items, ...(warming && { warming }) };
}

export async function echo(
  repo: Repository, { paperId, page, query }: z.infer<typeof echoRequest>, output?: OutputContext,
): Promise<ReaderEchoResponseV1 | undefined> {
  const start = performance.now();
  const source = repo.getPaper(paperId);
  if (!source) return;
  let text = query ?? "";
  if (!text) {
    const version = revision(source);
    try {
      const view = await sourceView(repo, paperId);
      const currentPages = await verifiedPages(source, view);
      view.check();
      text = currentPages.find((p) => p.page === page)?.text || "";
    } catch (error) {
      // Editing a note or highlight can invalidate the passive page lookup.
      // Discard all hits and let the popover's bounded warm-up retry from scratch.
      if (!(error instanceof InvalidInput) || error.status !== 409 ||
          !repo.isOpen() || revision(repo.getPaper(paperId)) !== version) throw error;
      return { paperId, page, items: [], warming: true, elapsedMs: Math.round(performance.now() - start) };
    }
  }
  const words = [...terms(text.slice(0, 16_384))]
    .sort((a, b) => b[1] - a[1]).slice(0, 16).map(([word]) => word);
  const result = words.length ? await candidates(repo, paperId, words, output) : { items: [] };
  return { paperId, page, ...result, elapsedMs: Math.round(performance.now() - start) };
}
