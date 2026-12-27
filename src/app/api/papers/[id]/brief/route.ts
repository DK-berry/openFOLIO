import { outputContext } from "@/i18n/server/request";
import { checkBrowserLibrary, checkLookup } from "@/server/library-session";
import { z } from "zod";
import {
  getId,
  InvalidInput,
  optionalJson,
  respond,
  type Context,
} from "@/server/http";
import {
  getOrGeneratePaperBrief,
  localizedPaperBrief,
} from "@/server/ai/paper-brief";
import { readerSource } from "@/shared/reader-source";

const briefPayloadSchema = z.strictObject({
  briefMd: z.string().nullable(),
  transferMd: z.string().nullable(),
  mode: z.enum(["llm", "offline"]).nullable(),
  generatedAt: z.iso.datetime().nullable(),
  parsedPagesCount: z.int().nonnegative(),
  source: readerSource.nullable().optional(),
});

const briefRequestSchema = z.strictObject({
  force: z.boolean().optional(),
  useLlm: z.boolean().optional(),
});

export async function GET(request: Request, context: Context) {
  const output = outputContext(request);
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  return respond(briefPayloadSchema, async (repo) => {
    const paper = repo.getPaper(await getId(context));
    if (paper) return localizedPaperBrief(paper, output);
  });
}

export function POST(request: Request, context: Context) {
  const output = outputContext(request);
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(briefPayloadSchema, async (repo) => {
    const paperId = await getId(context);
    const options = await optionalJson(request, briefRequestSchema);
    const paper = repo.getPaper(paperId);
    if (!paper) return;
    const result = await getOrGeneratePaperBrief(repo, paper, { ...options, output });
    if (!result)
      throw new InvalidInput("附件已变更，请重新生成", undefined, 409, "SOURCE_CHANGED");
    const { briefMd, transferMd, mode, generatedAt, parsedPagesCount, source } =
      result;
    return { briefMd, transferMd, mode, generatedAt, parsedPagesCount, source };
  });
}
