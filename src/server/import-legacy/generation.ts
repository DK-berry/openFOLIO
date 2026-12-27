import type Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { join } from "node:path";
import { requireSafe } from "./storage";

export const workTables = [
  "engine_generation",
  "work_items",
  "work_steps",
  "work_gates",
  "work_receipts",
  "work_usage",
  "work_holds",
  "work_events",
  "artifact_evidence",
  "artifact_editions",
  "watch_bindings",
  "watch_members",
];

export const currentLedgerLength = 13;
export const currentGeneration = "v0.12";

const spatialColumns = {
  figure_clip_meta: "highlight_id clip_type caption_zh tags_json caption_status width height byte_size mime_type updated_at",
  desk_board_state: "id revision mode viewport_json nodes_json groups_json edges_json updated_at",
  desk_board_ops: "request_id action result_json created_at",
};
export const spatialTables = Object.keys(spatialColumns);

function migrationHistory() {
  // Keep both roots explicit so standalone tracing includes the two journals
  // without copying the project tree into the desktop engine.
  return [
    ...readMigrationFiles({ migrationsFolder: join(process.cwd(), "src/server/db/migrations") }),
    ...readMigrationFiles({ migrationsFolder: join(process.cwd(), "drizzle") }),
  ].map(({ folderMillis, hash }) => ({ created_at: folderMillis, hash }));
}
let expected: ReturnType<typeof migrationHistory> | undefined;

// 0.9 and 0.10 share the same journal. Only a matching current marker, its
// complete schema and the trusted journal permit a direct, writable reopen.
export function generationLedger(db: Database.Database) {
  const ledger = db
    .prepare("SELECT created_at,hash FROM __drizzle_migrations ORDER BY created_at")
    .all() as { created_at: number; hash: string }[];
  const trusted = (expected ??= migrationHistory());
  requireSafe(
    [6, 9, 10, 11, 12, currentLedgerLength].includes(ledger.length) &&
      ledger.every(
        (entry, index) =>
          entry.created_at === trusted[index]?.created_at &&
          /^[a-f0-9]{64}$/i.test(entry.hash) &&
          // These two early migrations shipped with equivalent SQL variants.
          ([1, 4].includes(index) || entry.hash === trusted[index].hash),
      ),
  );
  const has = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  const current = ledger.length === currentLedgerLength;
  if (ledger.length >= 12) {
    requireSafe(workTables.every((table) => has.get(table)));
    requireSafe(
      db.prepare("SELECT generation FROM engine_generation WHERE id=1").pluck().get() ===
        (current ? currentGeneration : "v0.11") &&
        db.prepare("SELECT COUNT(*) FROM engine_generation").pluck().get() === 1,
    );
  } else {
    requireSafe(!workTables.some((table) => has.get(table)));
  }
  const clipColumn = db.prepare(
    "SELECT 1 FROM pragma_table_info('desk_entries') WHERE name='clip_id'",
  ).get();
  if (current) {
    requireSafe(clipColumn && has.get("desk_state") && has.get("reader_workspace"));
    const tableInfo = db.prepare(
      "SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=? AND type='table' AND wr=0",
    );
    const columns = db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").pluck();
    for (const [name, fields] of Object.entries(spatialColumns)) {
      requireSafe(tableInfo.get(name) && columns.all(name).join(" ") === fields);
    }
  } else {
    requireSafe(!clipColumn && !spatialTables.some((table) => has.get(table)));
  }
  return ledger;
}

export function requireCurrent(db: Database.Database) {
  requireSafe(generationLedger(db).length === currentLedgerLength);
}
