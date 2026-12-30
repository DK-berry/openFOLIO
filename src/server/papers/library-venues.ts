import { sql } from "drizzle-orm";
import type { Paper } from "@/shared";
import { storedVenueLabel } from "@/shared/venue-badge";
import type { Repository } from "@/server/db";
import { radarItems } from "@/server/db/schema";

// Some saved papers only retain a link to the radar row. Project missing
// venue labels in one read without rewriting old records or matching by title.
export function withLibraryVenues(repo: Repository, rows: Paper[]) {
  const missing = rows.filter((paper) => paper.radarItemId && !storedVenueLabel(paper.metadata));
  if (!missing.length) return rows;
  const ids = missing.map((paper) => paper.radarItemId);
  const linked = repo.db
    .select({ id: radarItems.id, name: radarItems.venueFullName })
    .from(radarItems)
    .where(sql`${radarItems.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`)
    .all();
  const names = new Map(linked.map((item) => [item.id, item.name?.trim()]));
  return rows.map((paper) => {
    const venueName = paper.radarItemId && names.get(paper.radarItemId);
    return venueName && !storedVenueLabel(paper.metadata)
      ? { ...paper, metadata: { ...paper.metadata, venueName } }
      : paper;
  });
}
