import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

const planTables = [
  "reading_plan_rows_v2",
  "reading_plan_receipts_v2",
  "reading_plan_requests_v2",
  "reading_plans_v2",
] as const;

function clearReadingPlans(db: Database.Database) {
  const has = db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
  );
  for (const table of planTables) {
    if (has.get(table)) db.exec(`DELETE FROM "${table}"`);
  }
}

function suspendWork(db: Database.Database) {
  // Preserve outcomes, usage, evidence, editions and receipts. Pending work
  // cannot inherit authority, a live lease, or an outstanding model call.
  // Reading plan rows are scope-bound and carry verbatim source quotes; never
  // retain orphaned records across exported archives or copied libraries.
  clearReadingPlans(db);
  db.exec(`
    INSERT OR IGNORE INTO work_holds(kind,object_id,reason)
      SELECT 'job',id,'copied' FROM jobs WHERE status IN ('pending','running');
    INSERT OR IGNORE INTO work_holds(kind,object_id,reason)
      SELECT 'item',id,'文库已复制，请在当前文库新建工单' FROM work_items WHERE state IN ('queued','running','needs_you','partial');
    INSERT OR IGNORE INTO work_holds(kind,object_id,reason)
      SELECT 'watch',id,'文库已复制，请重新确认跟进范围' FROM watch_bindings;
    UPDATE work_items SET route_digest=NULL WHERE route_digest IS NOT NULL;
    UPDATE work_steps SET lease_epoch=lease_epoch+1,lease_until=NULL,
      state=CASE WHEN state='running' THEN 'unknown' ELSE state END
      WHERE lease_until IS NOT NULL OR state='running';
    UPDATE work_steps SET output_json=NULL WHERE output_json IS NOT NULL;
    UPDATE work_usage SET state='unknown' WHERE state='reserved';
    UPDATE work_gates SET state='cancelled', view_json=json_set(view_json,'$.state','cancelled')
      WHERE state='open';
    UPDATE watch_bindings SET enabled=0, cursor=0, delta_json='{}',
      paused_reason='文库已复制，请重新确认跟进范围';
    DELETE FROM watch_members;
    DELETE FROM work_events WHERE item_id IS NULL;
    UPDATE action_grants SET decision='expired',consumed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE consumed_at IS NULL;
    UPDATE research_automations SET enabled=0, revision=revision+1 WHERE enabled<>0;
    UPDATE automation_runs SET status='interrupted',lease_until=NULL WHERE status='running';
  `);
}

// Only call after validating the copied rows. A normal reboot or a pointer
// rollback must never invalidate the same physical library's open gates.
export function freezeCopiedWork(
  db: Database.Database,
  source?: { kind: "import" | "restore"; runId: string },
) {
  db.transaction(() => {
    const runId = source?.runId ?? randomUUID();
    if (source?.kind !== "import")
      db.prepare(
        "INSERT INTO import_runs(id,status,snapshot_at) VALUES(?,'verified',?)",
      ).run(runId, new Date().toISOString());
    db.exec(`
      INSERT INTO workspace_state(id,origin,seed_version,discovery_mode,jobs_paused,onboarding_completed)
        VALUES(1,'import',2,'personal',1,1)
        ON CONFLICT(id) DO UPDATE SET origin='import',jobs_paused=1;
    `);
    db.prepare(
      "INSERT OR REPLACE INTO import_job_holds SELECT id,?,'review',NULL FROM jobs WHERE status IN ('pending','running')",
    ).run(runId);
    suspendWork(db);
  }).immediate();
}

// An archive is a portable library, not a second running instance. Exclude
// device-only caches and undelivered outbox entries before VACUUM. A legacy
// archive may predate work and is frozen after migration on restore.
export function scrubWorkSnapshot(db: Database.Database) {
  const has = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  if (!has.get("engine_generation")) return;
  db.transaction(() => {
    suspendWork(db);
    db.exec("DELETE FROM v3_cache WHERE key LIKE 'reader:note-library:%'");
  }).immediate();
}
