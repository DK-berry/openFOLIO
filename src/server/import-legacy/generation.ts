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

function migrationHistory() {
  // Keep both roots explicit so standalone tracing includes the two journals
  // without copying the project tree into the desktop engine.
  return [
    ...readMigrationFiles({ migrationsFolder: join(process.cwd(), "src/server/db/migrations") }),
    ...readMigrationFiles({ migrationsFolder: join(process.cwd(), "drizzle") }),
  ].map(({ folderMillis, hash }) => ({ created_at: folderMillis, hash }));
}
let expected: ReturnType<typeof migrationHistory> | undefined;

// 0.9 and 0.10 share the same journal. Only a matching 0.11 marker, its
// complete schema and the trusted journal permit a direct, writable reopen.
export function generationLedger(db: Database.Database) {
  const ledger = db
    .prepare("SELECT created_at,hash FROM __drizzle_migrations ORDER BY created_at")
    .all() as { created_at: number; hash: string }[];
  const trusted = (expected ??= migrationHistory());
  requireSafe(
    [6, 9, 10, 11, 12].includes(ledger.length) &&
      ledger.every(
        (entry, index) =>
          entry.created_at === trusted[index]?.created_at &&
          /^[a-f0-9]{64}$/i.test(entry.hash) &&
          // These two early migrations shipped with equivalent SQL variants.
          ([1, 4].includes(index) || entry.hash === trusted[index].hash),
      ),
  );
  const has = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  if (ledger.length === 12) {
    requireSafe(workTables.every((table) => has.get(table)));
    requireSafe(
      db.prepare("SELECT generation FROM engine_generation WHERE id=1").pluck().get() ===
        "v0.11" &&
        db.prepare("SELECT COUNT(*) FROM engine_generation").pluck().get() === 1,
    );
  } else {
    requireSafe(!workTables.some((table) => has.get(table)));
  }
  return ledger;
}

export function requireCurrent(db: Database.Database) {
  requireSafe(generationLedger(db).length === 12);
  requireSafe(
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='desk_state'")
      .get(),
  );
}
