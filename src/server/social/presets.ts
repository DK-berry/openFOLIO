import { eq, inArray } from "drizzle-orm";
import type { Repository } from "../db";
import { scholars } from "../db/schema";
import presetContent from "../../../data/presets/scholars.seed.json";
const presets = presetContent as { scholars: Array<{
  openAlexId: string;
  manualFields: ("institution" | "homepageUrl" | "googleScholarUrl" | "orcid")[];
  affiliation: string | null;
  homepageUrl: string | null;
  googleScholarUrl: string | null;
  orcid: string | null;
  defaultFollowed?: boolean;
}> };

// Upgrade by stable ID, never by display name. Preserve prior manual link edits
// (including V4 edits where no per-field provenance was recorded).
export function reconcilePresetScholars(db: Repository["db"]) {
  const lookup = new Map(presets.scholars.map((row) => [row.openAlexId, row]));
  if (!lookup.size) return;
  db.transaction((tx) => {
    const rows = tx
      .select()
      .from(scholars)
      .where(inArray(scholars.openAlexId, [...lookup.keys()]))
      .all();
    for (const row of rows) {
      const seed = lookup.get(row.openAlexId)!;
      if (row.source === "manual") continue;
      const manualFields = [
        ...new Set([...row.manualFields, ...seed.manualFields]),
      ];
      const changes: Partial<typeof scholars.$inferInsert> = {};
      if (!row.manualFields.includes("institution")) {
        changes.affiliation = seed.affiliation;
      }
      if (manualFields.length !== row.manualFields.length)
        changes.manualFields = manualFields;
      if (row.source !== "preset") changes.source = "preset";
      for (const key of ["homepageUrl", "googleScholarUrl", "orcid"] as const) {
        if (!row[key] && seed[key] && !row.manualFields.includes(key))
          changes[key] = seed[key];
      }
      if (Object.keys(changes).length)
        tx.update(scholars).set(changes).where(eq(scholars.id, row.id)).run();
    }
  });
}
