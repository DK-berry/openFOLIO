import type Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { join } from "node:path";
import { requireSafe } from "./storage";

import {
  currentGeneration,
  feedbackTables,
  interestTables,
  readingPlanTables,
  SchemaCapabilityRegistry,
  spatialColumns,
  spatialTables,
  workTables,
} from "./schema-registry";
export { currentGeneration } from "./schema-registry";

function migrationHistory() {
  // Keep both roots explicit so standalone tracing includes the two journals
  // without copying the project tree into the desktop engine.
  return [
    ...readMigrationFiles({
      migrationsFolder: join(process.cwd(), "src/server/db/migrations"),
    }),
    ...readMigrationFiles({ migrationsFolder: join(process.cwd(), "drizzle") }),
  ].map(({ folderMillis, hash }) => ({ created_at: folderMillis, hash }));
}
let expected: ReturnType<typeof migrationHistory> | undefined;

// 0.9 and 0.10 share the same journal. Only a matching current marker, its
// complete schema and the trusted journal permit a direct, writable reopen.
export function generationLedger(db: Database.Database, generation?: string) {
  const ledger = db
    .prepare("SELECT created_at,hash FROM __drizzle_migrations ORDER BY created_at")
    .all() as { created_at: number; hash: string }[];
  const trusted = (expected ??= migrationHistory());
  const schema = SchemaCapabilityRegistry.find(
    (candidate) =>
      candidate.prefix === ledger.length &&
      (!generation || candidate.generation === generation),
  );
  requireSafe(schema);
  requireSafe(
    ledger.every(
      (entry, index) =>
        entry.created_at === trusted[index]?.created_at &&
        /^[a-f0-9]{64}$/i.test(entry.hash) &&
        // These two early migrations shipped with equivalent SQL variants.
        ([1, 4].includes(index) || entry.hash === trusted[index].hash),
    ),
  );
  const has = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  const columns = db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").pluck();
  for (const [table, fields] of Object.entries(schema.required)) {
    requireSafe(has.get(table));
    const names = new Set(columns.all(table));
    requireSafe(fields.split(" ").every((field) => names.has(field)));
  }
  if (!schema.required.platform_due) requireSafe(!has.get("platform_due"));
  if (!schema.required.reading_plans_v2) {
    requireSafe(!readingPlanTables.some((table) => has.get(table)));
  }
  if (!schema.required.memory_feedback_directions) {
    requireSafe(!feedbackTables.some((table) => has.get(table)));
  }
  if (!schema.required.interest_settings) {
    requireSafe(!interestTables.some((table) => has.get(table)));
  }
  if (schema.work) {
    requireSafe(
      db.prepare("SELECT generation FROM engine_generation WHERE id=1").pluck().get() ===
        schema.generation &&
        db.prepare("SELECT COUNT(*) FROM engine_generation").pluck().get() === 1,
    );
  } else {
    requireSafe(!workTables.some((table) => has.get(table)));
  }
  if (schema.spatial) {
    const tableInfo = db.prepare(
      "SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=? AND type='table' AND wr=0",
    );
    for (const [name, fields] of Object.entries(spatialColumns)) {
      requireSafe(tableInfo.get(name) && columns.all(name).join(" ") === fields);
    }
  } else {
    requireSafe(!columns.all("desk_entries").includes("clip_id"));
    requireSafe(!spatialTables.some((table) => has.get(table)));
  }
  return { ledger, schema };
}

export function requireCurrent(db: Database.Database) {
  generationLedger(db, currentGeneration);
}
