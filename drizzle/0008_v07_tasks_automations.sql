CREATE TABLE research_tasks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('reading','custom')),
  title TEXT NOT NULL,
  paper_id TEXT REFERENCES papers(id) ON DELETE SET NULL,
  due_date TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  completed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX reading_queue ON research_tasks(paper_id) WHERE kind='reading' AND status='open';
--> statement-breakpoint
CREATE INDEX task_due ON research_tasks(status,due_date);
--> statement-breakpoint
CREATE TABLE deadline_reminder_state (
  edition_id TEXT,
  node_kind TEXT,
  submitted_at TEXT,
  dismissed_at TEXT,
  PRIMARY KEY(edition_id,node_kind)
);
--> statement-breakpoint
CREATE TABLE research_automations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  schedule_json TEXT NOT NULL,
  condition_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  slot_key TEXT NOT NULL,
  trigger TEXT NOT NULL,
  job_id TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  summary TEXT,
  attempts INTEGER DEFAULT 1,
  lease_until INTEGER,
  artifact_id TEXT,
  UNIQUE(rule_id,slot_key)
);
--> statement-breakpoint
CREATE TABLE automation_receipts (
  rule_id TEXT,
  subject_id TEXT,
  event_version TEXT,
  action TEXT,
  PRIMARY KEY(rule_id,subject_id,event_version,action)
);
