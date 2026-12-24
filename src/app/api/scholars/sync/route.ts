import { z } from "zod";
import { count } from "@/shared/domain";
import { respond } from "@/server/http";
import { syncScholars, registerV3SocialAndPulseHooks } from "@/server/social";

export function POST() {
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
