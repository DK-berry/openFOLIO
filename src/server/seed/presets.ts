import { eq } from "drizzle-orm";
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
import { scholar } from "@/shared/v3";
import { repository, type Repository } from "../db";
import { scholars } from "../db/schema";
import { seedPresetData as seedWorkspace } from "../db/seed";

const preset = scholar
  .omit({
    id: true,
    followedAt: true,
    lastSyncedAt: true,
    createdAt: true,
    updatedAt: true,
  })
  .strip();

export function seedScholars(repo: Repository) {
  return repo.db.transaction(
    (tx) => {
      const summary = { created: 0, updated: 0, skipped: 0 };
      const now = new Date().toISOString();
      for (const row of presets.scholars) {
        const data = preset.parse(row);
        const match = eq(scholars.openAlexId, data.openAlexId);
        const existing = tx.select().from(scholars).where(match).get();
        if (!existing) {
          tx.insert(scholars)
            .values({ ...data, followedAt: row.defaultFollowed ? now : null })
            .run();
          summary.created++;
        } else if (
          existing.displayNameZh !== data.displayNameZh ||
          existing.group !== data.group
        ) {
          // Preserve live metrics and user choices when a discovered author joins the presets.
          tx.update(scholars)
            .set({ displayNameZh: data.displayNameZh, group: data.group })
            .where(match)
            .run();
          summary.updated++;
        } else summary.skipped++;
      }
      return summary;
    },
    { behavior: "immediate" },
  );
}

export function seedPresetData(repo: Repository = repository()) {
  return { ...seedWorkspace(repo), scholars: seedScholars(repo) };
}
