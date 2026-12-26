import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Paper } from "@/shared";
import { currentSource, readerSource } from "@/shared/reader-source";
import type { Repository } from "@/server/db";
import { papers } from "@/server/db/schema";
import { readParsedDocument } from "@/server/pipeline/pdf";
import { contextProfile } from "./research-context";
import { generatePaperBrief, readerPages, sameAttachment } from "./reader";

const evidence = z.object({
  generatedAt: z.string(),
  source: readerSource.nullable(),
});

// A legacy writer may update the text and timestamp but leave earlier
// metadata behind. Never attribute its pages to the newer text.
export function readPaperBrief(
  paper: Paper,
  parsed = readParsedDocument(paper),
) {
  const { briefGeneratedAt, briefMode, briefEvidence } = paper.metadata;
  const stored = evidence.safeParse(briefEvidence).data;
  const parsedPagesCount =
    parsed && readerPages(paper, parsed).length ? parsed.pageCount : 0;
  const mode: "llm" | "offline" | null =
    briefMode === "llm" || briefMode === "offline" ? briefMode : null;
  return {
    briefMd: paper.briefMd,
    transferMd: paper.transferMd,
    mode,
    generatedAt: typeof briefGeneratedAt === "string" ? briefGeneratedAt : null,
    parsedPagesCount,
    source:
      stored && stored.generatedAt === briefGeneratedAt
        ? stored.source
        : undefined,
  };
}

// Both entry points can reuse this operation. Reading an old brief remains
// possible, but generating one must not reuse a stale or unversioned source.
export async function getOrGeneratePaperBrief(
  repo: Repository,
  requested: Paper,
  options: { force?: boolean; useLlm?: boolean } = {},
) {
  const paper = repo.getPaper(requested.id);
  if (!paper || !sameAttachment(requested, paper)) return null;
  const parsed = readParsedDocument(paper);
  if (!options.force && paper.briefMd && paper.transferMd) {
    const cached = readPaperBrief(paper, parsed);
    if (
      cached.mode &&
      ((cached.parsedPagesCount && currentSource(paper, cached.source)) ||
        (cached.source === null &&
          !cached.parsedPagesCount &&
          paper.pdfStatus !== "ready"))
    ) {
      return {
        ...cached,
        briefMd: paper.briefMd,
        transferMd: paper.transferMd,
        mode: cached.mode,
        cached: true,
      };
    }
  }

  const result = await generatePaperBrief({
    paper,
    parsed,
    profile: contextProfile(repo),
    useLlm: options.useLlm,
  });
  const { briefMd, transferMd, mode, generatedAt, source, tokens } = result;
  return repo.db.transaction(
    (tx) => {
      const latest = repo.getPaper(paper.id);
      if (!latest || !sameAttachment(paper, latest)) return null;
      tx.update(papers)
        .set({
          briefMd,
          transferMd,
          metadata: {
            ...latest.metadata,
            briefEvidence: { generatedAt, source },
            briefMode: mode,
            briefGeneratedAt: generatedAt,
            briefTokens: tokens,
          },
        })
        .where(eq(papers.id, paper.id))
        .run();
      return {
        briefMd,
        transferMd,
        mode,
        generatedAt,
        parsedPagesCount: result.parsedPagesCount,
        source,
        cached: false,
      };
    },
    { behavior: "immediate" },
  );
}
