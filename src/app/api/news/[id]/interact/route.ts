import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { newsInteractionInput, newsPreferenceProfile } from "@/shared/v5";
import { body, getId, respond, type Context } from "@/server/http";
import { recordInteraction } from "@/server/news/personalization";

export async function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    z.strictObject({ ok: z.literal(true), profile: newsPreferenceProfile }),
    async (repo) =>
      recordInteraction(
        repo,
        await getId(context),
        await body(request, newsInteractionInput, 4096),
      ),
  );
}
