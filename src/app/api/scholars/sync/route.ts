import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { count } from "@/shared/domain";
import { respond } from "@/server/http";
import { syncScholars, registerV3SocialAndPulseHooks } from "@/server/social";

export async function POST(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    z.strictObject({
      syncedScholars: count,
      newWorks: count,
      failedBatches: count,
    }),
    (repo) => {
      registerV3SocialAndPulseHooks(repo);
      return syncScholars(repo);
    },
  );
}
