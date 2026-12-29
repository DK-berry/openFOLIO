import { checkBrowserLibrary, checkLookup } from "@/server/library-session";
import { rememberFeedback } from "@/server/ai/memory";
import {
  readTemporarySessionHeader,
  recordInterestSignal,
} from "@/server/interests/store";
import { respond, body, getId, type Context } from "@/server/http";
import { paperPatch } from "@/shared";
import { storedPaper } from "@/server/db/publication-links";
import { deletePaper } from "@/server/db/delete-paper";
import { ensurePaperPdfMetadata } from "@/server/pipeline/pdf";

export async function GET(request: Request, context: Context) {
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  return respond(storedPaper, async (repo) => {
    const paper = repo.getPaper(await getId(context));
    return paper ? ensurePaperPdfMetadata(repo, paper) : undefined;
  });
}
export function PATCH(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(storedPaper, async (repo) => {
    const id = await getId(context);
    const patch = await body(
      request,
      paperPatch.refine(
        ({ directionIds }) =>
          !directionIds || directionIds.every((id) => repo.getDirection(id)),
        { path: ["directionIds"], message: "研究方向不存在" },
      ),
    );
    const temporarySessionId = readTemporarySessionHeader(request);
    const result = repo.updatePaper(id, patch);
    if (result && patch.importance !== undefined) {
      if (!temporarySessionId) {
        rememberFeedback(
          repo,
          "star:" + id,
          result.directionIds,
          patch.importance === 3 ? "direction" : null,
          "library_rating",
        );
      }
      recordInterestSignal(repo, {
        signalKind: "save_paper",
        paperId: id,
        radarItemId: result.radarItemId ?? undefined,
        importance: patch.importance,
        sourceSurface: "library",
        temporarySessionId,
      });
    }
    return result;
  });
}

export function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(storedPaper, async (repo) => {
    const id = await getId(context);
    return deletePaper(repo, id);
  });
}
