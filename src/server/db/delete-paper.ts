import { removeEnglishCaptions } from "../gallery/caption-projection";
import { and, eq } from "drizzle-orm";
import type { Repository } from "./index";
import { papers, radarItems } from "./schema";
import { cleanupPaperPdf } from "../pipeline/pdf";

export function deletePaper(repo: Repository, id: string) {
  const deleted = repo.db.transaction(
    (tx) => {
      removeEnglishCaptions(repo, id);
      const row = tx.delete(papers).where(eq(papers.id, id)).returning().get();
      if (row?.radarItemId) {
        tx.update(radarItems)
          .set({ triageStatus: "new" })
          .where(
            and(
              eq(radarItems.id, row.radarItemId),
              eq(radarItems.triageStatus, "saved"),
            ),
          )
          .run();
      }
      return row;
    },
    { behavior: "immediate" },
  );
  if (deleted) cleanupPaperPdf(repo, deleted);
  return deleted;
}
