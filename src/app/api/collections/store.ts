import { eq } from "drizzle-orm";
import type { Repository } from "@/server/db";
import { paperCollectionItems, paperCollections } from "@/server/db/schema";
import type { PaperCollection } from "@/shared";

export function listCollections(repo: Repository) {
  const rows = repo.db
    .select({
      id: paperCollections.id,
      name: paperCollections.name,
      paperId: paperCollectionItems.paperId,
    })
    .from(paperCollections)
    .leftJoin(
      paperCollectionItems,
      eq(paperCollections.id, paperCollectionItems.collectionId),
    )
    .orderBy(paperCollections.name, paperCollectionItems.paperId)
    .all();
  const collections = new Map<string, PaperCollection>();
  for (const { id, name, paperId } of rows) {
    const group = collections.get(id) ?? { id, name, paperIds: [] };
    if (paperId !== null) group.paperIds.push(paperId);
    collections.set(id, group);
  }
  return [...collections.values()];
}

export function addCollection(repo: Repository, name: string) {
  return repo.db.insert(paperCollections).values({ name }).returning().get();
}
