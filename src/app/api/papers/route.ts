import { respond, body, parse, failure } from "@/server/http";
import { z } from "zod";
import { id, paper, paperImportance, paperInput, searchQuery } from "@/shared";

import { checkBrowserLibrary, checkLibraryRequest, lookupQuery } from "@/server/library-session";
import { viewId, viewResult } from "@/shared/library-views";
import { queryView } from "../library-views/store";
import { withLibraryVenues } from "@/server/papers/library-venues";
import { storedPaperList } from "@/server/db/publication-links";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  if (params.has("view") || request.headers.has("X-Library-Session") || request.headers.has("X-Folio-Query")) {
    const rejected = checkLibraryRequest(request);
    if (rejected) return rejected;
  }
  if (params.has("view")) {
    if (params.getAll("view").length !== 1) {
      return failure(400, "INVALID_INPUT", "请选择一个视图");
    }
    const response = await respond(viewResult.extend({ papers: storedPaperList }), (repo) => {
      const { view } = parse(z.strictObject({ view: viewId }), Object.fromEntries(params));
      const result = queryView(repo, view);
      return result && { ...result, papers: withLibraryVenues(repo, result.papers) };
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  return respond(storedPaperList, (repo) => {
    const { q, directionId, importance, sort } = parse(
      searchQuery.extend({
        directionId: id.optional(),
        importance: z
          .enum(["1", "2", "3"])
          .transform(Number)
          .pipe(paperImportance)
          .or(z.literal("2+"))
          .optional(),
        sort: z.enum(["importance", "saved"]).optional(),
      }),
      { ...Object.fromEntries(params), ...lookupQuery(request) },
    );
    return withLibraryVenues(repo, repo.listPapers(q, directionId, importance, sort));
  });
}
export function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    paper,
    async (repo) => repo.addPaper(await body(request, paperInput)),
    201,
  );
}
