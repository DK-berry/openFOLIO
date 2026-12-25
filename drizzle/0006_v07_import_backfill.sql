CREATE TABLE workspace_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  origin TEXT NOT NULL,
  seed_version INTEGER NOT NULL,
  discovery_mode TEXT NOT NULL,
  jobs_paused INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE venue_catalog_links (
  venue_id TEXT PRIMARY KEY REFERENCES venues(id) ON DELETE CASCADE,
  catalog_id TEXT NOT NULL,
  catalog_version INTEGER NOT NULL,
  origin TEXT NOT NULL,
  baseline_hash TEXT,
  user_modified_at TEXT
);
--> statement-breakpoint
CREATE TABLE import_runs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  snapshot_at TEXT NOT NULL,
  source_schema_id TEXT,
  target_schema_id TEXT,
  previous_library TEXT,
  manifest_hash TEXT,
  counts_json TEXT,
  verified_at TEXT,
  activated_at TEXT,
  error_code TEXT
);
--> statement-breakpoint
CREATE TABLE import_job_holds (
  job_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  reviewed_at TEXT
);
--> statement-breakpoint
CREATE TABLE backfill_slices (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  venue_id TEXT,
  direction_id TEXT,
  year INTEGER,
  provider TEXT,
  provider_version INTEGER,
  phase TEXT,
  cursor TEXT,
  page_no INTEGER DEFAULT 0,
  remaining INTEGER,
  scanned INTEGER DEFAULT 0,
  matched INTEGER DEFAULT 0,
  status TEXT DEFAULT 'pending',
  covered_through TEXT,
  lease_epoch INTEGER DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY(job_id,seq)
);
--> statement-breakpoint
CREATE TABLE backfill_page_receipts (
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  provider TEXT NOT NULL,
  page_key TEXT NOT NULL,
  rows_seen INTEGER NOT NULL,
  PRIMARY KEY(job_id,seq,provider,page_key),
  FOREIGN KEY(job_id,seq) REFERENCES backfill_slices(job_id,seq) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE paper_reading_positions (
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  pdf_version TEXT NOT NULL,
  page INTEGER NOT NULL CHECK(page>=1),
  offset REAL NOT NULL CHECK(offset BETWEEN 0 AND 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(paper_id,pdf_version)
);
--> statement-breakpoint
CREATE INDEX backfill_slice_coverage ON backfill_slices(venue_id, year, status);
--> statement-breakpoint
CREATE INDEX latest_reading_position ON paper_reading_positions(paper_id, updated_at DESC);
