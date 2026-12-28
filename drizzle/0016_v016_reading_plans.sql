CREATE TABLE IF NOT EXISTS reading_plans_v2 (
  scope TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq>0),
  phase TEXT NOT NULL CHECK(phase IN ('open','delivered','cancelled')),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  digest TEXT NOT NULL,
  PRIMARY KEY(scope,id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS reading_plan_requests_v2 (
  scope TEXT NOT NULL,
  request_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY(scope,request_id),
  UNIQUE(scope,plan_id,seq),
  FOREIGN KEY(scope,plan_id) REFERENCES reading_plans_v2(scope,id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS reading_plan_receipts_v2 (
  scope TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  rows_digest TEXT NOT NULL,
  undone_by TEXT,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  PRIMARY KEY(scope,plan_id),
  UNIQUE(scope,receipt_id),
  FOREIGN KEY(scope,plan_id) REFERENCES reading_plans_v2(scope,id)
);
--> statement-breakpoint
-- Retain the original task identity after a manual delete or undo.
CREATE TABLE IF NOT EXISTS reading_plan_rows_v2 (
  scope TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 4),
  row_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('create','reuse')),
  task_revision INTEGER NOT NULL,
  stamp TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('pending','removed','changed','done','missing','reused')),
  PRIMARY KEY(scope,receipt_id,row_id),
  UNIQUE(scope,receipt_id,ordinal),
  UNIQUE(scope,receipt_id,task_id),
  FOREIGN KEY(scope,receipt_id) REFERENCES reading_plan_receipts_v2(scope,receipt_id)
);
--> statement-breakpoint
-- Publish a new generation only when migrating a verified, private copy.
-- Keep the marker constrained so an older engine cannot adopt this database.
DROP TABLE engine_generation;
--> statement-breakpoint
CREATE TABLE engine_generation (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation TEXT NOT NULL CHECK(generation='v0.16')
);
--> statement-breakpoint
INSERT INTO engine_generation VALUES(1,'v0.16');
