// Serial replay against an explicit local public cache. It deliberately
// imports neither the sample groupings nor an AI backend for clustering.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readPageText } from "@/components/reader/pdf-content";
import { extractPdfPages } from "@/server/pipeline/pdf";
import { freezeRecent } from "@/server/research/assistant/selection";
import { groupQuestions } from "@/server/research/assistant/questions";
import { openQuestionReview } from "@/server/research/assistant/question-review";
import { verifyEvidence, type LocalMaterial } from "@/server/research/assistant/evidence";
import { pageText, quoteIndex } from "@/shared/reader-source";

const input = z
  .array(
    z.object({
      id: z.string().regex(/^\d+(?:\.\d+)?$/),
      title: z.string().min(1),
      abstract: z.string().min(1),
    }),
  )
  .min(1)
  .max(30);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

// The reader's own layer is a separate text representation. Do not
// silently substitute its matches for those of work/evidence.material.
async function readerLayer(bytes: Buffer) {
  process.env.DISABLE_SYSTEM_FONTS_LOAD = "1";
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(bytes),
    stopAtErrors: true,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let page = 1; page <= Math.min(3, pdf.numPages); page++) {
      const layer = await readPageText(await pdf.getPage(page));
      pages.push({ page, text: layer.text });
    }
    return {
      pageCount: pdf.numPages,
      parser: "reader",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      pages,
    };
  } finally {
    await task.destroy();
  }
}

async function run(
  cache: string,
  collection: "acl" | "cross",
  mode: "reader" | "parsed" | "metadata",
) {
  const records = input.parse(JSON.parse(readFileSync(join(cache, collection + ".json"), "utf8")));
  assert.equal(records.length, collection === "acl" ? 30 : 6);
  const scope = "offline";
  const materials: LocalMaterial[] = [];
  const details: {
    paperId: string;
    title: string;
    abstractHash: string;
    pdfHash?: string;
    pages?: number;
    parser?: string;
  }[] = [];
  for (const row of records) {
    const bytes = mode !== "metadata" ? readFileSync(join(cache, row.id + ".pdf")) : null;
    const parsed = bytes
      ? mode === "reader"
        ? await readerLayer(bytes)
        : await extractPdfPages(bytes, row.id, { localOnly: true })
      : null;
    const stamp = sha(JSON.stringify([row.title, row.abstract, parsed?.sha256]));
    materials.push({
      libraryScope: scope,
      paperId: row.id,
      stamp,
      abstract: row.abstract,
      pages: parsed?.pages ?? [],
      pdfSha256: parsed?.sha256,
    });
    details.push({
      paperId: row.id,
      title: row.title,
      abstractHash: sha(row.abstract),
      pdfHash: parsed?.sha256,
      pages: parsed?.pageCount,
      parser: parsed?.parser,
    });
  }
  const snapshot = freezeRecent(
    scope,
    records.map((r, i) => ({
      id: r.id,
      title: r.title,
      createdAt: "2025-04-04T00:00:00Z",
      readStatus: "unread",
      stamp: materials[i].stamp,
    })),
    Date.UTC(2025, 3, 5),
  );
  const result = groupQuestions(snapshot, materials);
  // Rebind every source and reverse saved order without consulting any
  // labels. A public ID or ordinal must not determine its question.
  const blind = (id: string) => sha("masked/" + id);
  const masked = freezeRecent(
    scope,
    snapshot.papers.map((p, i) => ({
      ...p,
      id: blind(p.id),
      createdAt: new Date(i * 1000).toISOString(),
    })),
    Date.parse(snapshot.asOf),
  );
  const replay = groupQuestions(
    masked,
    materials.toReversed().map((d) => ({ ...d, paperId: blind(d.paperId) })),
  );
  for (const { paperId, groupId, reason, source } of result.assignments) {
    const row = replay.assignments.find((a) => a.paperId === blind(paperId));
    assert.deepEqual(
      [row?.groupId, row?.reason, row?.source?.quote],
      [groupId, reason, source?.quote],
    );
  }
  const rows = result.assignments.map(({ paperId, source, groupId, reason, focus }) => {
    const doc = materials.find((d) => d.paperId === paperId)!;
    const detail = details.find((d) => d.paperId === paperId)!;
    if (!source) {
      assert.equal(groupId, "review");
      return { ...detail, groupId, reason };
    }
    assert.deepEqual(verifyEvidence(snapshot, doc, source), source);
    const page = source.sourceKind === "pdf_quote" ? source.page : null;
    const text = pageText(
      page === null ? doc.abstract! : doc.pages.find((p) => p.page === page)!.text,
    );
    const offset = quoteIndex(text, source.quote);
    assert(offset >= 0);
    // Retain a compact independently checkable pointer, never a full page.
    return {
      ...detail,
      groupId,
      reason,
      focus,
      kind: source.sourceKind,
      page,
      offset,
      length: source.quote.length,
      excerpt: source.quote.split(/\s+/).slice(0, 15).join(" ").slice(0, 130),
      hash: sha(source.quote),
    };
  });
  // Candidate spans can overlap in source, but each has its own checked
  // offset and no automatic role, direction, pair or approval.
  const view = openQuestionReview(() => ({ snapshot, documents: materials })).read();
  assert.equal(view.pairs.length, 0);
  assert(view.topics.every((g) => g.relation === "related" || g.relation === "needs_review"));
  const spans = view.cards.map(({ paperId, evidence, alternatives }) => {
    const doc = materials.find((d) => d.paperId === paperId)!;
    return {
      paperId,
      excerpts: [evidence, ...alternatives].flatMap((e) => {
        if (!e) return [];
        assert.equal(e.role, "unknown");
        assert.equal(e.direction, "unknown");
        const ref = e.source;
        const text = pageText(
          ref.sourceKind === "pdf_quote"
            ? doc.pages.find((p) => p.page === ref.page)!.text
            : doc.abstract!,
        );
        const raw = text.slice(e.offset, e.offset + e.length);
        assert.equal(raw, e.quote);
        return [
          {
            kind: ref.sourceKind,
            page: ref.sourceKind === "pdf_quote" ? ref.page : null,
            offset: e.offset,
            length: e.length,
            hash: sha(raw),
          },
        ];
      }),
    };
  });
  const review = rows.filter((r) => r.groupId === "review").length;
  console.log(
    JSON.stringify(
      {
        collection,
        mode,
        rebound: replay.assignments.length,
        groups: result.groups,
        spans,
        rows,
        review,
        assigned: rows.length - review,
      },
      null,
      2,
    ),
  );
}
const [cache, collection] = process.argv.slice(2);
assert(cache && (collection === "acl" || collection === "cross"));
globalThis.fetch = async () => {
  throw Error("offline");
};
const mode = z
  .enum(["reader", "parsed", "metadata"])
  .parse(process.argv[4] ?? (collection === "acl" ? "parsed" : "metadata"));
void run(cache, collection, mode);
