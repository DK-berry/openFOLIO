import { z } from "zod";
import { translateAbstract, translationResult } from "@/server/ai/abstract-translation";
import { body, getId, InvalidInput, respond, type Context } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { abstractTranslationKey } from "@/shared/abstract-structure";

const input = z.strictObject({
  abstractKey: z.string().max(256),
  confirmed: z.boolean().default(false),
});

export function POST(request: Request, context: Context) {
  const denied = checkLibraryRequest(request);
  if (denied) return denied;
  return respond(translationResult, async (repo) => {
    const id = await getId(context);
    const { abstractKey, confirmed } = await body(request, input, 1024);
    const paper = repo.getPaper(id);
    if (!paper) return;
    // Consent is for the displayed revision only. Never accept arbitrary text
    // or substitute an associated radar item's abstract.
    const abstract = paper.abstract?.trim() ?? "";
    if (!abstract || abstractKey !== abstractTranslationKey("lib:" + id, abstract))
      throw new InvalidInput("摘要已变化，请刷新后重试", undefined, 409, "SOURCE_CHANGED");
    return translateAbstract(repo, abstractKey, abstract, confirmed, request.signal);
  });
}
