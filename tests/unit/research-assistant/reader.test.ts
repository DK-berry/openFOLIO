import { expect, it } from "vitest";
import { paper } from "@/shared/domain";
import { parsedDocumentSchema } from "@/server/pipeline/pdf";
import { readerPages } from "@/server/ai/reader";
import { verifyEvidence } from "@/server/research/assistant/evidence";
import { docs, quotes, snapshot } from "./sample";

// Replay the existing reader's parsed-output contract with in-memory page
// placeholders. No PDFs, parsers, file reads, providers or repositories.
it("rejects wrong parsed-document owners, attachments, page counts and physical page order", () => {
  for (const [i, ref] of quotes.entries()) {
    const doc = docs[i];
    const source = snapshot.papers.find((p) => p.id === ref.paperId)!;
    const local = paper.parse({
      id: source.id,
      title: source.title,
      uniqueKey: "doi:" + source.doi,
      doi: source.doi,
      createdAt: source.createdAt,
      updatedAt: source.createdAt,
      readStatus: source.readStatus,
      authors: [],
      abstract: doc.abstract,
      publishedAt: null,
      arxivId: null,
      externalUrl: null,
      oaPdfUrl: null,
      citationCount: null,
      radarItemId: null,
      pdfPath: null,
      parsedMdPath: null,
      readProgress: 0,
      briefMd: null,
      transferMd: null,
      pdfStatus: "ready",
      metadata: { pdfSha256: ref.pdfSha256, pageCount: ref.page },
    });
    const parsed = parsedDocumentSchema.parse({
      paperId: doc.paperId,
      sha256: doc.pdfSha256,
      pageCount: ref.page,
      parser: "builtin",
      extractedAt: snapshot.asOf,
      pages: Array.from({ length: ref.page }, (_, j) => ({
        page: j + 1,
        text: j + 1 === ref.page ? doc.pages[0].text : "",
      })),
    });
    const replay = (record: typeof parsed) =>
      verifyEvidence(snapshot, { ...doc, pages: readerPages(local, record) }, ref);
    expect(replay(parsed)).toEqual(ref);
    for (const change of [
      { paperId: "foreign" },
      { sha256: "0".repeat(64) },
      { pageCount: 1 },
      { pages: parsed.pages.toReversed() },
    ]) {
      expect(replay({ ...parsed, ...change })).toBeNull();
    }
    expect(readerPages({ ...local, pdfStatus: "none" }, parsed)).toEqual([]);
  }
});
