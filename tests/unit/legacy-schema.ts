import type Database from "better-sqlite3";

// Reproduce the last pre-work schema, including the 11-row journal shared
// by 0.9 and 0.10. Their desk tables distinguish the two desktop generations.
export function beforeWork(db: Database.Database) {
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
