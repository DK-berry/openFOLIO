import { z } from "zod";
import { localQuery, discoverSource } from "@/shared/discover";
import { body } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";
import { paperSearchPublication } from "@/components/library/paper-search-contract";
import { searchPapers } from "@/server/papers/search";
import { clipAnchor } from "@/server/discover/clips";
import { id } from "@/shared/domain";
import { discover, checkLocation } from "@/server/discover";

const input = z.union([
  localQuery,
  z.strictObject({ action: z.literal("clip"), paperId: id, clipId: id }),
  z.strictObject({
    action: z.literal("public"),
    consent: z.literal(true),
    query: z.string().trim().min(1).max(512),
  }),
  z.strictObject({ action: z.literal("check"), source: discoverSource }),
]);

export function POST(request: Request) {
  return localEndpoint(request, async (repo) => {
    const data = await body(request, input, 64 * 1024);
    if (data.action === "public") {
      // Only the reviewed terms cross this boundary. Use the same connectors,
      // credentials, opt-outs and rate limits as the library's Add paper flow.
      const { results, unavailableSources } = await searchPapers(
        repo,
        { q: data.query, limit: 25 },
        request.signal,
      );
      const publication = paperSearchPublication.strip();
      return {
        unavailableSources,
        items: results.map((result) => ({ ...publication.parse(result), inLibrary: result.inLibrary })),
      };
    }
    if (data.action === "clip") {
      const location = clipAnchor(repo, data.paperId, data.clipId);
      if (!location) return;
      const source = { paperId: data.paperId, kind: "area" as const, clipId: data.clipId, ...location };
      await checkLocation(repo, source);
      return source;
    }
    if (data.action === "check") return checkLocation(repo, data.source);
    return discover(repo, data, request.signal);
  });
}
