import type { OutputContext } from "@/i18n/core/locale";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Paper } from "@/shared";
import { currentSource, readerSource } from "@/shared/reader-source";
import type { Repository } from "@/server/db";
import { papers } from "@/server/db/schema";
import { readParsedDocument } from "@/server/pipeline/pdf";
import { contextProfile } from "./research-context";
import { briefResultSchema, generatePaperBrief, readerPages, sameAttachment } from "./reader";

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

const alternate = briefResultSchema.omit({ tokens: true }).extend({
  locale: z.enum(["zh-CN", "en-US"]),
  promptVersion: z.literal(1),
});

function canonical(paper: Paper, output: OutputContext) {
  return (paper.metadata.briefLocale ?? "zh-CN") === output.locale;
}

// Preserve the original brief and provenance even when a reader explicitly
// requests a second language. A GET may show the original, never invoke AI.
export function briefProjection(paper: Paper, output: OutputContext, parsed: ReturnType<typeof readParsedDocument> = null) {
  if (canonical(paper, output)) {
    if ((paper.metadata.briefPromptVersion ?? 1) === output.promptVersion)
      return readPaperBrief(paper, parsed);
    return;
  }
  const saved = alternate.safeParse(paper.metadata.briefAlternate).data;
  if (saved?.locale !== output.locale || saved.promptVersion !== output.promptVersion) return;
  const { briefMd, transferMd, mode, generatedAt, source } = saved;
  return { briefMd, transferMd, mode, generatedAt, source,
    parsedPagesCount: parsed && readerPages(paper, parsed).length ? parsed.pageCount : 0 };
}

export function localizedPaperBrief(paper: Paper, output: OutputContext) {
  const parsed = readParsedDocument(paper);
  return briefProjection(paper, output, parsed) ?? readPaperBrief(paper, parsed);
}

// Both entry points can reuse this operation. Reading an old brief remains
// possible, but generating one must not reuse a stale or unversioned source.
export async function getOrGeneratePaperBrief(
  repo: Repository,
  requested: Paper,
  options: { force?: boolean; useLlm?: boolean; output?: OutputContext } = {},
) {
  const paper = repo.getPaper(requested.id);
  if (!paper || !sameAttachment(requested, paper)) return null;
  const parsed = readParsedDocument(paper);
  const output: OutputContext = options.output ?? { locale: "zh-CN", promptVersion: 1 };
  if (!options.force) {
    const cached = briefProjection(paper, output, parsed);
    if (
      cached?.briefMd && cached.transferMd && cached.mode &&
      ((cached.parsedPagesCount && currentSource(paper, cached.source)) ||
        (cached.source === null &&
          !cached.parsedPagesCount &&
          paper.pdfStatus !== "ready"))
    ) {
      return {
        ...cached,
        briefMd: cached.briefMd,
        transferMd: cached.transferMd,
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
    output,
  });
  const { briefMd, transferMd, mode, generatedAt, source, tokens } = result;
  return repo.db.transaction(
    (tx) => {
      const latest = repo.getPaper(paper.id);
      if (!latest || !sameAttachment(paper, latest)) return null;
      tx.update(papers)
        .set(latest.briefMd && !canonical(latest, output) ? {
          metadata: {
            ...latest.metadata,
            briefAlternate: { briefMd, transferMd, mode, generatedAt, source, parsedPagesCount: result.parsedPagesCount, ...output },
          },
        } : {
          briefMd,
          transferMd,
          metadata: {
            ...latest.metadata,
            briefEvidence: { generatedAt, source },
            briefMode: mode,
            briefLocale: output.locale,
            briefPromptVersion: output.promptVersion,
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
