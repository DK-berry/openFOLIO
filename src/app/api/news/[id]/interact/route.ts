import { z } from "zod";
import { newsInteractionInput, newsPreferenceProfile } from "@/shared/v5";
import { body, getId, respond, type Context } from "@/server/http";
import { recordInteraction } from "@/server/news/personalization";

export function POST(request: Request, context: Context) {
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
