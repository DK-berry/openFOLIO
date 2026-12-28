import type { Repository } from "../db";
import { seedPresetData } from "../db/seed";
export function bootstrapWorkspace(repo: Repository) {
  const db = repo.client;
  return db
    .transaction(() => {
      if (db.prepare("SELECT 1 FROM workspace_state").get()) return false;
      // Profile-only and conversation-only workspaces also belong to the user.
      const empty = !db
        .prepare(`SELECT 1 FROM venues
    UNION ALL SELECT 1 FROM directions UNION ALL SELECT 1 FROM papers
    UNION ALL SELECT 1 FROM radar_items UNION ALL SELECT 1 FROM jobs
    UNION ALL SELECT 1 FROM scholars UNION ALL SELECT 1 FROM deleted_scholars
    UNION ALL SELECT 1 FROM paper_collections UNION ALL SELECT 1 FROM conference_deadlines
    UNION ALL SELECT 1 FROM news_items UNION ALL SELECT 1 FROM steward_messages
    UNION ALL SELECT 1 FROM research_tasks UNION ALL SELECT 1 FROM research_memories
    UNION ALL SELECT 1 FROM research_profile WHERE markdown!='' OR EXISTS (
      SELECT 1 FROM json_each(details_json) WHERE type!='array' OR json_array_length(value)>0
    ) LIMIT 1`)
        .get();
      db.prepare(
        "INSERT INTO workspace_state(id,origin,seed_version,discovery_mode,onboarding_completed) VALUES(1,?,2,?,?)",
      ).run(empty ? "new" : "existing", empty ? "balanced" : "personal", empty ? 0 : 1);
      if (!empty) return false;
      seedPresetData(repo);
      db.exec(
        "INSERT INTO venue_catalog_links(venue_id,catalog_id,catalog_version,origin) SELECT id,abbr,2,'starter' FROM venues",
      );
      return true;
    })
    .immediate();
}

export function isPersonalDiscovery(repo: Repository) {
  return repo.client.prepare("SELECT discovery_mode FROM workspace_state WHERE id=1")
    .pluck().get() === "personal";
}

export function workspaceStatus(repo: Repository) {
  const db = repo.client;
  const totalPapersCount = db
    .prepare("SELECT count(*) FROM papers")
    .pluck()
    .get() as number;
  const flag = db
    .prepare("SELECT onboarding_completed FROM workspace_state WHERE id=1")
    .pluck()
    .get();
  return {
    onboardingCompleted: flag == null ? totalPapersCount > 0 : Boolean(flag),
    totalPapersCount,
  };
}
