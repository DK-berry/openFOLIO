import { and, count, eq, inArray, sql } from "drizzle-orm";
import type { Repository } from "@/server/db";
import {
  papers,
  paperCollections,
  paperCollectionItems,
} from "@/server/db/schema";
import type { PaperBatchInput } from "@/shared";

function selectedIds(ids: string[]) {
  return sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`;
}

export function getPapersByIds(repo: Repository, ids: string[]) {
  const rows = repo.db
    .select()
    .from(papers)
    .where(inArray(papers.id, selectedIds(ids)))
    .all();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.length === byId.size ? ids.map((id) => byId.get(id)!) : undefined;
}

export function updatePaperBatch(
  repo: Repository,
  { paperIds, collection, ...changes }: PaperBatchInput,
) {
  return repo.db.transaction(
    (tx) => {
      const ids = selectedIds(paperIds);
      const where = inArray(papers.id, ids);
      const matched = tx
        .select({ total: count() })
        .from(papers)
        .where(where)
        .get()!.total;
      if (matched !== paperIds.length) return;
      if (collection) {
        const group = tx
          .select({ id: paperCollections.id })
          .from(paperCollections)
          .where(eq(paperCollections.id, collection.id))
          .get();
        if (!group) return;
        if (collection.action === "add") {
          tx.run(sql`
          INSERT INTO paper_collection_items (collection_id, paper_id)
          SELECT ${group.id}, value FROM json_each(${JSON.stringify(paperIds)}) WHERE true
          ON CONFLICT (collection_id, paper_id) DO NOTHING
        `);
        } else {
          tx.delete(paperCollectionItems)
            .where(
              and(
                eq(paperCollectionItems.collectionId, group.id),
                inArray(paperCollectionItems.paperId, ids),
              ),
            )
            .run();
        }
      }
      // Membership edits also mark a paper as touched for the triage undo guard.
      return tx
        .update(papers)
        .set({ ...changes, updatedAt: new Date().toISOString() })
        .where(where)
        .returning()
        .all();
    },
    { behavior: "immediate" },
  );
}
