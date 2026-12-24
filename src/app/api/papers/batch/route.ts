import { body, respond } from "@/server/http";
import { storedPaperList } from "@/server/db/publication-links";
import { paperBatchInput } from "@/shared";
import { updatePaperBatch } from "./store";

export function PATCH(request: Request) {
  return respond(storedPaperList, async (repo) =>
    updatePaperBatch(repo, await body(request, paperBatchInput, 1_048_576)),
  );
}
