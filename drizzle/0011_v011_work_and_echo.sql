CREATE TABLE engine_generation (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation TEXT NOT NULL CHECK(generation='v0.11')
);
--> statement-breakpoint
INSERT INTO engine_generation VALUES(1,'v0.11');
--> statement-breakpoint
CREATE TABLE work_items (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  receipt_json TEXT,
  library_scope TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','running','needs_you','partial','delivered','cancelled','failed')),
  plan_rev INTEGER NOT NULL DEFAULT 1,
  artifact_id TEXT REFERENCES research_artifacts(id) ON DELETE SET NULL,
  route_digest TEXT,
  error_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX work_state ON work_items(state,updated_at);
--> statement-breakpoint
CREATE TABLE work_steps (
  item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  state TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  lease_epoch INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  input_digest TEXT,
  output_json TEXT,
  summary TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(item_id, step_key),
  UNIQUE(item_id, position)
);
--> statement-breakpoint
CREATE INDEX work_recovery ON work_steps(state,lease_until);
--> statement-breakpoint
CREATE TABLE work_gates (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  state TEXT NOT NULL,
  view_json TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  FOREIGN KEY(item_id,step_key) REFERENCES work_steps(item_id,step_key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_open_gate ON work_gates(item_id, step_key) WHERE state='open';
--> statement-breakpoint
CREATE TABLE work_receipts (
  request_id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  gate_id TEXT NOT NULL REFERENCES work_gates(id),
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE work_usage (
  item_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL,
  state TEXT NOT NULL,
  tokens INTEGER NOT NULL CHECK(tokens>=0),
  PRIMARY KEY(item_id,step_key,lease_epoch),
  FOREIGN KEY(item_id,step_key) REFERENCES work_steps(item_id,step_key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE work_holds (
  kind TEXT NOT NULL,
  object_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY(kind,object_id)
);
--> statement-breakpoint
CREATE TABLE work_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT REFERENCES work_items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  object_id TEXT,
  object_rev TEXT,
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX work_item_events ON work_events(item_id,seq);
--> statement-breakpoint
CREATE INDEX work_source_events ON work_events(seq) WHERE item_id IS NULL;
--> statement-breakpoint
CREATE TABLE artifact_editions (
  series_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  edition INTEGER NOT NULL,
  artifact_id TEXT UNIQUE NOT NULL REFERENCES research_artifacts(id) ON DELETE CASCADE,
  input_digest TEXT NOT NULL,
  PRIMARY KEY(series_id,edition)
);
--> statement-breakpoint
CREATE TABLE artifact_evidence (
  artifact_id TEXT NOT NULL REFERENCES research_artifacts(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  paper_id TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  source_json TEXT NOT NULL,
  PRIMARY KEY(artifact_id,ordinal)
);
--> statement-breakpoint
CREATE TABLE watch_bindings (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  scope_digest TEXT NOT NULL,
  schedule TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  paused_reason TEXT,
  cursor INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT NOT NULL,
  delta_json TEXT NOT NULL,
  UNIQUE(source_type,source_id)
);
--> statement-breakpoint
CREATE TABLE watch_members (
  watch_id TEXT NOT NULL REFERENCES watch_bindings(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  pdf_digest TEXT,
  review_digest TEXT,
  pending_digest TEXT,
  pending_pdf_digest TEXT,
  pending_review_digest TEXT,
  PRIMARY KEY(watch_id,subject_id)
);
--> statement-breakpoint
CREATE INDEX pending_by_watch ON watch_members(watch_id) WHERE pending_digest IS NOT NULL;
--> statement-breakpoint
-- The original collection bootstrap also runs on older journal layouts.
-- Define its tables before registering the transaction-local change triggers.
CREATE TABLE IF NOT EXISTS paper_collections (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS paper_collection_items (
  collection_id TEXT NOT NULL REFERENCES paper_collections(id) ON DELETE CASCADE,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id,paper_id)
);
--> statement-breakpoint
CREATE TRIGGER watch_paper_insert AFTER INSERT ON papers
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('paper.added',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_paper_update AFTER UPDATE OF title,authors_json,published_at,abstract,doi,arxiv_id,
  direction_ids_json,metadata_json,pdf_status,pdf_path,read_status,importance,brief_md,radar_item_id ON papers
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES(CASE
    WHEN NEW.pdf_status='ready' AND (OLD.pdf_status IS NOT 'ready' OR NEW.pdf_path IS NOT OLD.pdf_path) THEN 'paper.pdf_ready'
    WHEN NEW.title IS NOT OLD.title OR NEW.authors_json IS NOT OLD.authors_json OR
      NEW.abstract IS NOT OLD.abstract OR NEW.published_at IS NOT OLD.published_at THEN 'paper.field_accepted'
    WHEN json_valid(NEW.metadata_json) AND json_valid(OLD.metadata_json)
      AND json_extract(NEW.metadata_json,'$.sourceReview.fields') IS NOT
          json_extract(OLD.metadata_json,'$.sourceReview.fields') THEN 'paper.review'
    ELSE 'paper.changed' END,NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_paper_delete AFTER DELETE ON papers
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('paper.removed',OLD.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_collection_insert AFTER INSERT ON paper_collection_items
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('paper.collection',NEW.paper_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_collection_delete AFTER DELETE ON paper_collection_items
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('paper.collection',OLD.paper_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_radar_insert AFTER INSERT ON radar_items
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('radar.added',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_radar_update AFTER UPDATE OF matched_direction_ids_json,triage_status,title ON radar_items
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('radar.changed',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
--> statement-breakpoint
CREATE TRIGGER watch_radar_delete AFTER DELETE ON radar_items
WHEN EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))
BEGIN
  INSERT INTO work_events(kind,object_id,created_at)
  VALUES('radar.removed',OLD.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
