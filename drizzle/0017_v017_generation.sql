-- Leave legacy feedback unbound. Direction names alone cannot establish identity.
CREATE TABLE memory_feedback_directions (
  feedback_id TEXT PRIMARY KEY REFERENCES memory_feedback(id) ON DELETE CASCADE,
  direction_id TEXT NOT NULL REFERENCES directions(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE memory_suggestion_directions (
  suggestion_id TEXT PRIMARY KEY REFERENCES research_memory_suggestions(id) ON DELETE CASCADE,
  direction_id TEXT NOT NULL REFERENCES directions(id) ON DELETE CASCADE
);
--> statement-breakpoint
-- Publish a new generation only when migrating a verified, private copy.
-- Keep the marker constrained so an older engine cannot adopt this database.
DROP TABLE engine_generation;
--> statement-breakpoint
CREATE TABLE engine_generation (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation TEXT NOT NULL CHECK(generation='v0.17')
);
--> statement-breakpoint
INSERT INTO engine_generation VALUES(1,'v0.17');
