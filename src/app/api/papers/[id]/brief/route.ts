import {contextProfile} from "@/server/ai/research-context";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getId, optionalJson, respond, type Context } from "@/server/http";
import { papers } from "@/server/db/schema";
import { readParsedDocument } from "@/server/pipeline/pdf";
import { generatePaperBrief } from "@/server/ai/reader";

const briefPayloadSchema = z.strictObject({
  briefMd: z.string().nullable(),
  transferMd: z.string().nullable(),
  mode: z.enum(["llm", "offline"]).nullable(),
  generatedAt: z.iso.datetime().nullable(),
  parsedPagesCount: z.int().nonnegative(),
});

const briefRequestSchema = z.strictObject({
  force: z.boolean().optional(),
  useLlm: z.boolean().optional(),
});

export function GET(_request: Request, context: Context) {
  return respond(briefPayloadSchema, async (repo) => {
    const paperId = await getId(context);
    const paper = repo.getPaper(paperId);
    if (!paper) return;
    const parsed = readParsedDocument(paper);
    const metaMode = paper.metadata.briefMode;
    const metaTime = paper.metadata.briefGeneratedAt;
    return {
      briefMd: paper.briefMd,
      transferMd: paper.transferMd,
      mode: metaMode === "llm" || metaMode === "offline" ? metaMode : null,
      generatedAt: typeof metaTime === "string" ? metaTime : null,
      parsedPagesCount: parsed?.pageCount ?? 0,
    };
  });
}

export function POST(request: Request, context: Context) {
  return respond(briefPayloadSchema, async (repo) => {
    const paperId = await getId(context);
    const existing = repo.getPaper(paperId);
    if (!existing) return;

    const options = await optionalJson(request, briefRequestSchema) ?? {};

    const parsed = readParsedDocument(existing);
    if (!options.force && existing.briefMd && existing.transferMd) {
      const metaMode = existing.metadata.briefMode;
      const metaTime = existing.metadata.briefGeneratedAt;
      const mode: "llm" | "offline" = metaMode === "llm" ? "llm" : "offline";
      return {
        briefMd: existing.briefMd,
        transferMd: existing.transferMd,
        mode,
        generatedAt: typeof metaTime === "string" ? metaTime : existing.updatedAt,
        parsedPagesCount: parsed?.pageCount ?? 0,
      };
    }

    const result = await generatePaperBrief({
      paper: existing,
      parsed,
      profile: contextProfile(repo),
      useLlm: options.useLlm,
    });

    repo.db
      .update(papers)
      .set({
        briefMd: result.briefMd,
        transferMd: result.transferMd,
        metadata: {
          ...existing.metadata,
          briefMode: result.mode,
          briefGeneratedAt: result.generatedAt,
          briefTokens: result.tokens,
        },
      })
      .where(eq(papers.id, paperId))
      .run();

    return {
      briefMd: result.briefMd,
      transferMd: result.transferMd,
      mode: result.mode,
      generatedAt: result.generatedAt,
      parsedPagesCount: result.parsedPagesCount,
    };
  });
}
