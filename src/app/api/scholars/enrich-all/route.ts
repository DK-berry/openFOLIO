import { checkBrowserLibrary } from "@/server/library-session";
import { and, isNull, like } from "drizzle-orm";
import { z } from "zod";
import { count } from "@/shared/domain";
import { respond } from "@/server/http";
import { scholars } from "@/server/db/schema";
import {
  enrichScholarLinks,
  getScholarGraph,
  rebuildScholarEdges,
} from "@/server/social";

const response = z.strictObject({
  enriched: count,
  edgesBuilt: count,
  missingLinksCount: count,
});

export async function POST(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(response, async (repo) => {
    const pending = repo.db
      .select()
      .from(scholars)
      .where(
        and(isNull(scholars.linksCheckedAt), like(scholars.openAlexId, "A%")),
      )
      .orderBy(scholars.openAlexId)
      .limit(25)
      .all();
    let enriched = 0;
    for (let index = 0; index < pending.length; index += 3) {
      const batch = pending.slice(index, index + 3);
      const results = await Promise.all(
        batch.map((row) =>
          enrichScholarLinks(repo, row.openAlexId).catch(() => undefined),
        ),
      );
      results.forEach((result, i) => {
        if (result?.linksCheckedAt && !batch[i]?.linksCheckedAt) enriched++;
      });
    }
    const edgesBuilt = await rebuildScholarEdges(repo, {
      includeRemote: false,
    });
    const graph = await getScholarGraph(repo);
    return {
      enriched,
      edgesBuilt,
      missingLinksCount: graph.missingLinksCount,
    };
  });
}
