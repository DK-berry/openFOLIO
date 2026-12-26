import { storedPaperList } from "@/server/db/publication-links";
import { body, parse, respond, type Context } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { libraryCriteria, viewId, viewResult } from "@/shared/library-views";
import { queryView } from "../../store";

// Only changed fields travel in the body. Previewing a refinement never
// overwrites a saved condition or fetches an unfiltered candidate list.
export async function POST(request: Request, context: Context) {
  return (
    checkLibraryRequest(request) ??
    respond(viewResult.extend({ papers: storedPaperList }), async (repo) => {
      const id = parse(viewId, (await context.params).id);
      return queryView(repo, id, await body(request, libraryCriteria.partial(), 8192));
    })
  );
}
