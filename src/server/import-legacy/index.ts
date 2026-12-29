import { freezeCopiedWork } from "../research/work/holds";
import { generationLedger, requireCurrent } from "./generation";
import { feedbackTables, readingPlanTables, spatialTables, workTables } from "./schema-registry";
import { restoredLibraryInUse } from "./lease";
import {
  legacyCopiesResponseSchema,
  legacyCleanupInput,
  legacyCleanupResponse,
} from "@/shared/legacy-copies";
import { derivedTables, rebuildFeed } from "../db/read-model";
import { ensureInterestSchema } from "../interests/schema";
import { reconcileRanks } from "../deadlines/ccf-7th";
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  assertSame, check, child, directory, durable, inventory, locked, pointer,
  readDb, regular, requireSafe, sync, validRun, type FileRecord,
  managed, markerExists, requestSwitch, sizeOfTree, checkCopySpace, requireWritableLocation,
} from "./storage";
import { openRepository } from "../db";

const entities = [
  "conference_deadlines",
  "daily_serendipity",
  "deleted_scholars",
  "directions",
  "highlights",
  "jobs",
  "news_interactions",
  "news_items",
  "notes",
  "paper_collection_items",
  "paper_collections",
  "paper_matrix_rows",
  "papers",
  "pulse_items",
  "radar_entries",
  "radar_items",
  "research_profile",
  "scholar_edges",
  "scholar_graph_version",
  "scholars",
  "steward_messages",
  "steward_turns",
  "v3_cache",
  "venue_coverage",
  "venue_coverage_legacy",
  "venue_editions",
  "venue_release_watches",
  "venue_year_coverage",
  "venues",
];
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function count(db: Database.Database) {
  return Object.fromEntries(
    entities.map((t) => [
      t,
      db
        .prepare('SELECT count(*) FROM "' + t + '"')
        .pluck()
        .get() as number,
    ]),
  );
}
export function identify(db: Database.Database, generation?: string) {
  const result = generationLedger(db, generation);
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
    .pluck()
    .all() as string[];
  requireSafe(entities.every((t) => tables.includes(t)));
  if (result.schema.strictEntities)
    requireSafe(
      tables.every(
        (t) =>
          entities.includes(t) ||
          t === "__drizzle_migrations" ||
          t === "sqlite_sequence" ||
          /^(?:papers|radar_items)_fts(?:_(?:config|content|data|docsize|idx))?$/.test(
            t,
          ),
      ),
    );
  return result;
}
export function inspect(source: string) {
  const view = readDb(source),
    db = view.db;
  try {
    return db.transaction(() => {
      const { ledger } = identify(db);
      check(db);
      requireSafe(view.unchanged());
      return { version: ledger.length, counts: count(db) };
    })();
  } finally {
    view.close();
  }
}
function paths(root: string, id: string) {
  requireSafe(validRun.test(id));
  directory(root);
  const area = join(root, ".imports", id);
  return {
    area,
    candidate: join(area, "candidate"),
    final: join(root, "restored-" + id),
    marker: join(root, "active-library"),
  };
}
function digestTables(db: Database.Database, tables: string[]) {
  const sums: Record<string, string> = {};
  for (const t of tables) {
    const h = createHash("sha256");
    for (const row of db
      .prepare('SELECT * FROM "' + t + '" ORDER BY rowid')
      .raw()
      .iterate())
      h.update(JSON.stringify(row) + "\n");
    sums[t] = h.digest("hex");
  }
  return sums;
}
function transfer(
  snapshot: string,
  target: string,
  final: string,
  source: string,
  id: string,
  files: FileRecord[],
) {
  const from = new Database(snapshot, { readonly: true, fileMustExist: true });
  const to = openRepository(join(target, "app.db"), { bare: true });
  const db = to.client;
  try {
    from.pragma("trusted_schema=OFF");
    from.pragma("query_only=ON");
    check(from);
    const { ledger, schema } = identify(from);
    const tables = [...entities];
    if (!schema.strictEntities) {
      const extra = from
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .pluck()
        .all() as string[];
      if (
        extra.some(
          (t) =>
            t === "interest_settings" ||
            t === "interest_signals" ||
            t === "interest_overrides",
        )
      ) {
        ensureInterestSchema(db);
      }
      for (const t of extra)
        if (
          !entities.includes(t) &&
          !derivedTables.has(t) &&
          !t.startsWith("sqlite_") &&
          !t.includes("_fts") &&
          // Neither the source generation marker nor cached request results
          // or scope-bound reading plans should overwrite destination state.
          t !== "engine_generation" &&
          t !== "desk_board_ops" &&
          t !== "reading_plans_v2" &&
          t !== "reading_plan_requests_v2" &&
          t !== "reading_plan_receipts_v2" &&
          t !== "reading_plan_rows_v2" &&
          t !== "__drizzle_migrations"
        ) {
          requireSafe(
            /^[a-z_][a-z0-9_]*$/.test(t) &&
              db
                .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
                .get(t),
          );
          tables.push(t);
        }
    }
    const triggers = db
      .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger'")
      .all() as { name: string; sql: string }[];
    const byKey = new Map(files.map((f) => [f.key, f]));
    function mapPath(raw: unknown, dir: string) {
      if (raw == null || raw === "") return raw;
      requireSafe(typeof raw === "string");
      const key = (isAbsolute(raw) ? relative(source, raw) : raw)
        .split(sep)
        .join("/")
        .replace(/^data\//, "");
      requireSafe(key.startsWith(dir + "/") && byKey.has(key));
      return dir === "clips" ? key : child(final, key);
    }
    db.transaction(() => {
      db.pragma("defer_foreign_keys=ON");
      for (const { name } of triggers) db.exec('DROP TRIGGER "' + name + '"');
      for (const t of tables) {
        const columns = (client: Database.Database) =>
          (client.pragma('table_info("' + t + '")') as { name: string; type: string }[])
            .map((c) => [c.name, c.type])
            .sort();
        const added = schema.missing[t] ?? [];
        assertSame(
          columns(from),
          columns(db).filter(([name]) => !added.includes(name)),
        );
        db.exec('DELETE FROM "' + t + '"');
        const insert = db.prepare(
          'INSERT INTO "' +
            t +
            '" (' +
            columns(db)
              .map(([k]) => '"' + k + '"')
              .join(",") +
            ") VALUES (" +
            columns(db)
              .map(() => "?")
              .join(",") +
            ")",
        );
        const names = columns(db).map(([k]) => k);
        const rows = from
          .prepare('SELECT * FROM "' + t + '" ORDER BY rowid')
          .iterate() as Iterable<Record<string, unknown>>;
        const expected = createHash("sha256");
        for (const row of rows) {
          if (t === "scholars") {
            const group = String(row.group);
            if (group === "general_ai") row.group = "general";
            else if (/^ai_[a-z]{3}$/.test(group)) row.group = "primary";
            else requireSafe(["primary", "general", "other"].includes(group));
          }
          if (t === "papers") {
            row.pdf_path = mapPath(row.pdf_path, "pdfs");
            row.parsed_md_path = mapPath(row.parsed_md_path, "parsed");
            if (row.pdf_path) {
              const meta = JSON.parse(String(row.metadata_json));
              const attachment = byKey.get(
                relative(final, String(row.pdf_path)).split(sep).join("/"),
              );
              if (meta.pdfSha256) requireSafe(attachment?.sha256 === meta.pdfSha256);
            }
          }
          if (t === "venues") row.logo_path = mapPath(row.logo_path, "logos");
          if (t === "highlights") row.image_path = mapPath(row.image_path, "clips");
          for (const name of added)
            row[name] = name === "onboarding_completed" ? 1 : null;
          const values = names.map((k) => row[k]);
          insert.run(...values);
          expected.update(JSON.stringify(values) + "\n");
        }
        const actual = createHash("sha256");
        for (const row of db
          .prepare(
            "SELECT " +
              names.map((k) => '"' + k + '"').join(",") +
              ' FROM "' +
              t +
              '" ORDER BY rowid',
          )
          .raw()
          .iterate())
          actual.update(JSON.stringify(row) + "\n");
        requireSafe(actual.digest("hex") === expected.digest("hex"));
      }
      for (const t of ["papers", "radar_items"]) {
        db.exec(
          `INSERT INTO ${t}_fts SELECT id,title,authors_json,abstract,doi FROM ${t}; INSERT INTO ${t}_fts(${t}_fts) VALUES('integrity-check')`,
        );
      }
      for (const trigger of triggers) db.exec(trigger.sql);
      rebuildFeed(db);
      db.exec(
        "UPDATE research_memories SET revision=1 WHERE revision IS NULL OR revision<1",
      );
      assertSame(count(from), count(db));
      reconcileRanks(db);
      db.prepare(
        "INSERT OR REPLACE INTO workspace_state VALUES(1,'import',2,'personal',1,1)",
      ).run();
      db.prepare(
        "INSERT INTO import_runs(id,status,snapshot_at,source_schema_id,counts_json) VALUES(?,'verified',?,?,?)",
      ).run(
        id,
        new Date().toISOString(),
        hash(JSON.stringify(ledger)),
        JSON.stringify(count(db)),
      );
      freezeCopiedWork(db, { kind: "import", runId: id });
    }).immediate();
    check(db);
    db.pragma("wal_checkpoint(TRUNCATE)");
    return {
      counts: count(db),
      sums: digestTables(db, [
        ...new Set([
          ...tables,
          "workspace_state",
          ...workTables,
          ...spatialTables,
          ...readingPlanTables,
          ...feedbackTables,
          "desk_entries",
          "import_job_holds",
          "import_runs",
          "__drizzle_migrations",
        ]),
      ]),
    };
  } finally {
    to.close();
    from.close();
  }
}
type Manifest = {
  previous: string;
  counts: Record<string, number>;
  sums: Record<string, string>;
  files: FileRecord[];
};
function manifest(root: string, id: string): Manifest {
  const { area } = paths(root, id);
  directory(area);
  regular(join(area, "manifest.json"));
  const data = JSON.parse(
    readFileSync(join(area, "manifest.json"), "utf8"),
  ) as Manifest;
  requireSafe(Object.keys(data.sums).every((t) => /^[a-z_][a-z0-9_]*$/.test(t)));
  return data;
}
// Unmanaged CLI targets have no shell-verified generation. Reject legacy
// destinations before creating a switch lock or writing an import candidate.
async function lockDestination<T>(root: string, work: () => T | Promise<T>) {
  if (managed(root)) return locked(root, work);
  requireWritableLocation(root);
  const validate = () => {
    const active = pointer(root);
    const path = join(root, active);
    if (markerExists(path, "app.db")) {
      const view = readDb(path);
      try {
        requireCurrent(view.db);
        requireSafe(view.unchanged());
      } finally {
        view.close();
      }
    }
    return active;
  };
  if (markerExists(root, ".library-switch.sqlite"))
    return locked(root, () => {
      validate();
      return work();
    });
  const active = validate();
  return locked(root, () => {
    requireSafe(pointer(root) === active);
    return work();
  });
}
export function stage(source: string, root: string, signal?: AbortSignal) {
  return lockDestination(root, () => stageLibrary(source, root, signal));
}
async function stageLibrary(source: string, root: string, signal?: AbortSignal) {
  source = directory(source);
  root = directory(root);
  requireSafe(
    // The original desktop base is an ancestor. Only the DB and explicitly
    // allowlisted attachment trees are read, never the new generation.
    (managed(root) && source === process.env.OPENFOLIO_ORIGINAL_ROOT) ||
      (source !== root && !root.startsWith(source + sep) && !source.startsWith(root + sep)),
  );
  const id = randomUUID(),
    previous = pointer(root);
  const { area, candidate } = paths(root, id);
  mkdirSync(join(root, ".imports"), { recursive: true, mode: 0o700 });
  directory(join(root, ".imports"));
  mkdirSync(area, { mode: 0o700 });
  mkdirSync(candidate, { mode: 0o700 });
  let view: ReturnType<typeof readDb> | undefined;
  try {
    signal?.throwIfAborted();
    checkCopySpace(source, candidate, true);
    view = readDb(source);
    const { db, snapshot } = view;
    db.exec("BEGIN");
    identify(db);
    const version = db.pragma("data_version", { simple: true });
    await db.backup(snapshot, {
      progress: () => {
        signal?.throwIfAborted();
        return 128;
      },
    });
    db.exec("ROLLBACK");
    sync(snapshot);
    const files = await inventory(source, candidate, signal);
    assertSame(files, await inventory(candidate, undefined, signal));
    const result = transfer(
      snapshot,
      candidate,
      paths(root, id).final,
      source,
      id,
      files,
    );
    signal?.throwIfAborted();
    assertSame(files, await inventory(source, undefined, signal));
    requireSafe(
      view.unchanged() && version === db.pragma("data_version", { simple: true }),
    );
    rmSync(snapshot, { force: true });
    durable(
      join(area, "manifest.json"),
      JSON.stringify({ previous, files, ...result }),
    );
    sync(join(candidate, "app.db"));
    sync(candidate);
    sync(area);
    return { runId: id, counts: result.counts, attachments: files.length };
  } catch (error) {
    rmSync(area, { recursive: true, force: true });
    throw error;
  } finally {
    view?.close();
  }
}
export async function verify(root: string, id: string) {
  const { candidate, final } = paths(root, id);
  const path = existsSync(/* turbopackIgnore: true */ candidate) ? candidate : final;
  const m = manifest(root, id);
  const view = readDb(path),
    db = view.db;
  try {
    check(db);
    requireCurrent(db);
    assertSame(m.counts, count(db));
    assertSame(m.sums, digestTables(db, Object.keys(m.sums)));
    requireSafe(view.unchanged());
  } finally {
    view.close();
  }
  assertSame(m.files, await inventory(path));
  return { ok: true, runId: id, counts: m.counts, attachments: m.files.length };
}
async function switchLibrary(root: string, id: string, rollback: boolean) {
  return lockDestination(root, async () => {
    const { marker, area, candidate, final } = paths(root, id);
    const prev = pointer(root);
    const next = "restored-" + id;
    // Encrypted restores record their predecessor in the restored directory
    // rather than an import manifest. Never follow it outside this generation.
    if (rollback && managed(root) && prev === next &&
        !existsSync(/* turbopackIgnore: true */ area) && markerExists(final, ".previous-library")) {
      const previous = pointer(root, next + "/.previous-library");
      requireSafe(previous !== next);
      requestSwitch(root, previous);
      sync(root);
      return { ok: true, runId: id, restartRequired: true };
    }
    const m = manifest(root, id);
    if (rollback) {
      requireSafe(prev === next);
      if (m.previous) {
        requireSafe(
          m.previous.startsWith("restored-") && validRun.test(m.previous.slice(9)),
        );
        regular(join(directory(join(root, m.previous)), "app.db"));
      } else regular(join(root, "app.db"));
    } else {
      requireSafe(prev === m.previous);
      await verify(root, id);
      if (existsSync(/* turbopackIgnore: true */ candidate)) {
        requireSafe(!existsSync(/* turbopackIgnore: true */ final));
        renameSync(candidate, final);
        sync(root);
      }
    }
    requireSafe(pointer(root) === prev);
    const value = rollback ? m.previous : next;
    if (managed(root)) requestSwitch(root, value);
    else if (value) {
      const tmp = join(root, ".pointer-" + randomUUID());
      durable(tmp, value);
      renameSync(tmp, marker);
    } else renameSync(marker, join(area, "prior-" + randomUUID()));
    sync(root);
    return { ok: true, runId: id, restartRequired: true };
  });
}
export const activate = (root: string, id: string) => switchLibrary(root, id, false);
export const rollback = (root: string, id: string) => switchLibrary(root, id, true);

// Called under the same cross-process OS lock as staging and pointer changes.
// A malformed manifest, link or missing active DB aborts the entire scan.
function scanCopies(root: string) {
  const activeLibrary = pointer(root),
    imports = join(root, ".imports");
  const chain = new Set<string>(),
    staged = new Set<string>(),
    busy = new Set<string>();
  const runs = new Map<string, Manifest>();
  const ids = readdirSync(/* turbopackIgnore: true */ root).filter(
    (id) => id.startsWith("restored-") && validRun.test(id.slice(9)),
  );
  if (lstatSync(imports, { throwIfNoEntry: false })) {
    directory(imports);
    for (const run of readdirSync(/* turbopackIgnore: true */ imports)) {
      requireSafe(validRun.test(run));
      const { area, candidate } = paths(root, run);
      directory(area);
      ids.push(".imports/" + run);
      if (!lstatSync(join(area, "manifest.json"), { throwIfNoEntry: false })) {
        busy.add(run);
        continue;
      }
      const m = manifest(root, run);
      requireSafe(
        typeof m.previous === "string" &&
          (!m.previous ||
            (m.previous.startsWith("restored-") && validRun.test(m.previous.slice(9)))),
      );
      if (m.previous) chain.add(m.previous.slice(9));
      runs.set(run, m);
      if (lstatSync(candidate, { throwIfNoEntry: false })) staged.add(run);
    }
  }
  if (managed(root) && markerExists(root, "next-library"))
    busy.add(pointer(root, "next-library").slice(9));
  for (const id of ids) {
    if (!id.startsWith("restored-")) continue;
    const folder = directory(child(root, id));
    if (restoredLibraryInUse(folder)) busy.add(id.slice(9));
    if (managed(root) && markerExists(folder, ".previous-library")) {
      const prior = pointer(root, id + "/.previous-library");
      if (prior) chain.add(prior.slice(9));
    }
  }
  const current = process.env.FOLIO_DATA_DIR;
  if (current) {
    const rel = relative(root, realpathSync(current));
    if (rel.startsWith("restored-") && validRun.test(rel.slice(9)))
      busy.add(rel.slice(9));
  }
  const copies = ids.sort().map((id) => {
    const run = id.slice(9),
      path = child(root, id),
      importArea = id.startsWith(".imports/");
    const protectReason =
      activeLibrary === "restored-" + run
        ? "active"
        : chain.has(run)
          ? "rollback_chain"
          : busy.has(run)
            ? "in_progress"
            : undefined;
    const sizeBytes = sizeOfTree(path);
    const created = lstatSync(path).birthtime;
    return {
      id,
      kind:
        importArea && staged.has(run)
          ? "staged_candidate"
          : runs.has(run) && !protectReason
            ? "rolled_back"
            : "restored_copy",
      createdAt: created.getTime() > 0 ? created.toISOString() : null,
      sizeBytes,
      paperCount: staged.has(run) ? runs.get(run)?.counts.papers : undefined,
      protected: !!protectReason,
      protectReason,
    };
  });
  return legacyCopiesResponseSchema.parse({
    activeLibrary,
    copies,
    reclaimableBytes: copies.reduce(
      (n, item) => n + (item.protected ? 0 : item.sizeBytes),
      0,
    ),
  });
}
export const listCopies = (root: string) => lockDestination(root, () => scanCopies(root));
export function cleanupCopies(root: string, input: unknown) {
  const { ids } = legacyCleanupInput.parse(input);
  return lockDestination(root, () => {
    const { activeLibrary, copies } = scanCopies(root);
    const deletedIds: string[] = [],
      skippedIds: string[] = [];
    let freedBytes = 0;
    for (const id of new Set(ids)) {
      const copy = copies.find((item) => item.id === id);
      if (!copy || copy.protected) {
        skippedIds.push(id);
        continue;
      }
      const path = directory(child(root, id));
      const quarantine = join(root, ".retiring-" + randomUUID());
      requireSafe(pointer(root) === activeLibrary);
      renameSync(path, quarantine);
      try {
        directory(quarantine);
        requireSafe(sizeOfTree(quarantine) === copy.sizeBytes);
        rmSync(quarantine, { recursive: true });
      } catch (error) {
        if (!lstatSync(path, { throwIfNoEntry: false })) renameSync(quarantine, path);
        throw error;
      }
      deletedIds.push(id);
      freedBytes += copy.sizeBytes;
    }
    sync(root);
    return legacyCleanupResponse.parse({
      ok: true,
      deletedIds,
      skippedIds,
      freedBytes,
    });
  });
}
