import { eq, sql } from "drizzle-orm";
import { respond } from "@/server/http";
import { backfillStatus } from "@/shared";
import { backfillJobs } from "@/server/pipeline/job-runner";
import { radarEntries, radarItems } from "@/server/db/schema";

export function GET() {
  return respond(backfillStatus, (repo) => {
    const year = sql`substr(${radarEntries.publicationDate},1,4)`;
    const { total, classics, ...byYear } = repo.db
      .select({
        total: sql<number>`count(*)`,
        classics: sql<number>`count(*) filter(where ${radarEntries.classic})`,
        "2026": sql<number>`count(*) filter(where ${year}='2026')`,
        "2025": sql<number>`count(*) filter(where ${year}='2025')`,
        "2024": sql<number>`count(*) filter(where ${year}='2024')`,
        pre2024: sql<number>`count(*) filter(where ${year}<'2024')`,
      })
      .from(radarEntries)
      .where(eq(radarEntries.stream, "backfill"))
      .get()!;

    const yearHistogram: Record<string, number> = {};
    for (let y = 2015; y <= 2026; y++) {
      yearHistogram[String(y)] = 0;
    }
    const byDirection: Record<string, number> = {};
    const venueIds = new Set<string>();

    const rows = repo.db
      .select({
        publicationDate: radarEntries.publicationDate,
        directionIds: radarEntries.directionIds,
        venueId: radarItems.venueId,
      })
      .from(radarEntries)
      .innerJoin(radarItems, eq(radarEntries.radarItemId, radarItems.id))
      .where(eq(radarEntries.stream, "backfill"))
      .all();

    for (const row of rows) {
      const y = row.publicationDate?.slice(0, 4);
      if (y && /^\d{4}$/.test(y)) {
        yearHistogram[y] = (yearHistogram[y] ?? 0) + 1;
      }
      for (const dirId of row.directionIds) {
        byDirection[dirId] = (byDirection[dirId] ?? 0) + 1;
      }
      if (row.venueId) venueIds.add(row.venueId);
    }

    return {
      total,
      classics,
      byYear,
      yearHistogram,
      byDirection,
      byVenueCount: venueIds.size,
      ...backfillJobs(repo),
    };
  });
}
