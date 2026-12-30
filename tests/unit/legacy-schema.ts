import type Database from "better-sqlite3";

function dropInterests(db: Database.Database) {
  db.exec(`
    DROP TRIGGER IF EXISTS interest_desk_removed;
    DROP TRIGGER IF EXISTS interest_desk_deleted;
    DROP TRIGGER IF EXISTS interest_pdf_changed;
    DROP TRIGGER IF EXISTS interest_highlight_deleted;
    DROP TABLE IF EXISTS interest_signals;
    DROP TABLE IF EXISTS interest_overrides;
    DROP TABLE IF EXISTS interest_settings;
  `);
}

export function beforeV019(db: Database.Database) {
  db.exec(`
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.18')
    );
    INSERT INTO engine_generation VALUES(1,'v0.18');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490018000;
  `);
}

export function beforeV018(db: Database.Database) {
  dropInterests(db);
  db.exec(`
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.17')
    );
    INSERT INTO engine_generation VALUES(1,'v0.17');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490017000;
  `);
}

function dropFeedbackBindings(db: Database.Database) {
  dropInterests(db);
  db.exec(`
    DROP TABLE IF EXISTS memory_suggestion_directions;
    DROP TABLE IF EXISTS memory_feedback_directions;
  `);
}

export function beforeV017(db: Database.Database) {
  dropFeedbackBindings(db);
  db.exec(`
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.16')
    );
    INSERT INTO engine_generation VALUES(1,'v0.16');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490016000;
  `);
}

function dropReadingPlans(db: Database.Database) {
  dropFeedbackBindings(db);
  db.exec(`
    DROP TABLE IF EXISTS reading_plan_rows_v2;
    DROP TABLE IF EXISTS reading_plan_receipts_v2;
    DROP TABLE IF EXISTS reading_plan_requests_v2;
    DROP TABLE IF EXISTS reading_plans_v2;
  `);
}

// Reverse the 0.16 reading-plan tables and generation marker.
export function beforeV016(db: Database.Database) {
  dropReadingPlans(db);
  db.exec(`
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.15')
    );
    INSERT INTO engine_generation VALUES(1,'v0.15');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490015000;
  `);
}

// Reverse the 0.15 generation marker only. v0.15 adds no business-table DDL.
export function beforeV015(db: Database.Database) {
  dropReadingPlans(db);
  db.exec(`
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.14')
    );
    INSERT INTO engine_generation VALUES(1,'v0.14');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490014000;
  `);
}

// Reverse the generation marker only. Locale is independent of library data.
export function beforeLocale(db: Database.Database) {
  dropReadingPlans(db);
  db.exec(`
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.13')
    );
    INSERT INTO engine_generation VALUES(1,'v0.13');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490013000;
  `);
}

// Restore the last spatial release in disposable fixtures.
export function beforePlatform(db: Database.Database) {
  dropReadingPlans(db);
  db.exec(`
    DROP TABLE IF EXISTS platform_due;
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.12')
    );
    INSERT INTO engine_generation VALUES(1,'v0.12');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490012000;
  `);
}

// Reverse only the 0.12 additive schema in disposable test fixtures.
export function beforeBoard(db: Database.Database) {
  dropReadingPlans(db);
  db.exec(`
    DROP TABLE desk_board_ops;
    DROP TABLE desk_board_state;
    DROP TABLE figure_clip_meta;
    ALTER TABLE desk_entries DROP COLUMN clip_id;
    DROP TABLE IF EXISTS platform_due;
    DROP TABLE engine_generation;
    CREATE TABLE engine_generation (
      id INTEGER PRIMARY KEY CHECK(id=1),
      generation TEXT NOT NULL CHECK(generation='v0.11')
    );
    INSERT INTO engine_generation VALUES(1,'v0.11');
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490011000;
  `);
}

// Reproduce the last pre-work schema, including the 11-row journal shared
// by 0.9 and 0.10. Their desk tables distinguish the two desktop generations.
export function beforeWork(db: Database.Database) {
  beforeBoard(db);
  const triggers = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'watch_*'",
    )
    .pluck()
    .all();
  for (const name of triggers) db.exec('DROP TRIGGER "' + name + '"');
  db.exec(`
    DROP TABLE IF EXISTS watch_members;
    DROP TABLE IF EXISTS watch_bindings;
    DROP TABLE IF EXISTS artifact_evidence;
    DROP TABLE IF EXISTS artifact_editions;
    DROP TABLE IF EXISTS work_events;
    DROP TABLE IF EXISTS work_holds;
    DROP TABLE IF EXISTS work_usage;
    DROP TABLE IF EXISTS work_receipts;
    DROP TABLE IF EXISTS work_gates;
    DROP TABLE IF EXISTS work_steps;
    DROP TABLE IF EXISTS work_items;
    DROP TABLE IF EXISTS engine_generation;
    DELETE FROM __drizzle_migrations WHERE created_at > 1797490010000;
  `);
}
