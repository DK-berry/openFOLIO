CREATE TABLE radar_feed_facts (
  entry_id TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL, stream TEXT NOT NULL,
  day TEXT NOT NULL, publication_date TEXT, score REAL NOT NULL, classic INTEGER NOT NULL,
  direction_ids_json TEXT NOT NULL, scholar_ids_json TEXT NOT NULL, venue_id TEXT,
  published_at TEXT, triage_status TEXT NOT NULL, ai_score REAL, citation_count INTEGER,
  first_author TEXT, effective_date TEXT, fetched_at TEXT, arrival_tag TEXT,
  UNIQUE(stream,id)
);
--> statement-breakpoint
CREATE INDEX feed_rank ON radar_feed_facts(stream,score DESC,publication_date DESC,id);
--> statement-breakpoint
CREATE INDEX feed_date ON radar_feed_facts(stream,effective_date,classic,venue_id);
--> statement-breakpoint
CREATE INDEX feed_venue ON radar_feed_facts(stream,venue_id,effective_date,triage_status,score);
--> statement-breakpoint
CREATE INDEX feed_status ON radar_feed_facts(stream,triage_status,score,ai_score);
--> statement-breakpoint
CREATE INDEX feed_item ON radar_feed_facts(id);
--> statement-breakpoint
CREATE TABLE radar_feed_directions (
  stream TEXT NOT NULL, direction_id TEXT NOT NULL, item_id TEXT NOT NULL,
  PRIMARY KEY(stream,direction_id,item_id)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX feed_direction_item ON radar_feed_directions(stream,item_id);
--> statement-breakpoint
CREATE TABLE radar_search_keys (
  doc INTEGER PRIMARY KEY, entry_id TEXT UNIQUE NOT NULL, dirty INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE INDEX search_pending ON radar_search_keys(dirty) WHERE dirty=1;
--> statement-breakpoint
CREATE TABLE read_model_revision (
  id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, initialized INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO read_model_revision VALUES(1,0,0);
--> statement-breakpoint
CREATE INDEX memory_feedback_subject ON memory_feedback(subject_id);
--> statement-breakpoint
CREATE TABLE memory_suggestion_details (
  id TEXT PRIMARY KEY NOT NULL REFERENCES research_memory_suggestions(id) ON DELETE CASCADE,
  scope TEXT NOT NULL, parent_direction TEXT, sample_count INTEGER
);
--> statement-breakpoint
CREATE INDEX coverage_year_venue ON venue_year_coverage(year,venue_id,status,total_scanned,matched_count,last_error);
--> statement-breakpoint
UPDATE research_memories SET revision=1 WHERE revision IS NULL OR revision<1;
