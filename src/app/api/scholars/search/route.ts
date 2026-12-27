import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { compatibleCandidate as scholarSearchCandidate } from "@/shared/v6";
import { parse, respond } from "@/server/http";
import {
  searchInput,
  searchScholars,
  registerV3SocialAndPulseHooks,
} from "@/server/social";

export async function GET(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(z.array(scholarSearchCandidate), (repo) => {
    registerV3SocialAndPulseHooks(repo);
    return searchScholars(
      repo,
      parse(searchInput, Object.fromEntries(new URL(request.url).searchParams)),
    );
  });
}
