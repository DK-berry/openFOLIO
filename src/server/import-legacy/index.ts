import { restoredLibraryInUse } from "./lease";
import {
  legacyCopiesResponseSchema,
  legacyCleanupInput,
  legacyCleanupResponse,
} from "@/shared/legacy-copies";
import { derivedTables, rebuildFeed } from "../db/read-model";
import { reconcileRanks } from "../deadlines/ccf-7th";
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  readdirSync,
  copyFileSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { opendir, open } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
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
const roots = ["pdfs", "parsed", "clips"];
const validRun = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid or inconsistent library");
}
function directory(path: string) {
  const full = resolve(path);
  requireSafe(lstatSync(full).isDirectory() && realpathSync(full) === full);
  return full;
}
function regular(file: string) {
  const st = lstatSync(file);
  requireSafe(st.isFile() && st.nlink === 1);
  return st;
}
function child(root: string, key: string) {
  const target = resolve(root, key),
    rel = relative(root, target);
  requireSafe(rel && !rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(":"));
  return target;
}
function sync(path: string) {
  if (process.platform === "win32" && lstatSync(path).isDirectory()) return;
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function durable(path: string, value: string) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, value);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
// Never let SQLite create or update a WAL index in the selected source.
// Capture a stable DB + WAL pair, then let SQLite recover the private copy.
// A checkpoint, new transaction or journal change during capture rejects it.
function privateSnapshot(root: string) {
  const uid = process.getuid?.();
  const parent = join(realpathSync(tmpdir()), "openfolio-import-" + (uid ?? "user"));
  requireSafe(
    !parent.startsWith(root + sep) && parent !== root && !root.startsWith(parent + sep),
  );
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  directory(parent);
  const st = lstatSync(parent);
  requireSafe(uid === undefined || (st.uid === uid && (st.mode & 0o077) === 0));
  // Never reap on age alone. PID reuse or an inaccessible process keeps the snapshot.
  for (const name of readdirSync(parent)) {
    if (!/^folio-snapshot-[A-Za-z0-9]{6}$/.test(name)) continue;
    const old = join(parent, name);
    try {
      directory(old);
      const owner = join(old, "owner.json");
      const meta = regular(owner);
      if (meta.size > 256 || (uid !== undefined && meta.uid !== uid)) continue;
      const { pid, createdAt, folder } = JSON.parse(readFileSync(owner, "utf8"));
      if (
        !Number.isSafeInteger(pid) ||
        pid < 1 ||
        !Number.isSafeInteger(createdAt) ||
        createdAt <= 0 ||
        createdAt > Date.now() ||
        folder !== name
      )
        continue;
      try {
        process.kill(pid, 0);
        continue;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") continue;
      }
      if (
        !readdirSync(old).every(
          (f) =>
            /^(?:owner\.json|(?:app|snapshot)\.db(?:-(?:wal|shm|journal))?)$/.test(f) &&
            regular(join(old, f)),
        )
      )
        continue;
      const retired = join(parent, "retired-" + randomUUID());
      renameSync(old, retired);
      rmSync(retired, { recursive: true, force: true });
    } catch {
      /* Invalid, inaccessible or already reclaimed by a concurrent import. */
    }
  }
  const temp = mkdtempSync(join(parent, "folio-snapshot-"));
  durable(
    join(temp, "owner.json"),
    JSON.stringify({
      pid: process.pid,
      createdAt: Date.now(),
      folder: temp.slice(parent.length + 1),
    }),
  );
  return temp;
}
function readDb(root: string) {
  const file = join(directory(root), "app.db");
  const fingerprint = () => {
    requireSafe(!lstatSync(file + "-journal", { throwIfNoEntry: false }));
    const describe = (path: string) => {
      regular(path);
      const st = lstatSync(path, { bigint: true });
      return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("/");
    };
    return (
      describe(file) +
      "|" +
      (lstatSync(file + "-wal", { throwIfNoEntry: false })
        ? describe(file + "-wal")
        : "")
    );
  };
  const before = fingerprint();
  const temp = privateSnapshot(root);
  const path = join(temp, "app.db");
  let db: Database.Database | undefined;
  try {
    for (const suffix of ["", "-wal"]) {
      if (suffix && !before.split("|")[1]) continue;
      copyFileSync(
        file + suffix,
        path + suffix,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
      );
    }
    requireSafe(before === fingerprint());
    db = new Database(path, { readonly: true, fileMustExist: true, timeout: 2000 });
    db.pragma("query_only=ON");
    db.pragma("trusted_schema=OFF");
    db.pragma("temp_store=MEMORY");
    const client = db;
    return {
      db: client,
      snapshot: join(temp, "snapshot.db"),
      unchanged: () => before === fingerprint(),
      close() {
        client.close();
        rmSync(temp, { recursive: true, force: true });
      },
    };
  } catch (e) {
    db?.close();
    rmSync(temp, { recursive: true, force: true });
    throw e;
  }
}
function check(db: Database.Database) {
  requireSafe(
    db.pragma("integrity_check", { simple: true }) === "ok" &&
      !(db.pragma("foreign_key_check") as unknown[]).length,
  );
}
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
const versions = [
  1797258993148, 1797307531576, 1797321712143, 1797349961286, 1797390602287,
  1797490000000,
];
function identify(db: Database.Database) {
  const ledger = db
    .prepare("SELECT created_at,hash FROM __drizzle_migrations ORDER BY created_at")
    .all() as { created_at: number; hash: string }[];
  requireSafe(
    [6, 9, 10, 11].includes(ledger.length) &&
      versions.every((v, i) => ledger[i].created_at === v) &&
      ledger.every((x) => /^[a-f0-9]{64}$/i.test(x.hash)),
  );
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
    .pluck()
    .all() as string[];
  requireSafe(entities.every((t) => tables.includes(t)));
  if (ledger.length === 6)
    requireSafe(
      tables.every(
        (t) =>
          entities.includes(t) ||
          t === "__drizzle_migrations" ||
          /^(?:papers|radar_items)_fts(?:_(?:config|content|data|docsize|idx))?$/.test(
            t,
          ),
      ),
    );
  return ledger;
}
export function inspect(source: string) {
  const view = readDb(source),
    db = view.db;
  try {
    return db.transaction(() => {
      const ledger = identify(db);
      check(db);
      requireSafe(view.unchanged());
      return { version: ledger.length, counts: count(db) };
    })();
  } finally {
    view.close();
  }
}
type FileRecord = { key: string; size: number; sha256: string };
async function inventory(root: string, to?: string, signal?: AbortSignal) {
  const list: FileRecord[] = [];
  async function walk(dir: string) {
    signal?.throwIfAborted();
    const path = directory(child(root, dir));
    if (to) mkdirSync(child(to, dir), { mode: 0o700 });
    for await (const entry of await opendir(path)) {
      signal?.throwIfAborted();
      const key = dir + "/" + entry.name;
      if (entry.isDirectory()) {
        await walk(key);
        continue;
      }
      const file = child(root, key);
      const st = regular(file);
      const input = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const digest = createHash("sha256");
      let size = 0;
      try {
        const info = await input.stat();
        requireSafe(info.ino === st.ino && info.dev === st.dev);
        const output = to ? await open(child(to, key), "wx", 0o600) : null;
        try {
          for await (const chunk of input.createReadStream({ autoClose: false })) {
            signal?.throwIfAborted();
            size += chunk.length;
            digest.update(chunk);
            if (output) await output.writeFile(chunk);
          }
          await output?.sync();
        } finally {
          await output?.close();
        }
      } finally {
        await input.close();
      }
      const after = regular(file);
      requireSafe(
        st.ino === after.ino && size === st.size && st.mtimeMs === after.mtimeMs,
      );
      list.push({ key, size, sha256: digest.digest("hex") });
    }
    if (to) sync(child(to, dir));
  }
  for (const dir of roots)
    if (
      lstatSync(
        /* turbopackIgnore: true */ join(/* turbopackIgnore: true */ root, dir),
        { throwIfNoEntry: false },
      )
    )
      await walk(dir);
  return list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
function assertSame(a: unknown, b: unknown) {
  requireSafe(JSON.stringify(a) === JSON.stringify(b));
}
function pointer(root: string) {
  const path = join(root, "active-library");
  if (!lstatSync(path, { throwIfNoEntry: false })) return "";
  regular(path);
  const value = readFileSync(path, "utf8");
  requireSafe(value.startsWith("restored-") && validRun.test(value.slice(9)));
  regular(join(directory(join(root, value)), "app.db"));
  return value;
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
    const ledger = identify(from);
    const trusted = db
      .prepare("SELECT hash,created_at FROM __drizzle_migrations ORDER BY created_at")
      .all() as { hash: string; created_at: number }[];
    for (const [i, m] of ledger.entries())
      requireSafe(
        m.created_at === trusted[i]?.created_at &&
          ([1, 4].includes(i) || m.hash === trusted[i].hash),
      );
    const tables = [...entities];
    if (ledger.length > 6) {
      const extra = from
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .pluck()
        .all() as string[];
      for (const t of extra)
        if (
          !entities.includes(t) &&
          !derivedTables.has(t) &&
          !t.startsWith("sqlite_") &&
          !t.includes("_fts") &&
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
        const added =
          ledger.length !== 9
            ? []
            : t === "workspace_state"
              ? ["onboarding_completed"]
              : t === "research_tasks"
                ? ["radar_item_id", "source_url"]
                : [];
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
      db.prepare(
        "INSERT OR REPLACE INTO import_job_holds SELECT id,?,'review',NULL FROM jobs WHERE status IN ('pending','running')",
      ).run(id);
    }).immediate();
    check(db);
    db.pragma("wal_checkpoint(TRUNCATE)");
    return {
      counts: count(db),
      sums: digestTables(db, [
        ...new Set([
          ...tables,
          "workspace_state",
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
export function stage(source: string, root: string, signal?: AbortSignal) {
  return locked(root, () => stageLibrary(source, root, signal));
}
async function stageLibrary(source: string, root: string, signal?: AbortSignal) {
  source = directory(source);
  root = directory(root);
  requireSafe(
    source !== root && !root.startsWith(source + sep) && !source.startsWith(root + sep),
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
    assertSame(m.counts, count(db));
    assertSame(m.sums, digestTables(db, Object.keys(m.sums)));
    requireSafe(view.unchanged());
  } finally {
    view.close();
  }
  assertSame(m.files, await inventory(path));
  return { ok: true, runId: id, counts: m.counts, attachments: m.files.length };
}
async function locked<T>(root: string, work: () => T | Promise<T>) {
  directory(root);
  // An ownerless pre-upgrade marker cannot be safely stolen.
  requireSafe(!lstatSync(join(root, ".library-switch"), { throwIfNoEntry: false }));
  const path = join(root, ".library-switch.sqlite");
  if (lstatSync(path, { throwIfNoEntry: false })) regular(path);
  const lock = new Database(path, { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return await work();
  } finally {
    lock.close();
  }
}
async function switchLibrary(root: string, id: string, rollback: boolean) {
  return locked(root, async () => {
    const { marker, area, candidate, final } = paths(root, id);
    const m = manifest(root, id);
    const prev = pointer(root);
    const next = "restored-" + id;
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
    if (value) {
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

function sizeOfTree(path: string): number {
  const root = directory(path);
  let bytes = 0;
  for (const entry of readdirSync(/* turbopackIgnore: true */ root, {
    withFileTypes: true,
  })) {
    const file = join(root, entry.name);
    bytes += entry.isDirectory() ? sizeOfTree(file) : regular(file).size;
  }
  return bytes;
}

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
  for (const id of ids) {
    if (id.startsWith("restored-") && restoredLibraryInUse(directory(child(root, id))))
      busy.add(id.slice(9));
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
export const listCopies = (root: string) => locked(root, () => scanCopies(root));
export function cleanupCopies(root: string, input: unknown) {
  const { ids } = legacyCleanupInput.parse(input);
  return locked(root, () => {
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
