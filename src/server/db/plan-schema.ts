import type Database from "better-sqlite3";

// Additive pilot under the same post-journal writer lock as prepareDesk.
// No journal ordinal until the v0.15 journals and generation are reconciled.
export function prepareReadingPlans(db: Database.Database) {
  if (!db.inTransaction) throw Error("PLAN_MIGRATION_LOCK_REQUIRED");
  db.exec(`
 CREATE TABLE IF NOT EXISTS reading_plans_v2 (
   scope TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0),
   phase TEXT NOT NULL CHECK(phase IN ('open','delivered','cancelled')),
   payload TEXT NOT NULL CHECK(json_valid(payload)), digest TEXT NOT NULL,
   PRIMARY KEY(scope,id)
 );
 CREATE TABLE IF NOT EXISTS reading_plan_requests_v2 (
   scope TEXT NOT NULL, request_id TEXT NOT NULL, plan_id TEXT NOT NULL,
   seq INTEGER NOT NULL, digest TEXT NOT NULL, kind TEXT NOT NULL,
   PRIMARY KEY(scope,request_id),
   UNIQUE(scope,plan_id,seq),
   FOREIGN KEY(scope,plan_id) REFERENCES reading_plans_v2(scope,id)
 );
 CREATE TABLE IF NOT EXISTS reading_plan_receipts_v2 (
   scope TEXT NOT NULL, plan_id TEXT NOT NULL, receipt_id TEXT NOT NULL,
   request_id TEXT NOT NULL, rows_digest TEXT NOT NULL, undone_by TEXT, created_at TEXT NOT NULL, undone_at TEXT,
   PRIMARY KEY(scope,plan_id), UNIQUE(scope,receipt_id),
   FOREIGN KEY(scope,plan_id) REFERENCES reading_plans_v2(scope,id)
 );
 -- Retain the original task identity after a manual delete or undo.
 CREATE TABLE IF NOT EXISTS reading_plan_rows_v2 (
   scope TEXT NOT NULL, receipt_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 4),
   row_id TEXT NOT NULL, paper_id TEXT NOT NULL, task_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('create','reuse')),
   task_revision INTEGER NOT NULL, stamp TEXT NOT NULL,
   outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('pending','removed','changed','done','missing','reused')),
   PRIMARY KEY(scope,receipt_id,row_id), UNIQUE(scope,receipt_id,ordinal), UNIQUE(scope,receipt_id,task_id),
   FOREIGN KEY(scope,receipt_id) REFERENCES reading_plan_receipts_v2(scope,receipt_id)
 );`);
}
