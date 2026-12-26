import { ownsNoteScope } from "@/server/db/note-scope";
import { eq } from "drizzle-orm";
import {
  body,
  getId,
  InvalidInput,
  respond,
  type Context,
} from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { papers } from "@/server/db/schema";
import { storedPaper } from "@/server/db/publication-links";
import { lookupDoiMetadata } from "@/server/papers/crossref-lookup";
import { offerChanges, revise } from "@/server/papers/review";
import { getReview, reviewRequest } from "@/shared/paper-review";
import { identifiers } from "@/shared/identifiers";

export async function POST(request: Request, context: Context) {
  const rejected = checkLibraryRequest(request);
  if (rejected) return rejected;
  return respond(storedPaper, async (repo) => {
    const id = await getId(context);
    const { revision, change, readerScope } = await body(
      request,
      reviewRequest,
      200000,
    );
    function current() {
      if (readerScope && !ownsNoteScope(repo, readerScope))
        throw new InvalidInput("文库已切换，请刷新", undefined, 409);
      const paper = repo.getPaper(id);
      if (
        paper &&
        ((getReview(paper).revision ?? null) !== revision ||
          (change.action === "check" && identifiers(paper).doi !== change.doi))
      ) {
        throw new InvalidInput("文献已变化，请刷新后重新核对", undefined, 409);
      }
      return paper;
    }
    if (!current()) return;
    const remote =
      change.action === "check"
        ? await lookupDoiMetadata(change.doi, request.signal)
        : null;
    return repo.db.transaction(
      (tx) => {
        const paper = current();
        if (!paper) return;
        if (change.action === "check") {
          return offerChanges(
            tx,
            paper,
            remote ?? {},
            "Crossref",
            remote?.evidence,
            {
              at: new Date().toISOString(),
              result: !remote
                ? "failed"
                : remote.evidence.length
                  ? "received"
                  : "empty",
            },
          );
        }
        return tx
          .update(papers)
          .set(revise(paper, change))
          .where(eq(papers.id, id))
          .returning()
          .get();
      },
      { behavior: "immediate" },
    );
  });
}
