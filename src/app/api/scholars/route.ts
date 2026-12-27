import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { scholarCreateInput, scholarRecord } from "@/shared/v6";
import { createScholar, publicScholar } from "@/server/social/profiles";
import { body, parse, respond } from "@/server/http";
import {
  listScholars,
  scholarFilters,
  registerV3SocialAndPulseHooks,
} from "@/server/social";

const query = scholarFilters.extend({
  q: z.string().trim().max(512).optional(),
  followed: z
    .enum(["1", "0"])
    .transform((v) => v === "1")
    .optional(),
});
export async function GET(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(z.array(scholarRecord), (repo) => {
    registerV3SocialAndPulseHooks(repo);
    return listScholars(
      repo,
      parse(query, Object.fromEntries(new URL(request.url).searchParams)),
    ).map(publicScholar);
  });
}

export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    z.strictObject({ scholar: scholarRecord }),
    async (repo) => {
      const input = await body(request, scholarCreateInput, 65536);
      registerV3SocialAndPulseHooks(repo);
      return { scholar: publicScholar(createScholar(repo, input)) };
    },
    201,
  );
}
