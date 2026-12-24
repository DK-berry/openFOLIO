import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { ScholarCreateInput, ScholarUpdateInput } from "@/shared/v6";
import type { Repository } from "../db";
import { deletedScholars, scholars, v3Cache } from "../db/schema";

export type ScholarRow = typeof scholars.$inferSelect;

export function publicScholar(row: ScholarRow) {
  return {
    ...row,
    name: row.displayName,
    institution: row.affiliation ?? "",
    category: row.group,
    followed: !!row.followedAt,
  };
}

export function createScholar(
  repo: Repository,
  { openAlexId, ...input }: ScholarCreateInput,
) {
  const key = openAlexId ?? "manual:" + randomUUID();
  const { name, institution, category, followed, ...fields } = input;
  return repo.db.transaction((tx) => {
    tx.delete(deletedScholars).where(eq(deletedScholars.openAlexId, key)).run();
    return tx
      .insert(scholars)
      .values({
        ...fields,
        openAlexId: key,
        source: "manual",
        displayName: name,
        affiliation: institution,
        group: category,
        followedAt: followed ? new Date().toISOString() : null,
        manualFields: Object.keys(input),
      })
      .returning()
      .get();
  });
}

export function patchScholar(
  repo: Repository,
  id: string,
  input: ScholarUpdateInput,
) {
  return repo.db.transaction(
    (tx) => {
      const match = eq(scholars.openAlexId, id);
      const current = tx.select().from(scholars).where(match).get();
      if (!current) return;
      const { name, institution, category, followed, ...fields } = input;
      return tx
        .update(scholars)
        .set({
          ...fields,
          displayName: name,
          affiliation: institution,
          group: category,
          followedAt:
            followed === undefined
              ? undefined
              : followed
                ? (current.followedAt ?? new Date().toISOString())
                : null,
          manualFields: [
            ...new Set([...current.manualFields, ...Object.keys(input)]),
          ],
        })
        .where(match)
        .returning()
        .get();
    },
    { behavior: "immediate" },
  );
}

export function deleteScholar(repo: Repository, id: string) {
  return repo.db.transaction((tx) => {
    // Both endpoints of scholar_edges have ON DELETE CASCADE.
    if (!tx.delete(scholars).where(eq(scholars.openAlexId, id)).run().changes)
      return;
    if (!id.startsWith("manual:")) {
      tx.insert(deletedScholars)
        .values({ openAlexId: id })
        .onConflictDoNothing()
        .run();
      tx.delete(v3Cache)
        .where(inArray(v3Cache.key, ["author:" + id, "works:" + id]))
        .run();
    }
    return { ok: true as const, deleted: id };
  });
}
