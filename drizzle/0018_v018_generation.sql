CREATE TABLE IF NOT EXISTS interest_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  learning_paused INTEGER NOT NULL DEFAULT 0 CHECK (learning_paused IN (0, 1)),
  paused_at INTEGER,
  resumed_at INTEGER,
  learning_epoch INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT OR IGNORE INTO interest_settings (id, learning_paused, paused_at, resumed_at, learning_epoch, updated_at)
VALUES (1, 0, NULL, NULL, 1, '1970-01-01T00:00:00.000Z');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS interest_signals (
  id TEXT PRIMARY KEY NOT NULL,
  dedupe_key TEXT NOT NULL,
  paper_id TEXT REFERENCES papers(id) ON DELETE CASCADE,
  radar_item_id TEXT REFERENCES radar_items(id) ON DELETE CASCADE,
  subject_title TEXT NOT NULL DEFAULT '',
  signal_kind TEXT NOT NULL,
  strength TEXT NOT NULL CHECK (strength IN ('explicit', 'weak')),
  polarity INTEGER NOT NULL CHECK (polarity IN (-1, 1)),
  facet TEXT NOT NULL,
  concept_key TEXT NOT NULL DEFAULT '',
  concept_label TEXT NOT NULL DEFAULT '',
  direction_ids_json TEXT NOT NULL DEFAULT '[]',
  venue_id TEXT,
  attachment_token TEXT,
  page INTEGER,
  anchor_id TEXT,
  anchor_kind TEXT,
  source_surface TEXT NOT NULL DEFAULT 'triage',
  base_weight REAL NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 1,
  occurred_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS interest_signals_dedupe
  ON interest_signals (dedupe_key) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS interest_signals_paper
  ON interest_signals (paper_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS interest_signals_radar
  ON interest_signals (radar_item_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS interest_signals_facet_concept
  ON interest_signals (facet, concept_key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS interest_signals_anchor
  ON interest_signals (anchor_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS interest_signals_occurred
  ON interest_signals (occurred_at DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS interest_overrides (
  id TEXT PRIMARY KEY NOT NULL,
  facet TEXT NOT NULL,
  concept_key TEXT NOT NULL DEFAULT '',
  concept_label TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL CHECK (action IN ('pin', 'boost', 'weaken', 'mute')),
  weight_delta REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS interest_overrides_unique
  ON interest_overrides (facet, concept_key) WHERE deleted_at IS NULL;
--> statement-breakpoint
-- Purge attachment-bound derived signals whenever a paper PDF changes version
-- or digest (including A -> B -> A replacement, since pdfVersion increments).
CREATE TRIGGER IF NOT EXISTS interest_pdf_changed
AFTER UPDATE OF metadata_json, pdf_path ON papers
WHEN NEW.pdf_path IS NOT OLD.pdf_path
  OR (CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json, '$.pdfSha256') END)
     IS NOT (CASE WHEN json_valid(OLD.metadata_json) THEN json_extract(OLD.metadata_json, '$.pdfSha256') END)
  OR (CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json, '$.pdfVersion') END)
     IS NOT (CASE WHEN json_valid(OLD.metadata_json) THEN json_extract(OLD.metadata_json, '$.pdfVersion') END)
BEGIN
  DELETE FROM interest_signals
  WHERE paper_id = OLD.id
    AND attachment_token IS NOT NULL
    AND (
      NEW.pdf_path IS NULL
      OR attachment_token IS NOT (
        NEW.id || ':' ||
        coalesce(CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json, '$.pdfVersion') END, 0) || ':' ||
        coalesce(CASE WHEN json_valid(NEW.metadata_json) THEN json_extract(NEW.metadata_json, '$.pdfSha256') END, NEW.pdf_path)
      )
    );
END;
--> statement-breakpoint
-- Purge highlight/clip derived signals when the source highlight is deleted.
CREATE TRIGGER IF NOT EXISTS interest_highlight_deleted
AFTER DELETE ON highlights
BEGIN
  DELETE FROM interest_signals
  WHERE paper_id = OLD.paper_id AND anchor_id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS interest_desk_removed
AFTER UPDATE OF removed ON desk_entries
WHEN NEW.removed = 1 AND OLD.removed = 0
BEGIN
  DELETE FROM interest_signals
  WHERE signal_kind = 'desk_collect' AND anchor_id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS interest_desk_deleted
AFTER DELETE ON desk_entries
BEGIN
  DELETE FROM interest_signals
  WHERE signal_kind = 'desk_collect' AND anchor_id = OLD.id;
END;
--> statement-breakpoint
-- Publish a new generation only when migrating a verified, private copy.
-- Keep the marker constrained so an older engine cannot adopt this database.
DROP TABLE engine_generation;
--> statement-breakpoint
CREATE TABLE engine_generation (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation TEXT NOT NULL CHECK(generation='v0.18')
);
--> statement-breakpoint
INSERT INTO engine_generation VALUES(1,'v0.18');
