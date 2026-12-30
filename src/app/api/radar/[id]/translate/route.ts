import { checkBrowserLibrary } from "@/server/library-session";
import { getId, respond, type Context } from "@/server/http";
import { translateAbstract, translationResult } from "@/server/ai/abstract-translation";
import { abstractTranslationKey } from "@/shared/abstract-structure";

export function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(translationResult, async (repo) => {
    const id = await getId(context);
    const item = repo.getRadar(id);
    if (!item) return;
    const abstract = item.abstract?.trim() ?? "";
    return translateAbstract(repo, abstractTranslationKey(id, abstract), abstract, true, request.signal);
  });
}
