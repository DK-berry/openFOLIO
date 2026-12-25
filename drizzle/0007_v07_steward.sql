CREATE TABLE IF NOT EXISTS steward_turns (
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  result_json TEXT,
  PRIMARY KEY(conversation_id,turn_id)
);
--> statement-breakpoint
CREATE TABLE steward_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  route_json TEXT,
  plan_json TEXT,
  next_seq INTEGER NOT NULL DEFAULT 0,
  lease_epoch INTEGER DEFAULT 0,
  cancel_requested_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(conversation_id,turn_id)
);
--> statement-breakpoint
CREATE TABLE steward_steps (
  run_id TEXT REFERENCES steward_runs(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  status TEXT NOT NULL,
  public_summary_json TEXT,
  elapsed_ms INTEGER,
  PRIMARY KEY(run_id,call_id)
);
--> statement-breakpoint
CREATE TABLE steward_events (
  run_id TEXT REFERENCES steward_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(run_id,seq)
);
--> statement-breakpoint
CREATE TABLE action_grants (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES steward_runs(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  spec_hash TEXT NOT NULL,
  scope TEXT NOT NULL,
  preview_zh TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  decision TEXT
);
--> statement-breakpoint
CREATE TABLE tool_effects (
  effect_key TEXT PRIMARY KEY,
  run_id TEXT REFERENCES steward_runs(id) ON DELETE CASCADE,
  call_id TEXT,
  state TEXT NOT NULL,
  receipt_json TEXT,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE research_memories (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 300),
  source TEXT NOT NULL,
  source_detail TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER DEFAULT 1,
  deleted_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX memory_content ON research_memories(category,content COLLATE NOCASE) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE memory_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  auto_learn INTEGER NOT NULL DEFAULT 0,
  revision INTEGER DEFAULT 0
);
--> statement-breakpoint
INSERT INTO memory_settings(id) VALUES(1);
--> statement-breakpoint
CREATE TABLE research_memory_suggestions (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  accepted_memory_id TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX pending_content ON research_memory_suggestions(category,content) WHERE status='pending';
--> statement-breakpoint
CREATE TABLE memory_feedback (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  available_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX feedback_available ON memory_feedback(available_at);
--> statement-breakpoint
CREATE TABLE memory_cooldowns (
  category TEXT,
  content TEXT,
  until_at INTEGER,
  PRIMARY KEY(category,content)
);
--> statement-breakpoint
CREATE TABLE research_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES steward_runs(id) ON DELETE SET NULL,
  call_id TEXT,
  automation_run_id TEXT UNIQUE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  markdown TEXT NOT NULL,
  paper_ids_json TEXT NOT NULL,
  structured_json TEXT,
  provenance_json TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(run_id,call_id)
);
--> statement-breakpoint
CREATE INDEX artifact_list ON research_artifacts(pinned,created_at,id);
--> statement-breakpoint
CREATE VIEW steward_artifacts AS SELECT * FROM research_artifacts;
--> statement-breakpoint
CREATE TABLE research_artifact_sources (
  artifact_id TEXT REFERENCES research_artifacts(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  paper_id TEXT REFERENCES papers(id) ON DELETE SET NULL,
  page INTEGER,
  revision INTEGER,
  PRIMARY KEY(artifact_id,ordinal)
);
--> statement-breakpoint
CREATE TABLE artifact_note_receipts (
  id TEXT PRIMARY KEY,
  artifact_id TEXT REFERENCES research_artifacts(id) ON DELETE CASCADE,
  paper_id TEXT NOT NULL,
  note_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX pending_action ON action_grants(run_id, expires_at) WHERE consumed_at IS NULL;
--> statement-breakpoint
CREATE INDEX artifacts_by_date ON research_artifacts(pinned DESC, updated_at DESC);
