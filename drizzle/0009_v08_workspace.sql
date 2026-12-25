ALTER TABLE workspace_state ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 1 CHECK(onboarding_completed IN (0,1));
--> statement-breakpoint
ALTER TABLE research_tasks ADD COLUMN radar_item_id TEXT REFERENCES radar_items(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE research_tasks ADD COLUMN source_url TEXT;
--> statement-breakpoint
CREATE TABLE paper_qa_turns (
  id TEXT PRIMARY KEY NOT NULL,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  selected_text TEXT,
  selected_page INTEGER,
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX qa_by_paper ON paper_qa_turns(paper_id,created_at);
