// Manual, offline replay. See docs/research-question-evaluation.md for inputs.
// Only public cache files are read. No endpoint, model, timer or UI is started.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { openRepository } from "@/server/db";
import { papers } from "@/server/db/schema";
import { readContext, verifyAttachment } from "@/server/db/reading-source";
import { readParsedDocument, storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { revision, material } from "@/server/research/work/evidence";
import { freezeRecent } from "@/server/research/assistant/selection";
import { verifyEvidence, type LocalMaterial } from "@/server/research/assistant/evidence";
import { confirmPhysicalQuote } from "@/server/research/assistant/physical-evidence";
import { openReadingPlan } from "@/server/research/assistant/reading-plan";
import { noteScope } from "@/server/db/note-scope";
import { recommend } from "@/server/research/assistant/plan";
import { pageText, quoteIndex } from "@/shared/reader-source";
import { anchor } from "@/shared/desk";
import { citationRects, readPageText } from "@/components/reader/pdf-content";
import { observedOptions } from "../fixtures/observed-pdf";
import { quotes } from "../unit/research-assistant/sample";

async function check(root: string, cache: string) {
  process.env.FOLIO_DATA_DIR = root;
  process.env.DISABLE_SYSTEM_FONTS_LOAD = "1";
  process.env.FOLIO_DISABLE_SCHEDULERS = "1";
  process.env.FOLIO_DISABLE_LLM = "1";
  delete process.env.MINERU_API_URL;
  delete process.env.DOCLING_API_URL;
  globalThis.fetch = async () => {
    throw Error("offline");
  };
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const metadata = z
    .array(
      z.object({
        id: z.string(),
        title: z.string().min(1),
        abstract: z.string().min(1),
        doi: z.string(),
      }),
    )
    .parse(JSON.parse(readFileSync(join(cache, "acl.json"), "utf8")));
  const repo = openRepository(join(root, "app.db"), { bare: true });
  const bytes = (id: string) => readFileSync(join(cache, id + ".pdf"));
  try {
    const layout = [
      { paperId: "1199", page: 8, quote: "a balanced performance improvement" },
      { paperId: "1199", page: 9, quote: "our approach performs better than the baseline" },
      { paperId: "1199", page: 10, quote: "natural language instruction in excel" },
    ];
    const ids = [...new Set([...layout, ...quotes].map((q) => q.paperId))];
    for (const id of ids) {
      const record = metadata.find((row) => row.id === id);
      assert(record && record.doi === "10.18653/v1/2024.emnlp-main." + id);
      repo.db
        .insert(papers)
        .values({
          ...record,
          uniqueKey: "doi:" + record.doi,
          externalUrl: "https://aclanthology.org/2024.emnlp-main." + id + "/",
        })
        .run();
      await storeAndParsePaperPdf(repo, id, bytes(id));
    }
    const sample = repo.getPaper("1199")!;
    const parsed = readParsedDocument(sample)!;
    assert.equal(
      sample.metadata.pdfSha256,
      "7f8b9d36863e0f46bb57a9fafdfa3cf1f203e33798ae8f08b3c4c88af2fc044d",
    );
    assert.equal(parsed.pageCount, 10, "page count must match physical PDF rather than form feeds");
    assert.deepEqual(
      parsed.pages.map((p) => p.page),
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
    if (parsed.parser === "pdftotext") {
      assert(parsed.pages[7].text.includes("Table 6:"));
      assert(parsed.pages[8].text.includes("Table 7:"));
    }
    const selected = ids.map((id) => repo.getPaper(id)!);
    const snapshot = freezeRecent(
      "replay",
      selected.map((p) => ({ ...p, stamp: revision(p) })),
      Date.now(),
    );
    async function load(id: string): Promise<LocalMaterial> {
      const paper = repo.getPaper(id)!;
      const doc = await material(paper);
      return {
        libraryScope: snapshot.libraryScope,
        paperId: id,
        stamp: doc.stamp,
        abstract: doc.abstract,
        pages: doc.pages,
        pdfSha256: doc.available ? String(paper.metadata.pdfSha256) : undefined,
      };
    }
    const docs: LocalMaterial[] = [];
    const refs = [];
    const report = [];
    for (const { paperId, quote, page } of [...quotes, ...layout]) {
      const p = repo.getPaper(paperId)!;
      const doc = await load(paperId);
      docs.push(doc);
      const version = String(p.metadata.pdfSha256);
      const ref = { sourceKind: "pdf_quote" as const, paperId, pdfSha256: version, page, quote };
      await verifyAttachment(p, version, page);
      const verified = verifyEvidence(snapshot, doc, ref);
      const physical = await confirmPhysicalQuote(p, verified);
      assert.equal(physical, "verified", "physical anchor " + paperId + " page " + page);
      assert.equal(await confirmPhysicalQuote(p, { ...ref, page: 0 }), "needs_review");
      assert.equal(verifyEvidence(snapshot, doc, { ...ref, page: undefined }), null);
      if (paperId === "1199" && page === 9) {
        // A legacy parsed cache might have physical p. 9 at segment 11.
        const legacy = { ...doc, pages: [{ page: 11, text: doc.pages[8].text }] };
        const misplaced = verifyEvidence(snapshot, legacy, { ...ref, page: 11 });
        assert(misplaced);
        assert.equal(
          await confirmPhysicalQuote(
            { ...p, metadata: { ...p.metadata, pageCount: 12 } },
            misplaced,
          ),
          "needs_review",
        );
        assert.equal(await confirmPhysicalQuote(p, { ...ref, page: 8 }), "needs_review");
      }
      const pageHits = doc.pages
        .filter((row) => quoteIndex(pageText(row.text), quote) >= 0)
        .map((row) => row.page);
      // The preceding page can contain the same literal excerpt. Record all
      // hits and use the physical final page as a fixed negative control.
      const previousMatched = !!verifyEvidence(snapshot, doc, { ...ref, page: page - 1 });
      if (pageHits.length > 1) assert(previousMatched);
      if (paperId === "1199") assert.deepEqual(pageHits, [page]);
      const controlPage = page === Number(p.metadata.pageCount) ? 1 : Number(p.metadata.pageCount);
      assert.equal(verifyEvidence(snapshot, doc, { ...ref, page: controlPage }), null);
      assert.equal(
        verifyEvidence(snapshot, doc, { ...ref, quote: "invented local counterexample" }),
        null,
      );
      const task = getDocument({
        data: new Uint8Array(readFileSync(p.pdfPath!)),
        verbosity: VerbosityLevel.ERRORS,
        stopAtErrors: true,
      });
      try {
        const pdf = await task.promise;
        assert.equal(pdf.numPages, p.metadata.pageCount);
        const layer = await readPageText(await pdf.getPage(page));
        const citation = { page, quote, context: { before: "", after: "" } };
        const rects = citationRects(layer, citation);
        const wrong = await readPageText(await pdf.getPage(controlPage));
        assert.equal(citationRects(wrong, { ...citation, page: controlPage }).length, 0);
        let context = false;
        if (rects.length) {
          const around = await readContext(
            p,
            anchor.parse({ version, page, selection: { text: quote, rects } }),
          );
          context = Boolean(around.before || around.after);
        }
        const exact = Boolean(verified && context && pageHits.includes(page));
        if (paperId === "1199") assert(exact, "layout anchor needs review: " + page);
        else if (exact) refs.push(ref);
        report.push({
          paperId,
          version,
          parser: p.metadata.parser,
          pages: pdf.numPages,
          page,
          quote,
          pageHits,
          previousMatched,
          controlPage,
          physical,
          verified: !!verified,
          rects,
          context,
          exact,
        });
      } finally {
        await task.destroy();
      }
    }

    // Location is a separate step from deciding a paper supports a goal.
    // Real excerpts carry no implied approval and cannot generate tasks.
    const libraryScope = noteScope(repo);
    const review = await openReadingPlan(
      () => ({ repo, libraryScope }),
      refs,
      "2026-01-01",
    ).inspect();
    assert.equal(review.count, 0);
    assert.equal(review.shortfall, 5);
    assert.deepEqual(review.gaps, []);
    assert.equal(review.cards.length, refs.length);
    // One synthetic partition exercises the evidence count only. This is
    // independent of the offline question grouping evaluation.
    const all = [
      {
        id: "control",
        relation: "confirmed",
        question: "Which excerpts can be located?",
        paperIds: selected.map((p) => p.id),
      },
    ];
    const sparse = recommend(snapshot, all, docs.slice(0, 3), refs, { requirePdf: true });
    assert(sparse.picks.length <= 3);
    assert.equal(sparse.picks.length + sparse.shortfall, 5);
    const first = quotes[0].paperId;
    const options = observedOptions(repo.getPaper(first)!);
    const replacement = bytes(quotes[1].paperId);
    await storeAndParsePaperPdf(repo, first, replacement, options);
    const updated = repo.getPaper(first)!;
    await assert.rejects(verifyAttachment(updated, report[0].version, report[0].page));
    assert.equal(await confirmPhysicalQuote(updated, refs[0]), "needs_review");
    const changed = await load(first);
    assert.equal(
      verifyEvidence(snapshot, changed, { ...quotes[0], pdfSha256: report[0].version }),
      null,
    );
    assert.equal(verifyEvidence(snapshot, undefined, quotes[0]), null);
    console.log(
      JSON.stringify(
        {
          report,
          preflight: {
            available: review.cards.map((c) => c.paperId),
            gaps: review.gaps,
            approved: review.count,
          },
          embeddedFormFeeds: parsed.pages[7].text.split("\f").length - 1,
          available: sparse.picks.length,
          missing: sparse.shortfall,
          wrongPageAccepted: 0,
          replacedAccepted: false,
        },
        null,
        2,
      ),
    );
    assert.equal(refs.length, 5, "Not all five anchors passed all independent checks");
    assert.equal(sparse.picks.length, 3);
  } finally {
    repo.close();
  }
}

async function main() {
  assert(process.argv[2], "Pass a prepared public metadata and PDF directory");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oa-anchors-")));
  try {
    await check(root, process.argv[2]);
  } finally {
    rmSync(root, { recursive: true });
  }
}
void main();
