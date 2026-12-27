-- The previous marker is constrained to 'v0.11'. Only a verified, private
-- upgrade copy can replace it. A direct open never migrates a prior app.db.
DROP TABLE engine_generation;
--> statement-breakpoint
CREATE TABLE engine_generation (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation TEXT NOT NULL CHECK(generation='v0.12')
);
--> statement-breakpoint
INSERT INTO engine_generation VALUES(1,'v0.12');
--> statement-breakpoint
CREATE TABLE figure_clip_meta (
  highlight_id TEXT PRIMARY KEY NOT NULL REFERENCES highlights(id) ON DELETE CASCADE,
  clip_type TEXT NOT NULL DEFAULT 'other' CHECK(clip_type IN ('architecture','chart','table','formula','other')),
  caption_zh TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) AND json_type(tags_json)='array' AND json_array_length(tags_json)<=5),
  caption_status TEXT NOT NULL DEFAULT 'pending' CHECK(caption_status IN ('pending','ready','manual','failed')),
  width INTEGER,
  height INTEGER,
  byte_size INTEGER,
  mime_type TEXT NOT NULL DEFAULT 'image/png' CHECK(mime_type IN ('image/png','image/webp')),
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
-- Older versions bootstrapped the desk outside the journal. A fresh DB
-- and a pre-desk copy both need its original shape before adding the FK.
CREATE TABLE IF NOT EXISTS desk_entries (
  id TEXT PRIMARY KEY,
  paper_id TEXT REFERENCES papers(id) ON DELETE CASCADE,
  radar_id TEXT REFERENCES radar_items(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  anchor_json TEXT,
  changed INTEGER NOT NULL DEFAULT 0,
  CHECK ((paper_id IS NULL) <> (radar_id IS NULL))
);
--> statement-breakpoint
ALTER TABLE desk_entries ADD COLUMN clip_id TEXT REFERENCES highlights(id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE TABLE desk_board_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL CHECK(revision>=0),
  mode TEXT NOT NULL CHECK(mode IN ('list','board')),
  viewport_json TEXT NOT NULL CHECK(json_valid(viewport_json) AND json_type(viewport_json)='object'),
  nodes_json TEXT NOT NULL CHECK(json_valid(nodes_json) AND json_type(nodes_json)='array'),
  groups_json TEXT NOT NULL CHECK(json_valid(groups_json) AND json_type(groups_json)='array'),
  edges_json TEXT NOT NULL CHECK(json_valid(edges_json) AND json_type(edges_json)='array'),
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE desk_board_ops (
  request_id TEXT PRIMARY KEY NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('auto_cluster','draft_outline')),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  created_at TEXT NOT NULL
);
