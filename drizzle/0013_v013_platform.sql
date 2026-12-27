-- Publish a new generation only when migrating a verified, private copy.
-- Keep the marker constrained so an older engine cannot adopt this database.
DROP TABLE engine_generation;
--> statement-breakpoint
CREATE TABLE engine_generation (
  id INTEGER PRIMARY KEY CHECK(id=1),
  generation TEXT NOT NULL CHECK(generation='v0.13')
);
--> statement-breakpoint
INSERT INTO engine_generation VALUES(1,'v0.13');
--> statement-breakpoint
CREATE TABLE platform_due (
  name TEXT PRIMARY KEY NOT NULL,
  due_at INTEGER NOT NULL
) WITHOUT ROWID;
