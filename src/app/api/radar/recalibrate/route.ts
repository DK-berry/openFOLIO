import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { syncDirectionTerms } from "@/server/db/seed";
import { coarseFilter } from "@/server/ai/scorer";
import { papers, radarEntries, radarItems } from "@/server/db/schema";
import { respond } from "@/server/http";
import { count } from "@/shared";

const result = z.strictObject({
  updated: count,
  pruned: count,
  highBefore: count,
  highAfter: count,
});

export function POST() {
  return respond(result, (repo) =>
    repo.db.transaction(
      (tx) => {
        syncDirectionTerms(repo);
        const directions = repo.listDirections().filter((d) => d.enabled);
        const venues = new Map(
          repo
            .listVenues()
            .map((v) => [v.id, v]),
        );
        const rows = tx
          .select({
            item: {
              id: radarItems.id,
              status: radarItems.triageStatus,
              uniqueKey: radarItems.uniqueKey,
              title: radarItems.title,
              abstract: radarItems.abstract,
              authors: radarItems.authors,
              externalUrl: radarItems.externalUrl,
              venueId: radarItems.venueId,
              venueFullName: radarItems.venueFullName,
            },
            entries: sql<number>`count(*)`,
            high: sql<number>`sum(${radarEntries.score} >= 80)`,
          })
          .from(radarItems)
          .innerJoin(radarEntries, eq(radarItems.id, radarEntries.radarItemId))
          .groupBy(radarItems.id)
          .all();
        const totals = { pruned:0, updated: 0, highBefore: 0, highAfter: 0 };
        for (const { item, entries, high } of rows) {
          const venue = item.venueId ? venues.get(item.venueId) : undefined;
          const candidate = {
            uniqueKey: item.uniqueKey,
            title: item.title,
            abstract: item.abstract ?? undefined,
            authors: item.authors,
            externalUrl: item.externalUrl,
            venueId: venue?.id,
            venueAbbr: venue?.abbr,
            venueFullName: item.venueFullName,
            rawSource: "radar",
          };
          const matches = coarseFilter(candidate, directions)?.matches ?? [];
          const score = matches[0]?.strength ?? 0;
          const directionIds = matches.map((m) => m.direction.id);
          if (item.status==="new" && score<45 && venue) {
            totals.pruned+=tx.delete(radarEntries).where(and(eq(radarEntries.stream,"backfill"),eq(radarEntries.radarItemId,item.id))).run().changes;
          }
          tx.update(radarEntries)
            .set({ score, directionIds })
            .where(
              and(
                inArray(radarEntries.stream, ["latest", "backfill"]),
                eq(radarEntries.radarItemId, item.id),
              ),
            )
            .run();
          tx.update(radarItems)
            .set({ aiScore: score, matchedDirectionIds: directionIds })
            .where(eq(radarItems.id, item.id))
            .run();
          totals.updated += entries;
          totals.highBefore += high;
          if (score >= 80) totals.highAfter += entries;
        }
        const saved = tx.select({paper:papers,linked:radarItems.matchedDirectionIds})
          .from(papers).leftJoin(radarItems,eq(papers.radarItemId,radarItems.id))
          .where(sql`json_array_length(${papers.directionIds})=0`).all();
        for(const {paper,linked} of saved){
          const ids=linked?.length ? linked : coarseFilter({
            title:paper.title,abstract:paper.abstract??undefined,uniqueKey:paper.uniqueKey,
            externalUrl:paper.externalUrl,authors:paper.authors,rawSource:"library",
          },directions)?.matches.map(m=>m.direction.id);
          if(ids?.length)tx.update(papers).set({directionIds:ids}).where(eq(papers.id,paper.id)).run();
        }
        totals.updated-=totals.pruned;
        return totals;
      },
      { behavior: "immediate" },
    ),
  );
}
