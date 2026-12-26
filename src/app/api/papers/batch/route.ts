import { checkBrowserLibrary } from "@/server/library-session";
import { body, respond } from "@/server/http";
import { storedPaperList } from "@/server/db/publication-links";
import { paperBatchInput } from "@/shared";
import { updatePaperBatch } from "./store";

export function PATCH(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(storedPaperList, async (repo) =>
    updatePaperBatch(repo, await body(request, paperBatchInput, 1_048_576)),
  );
}
