import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  createReadStream,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { freezeCopiedWork } from "../research/work/holds";
import { currentGeneration, requireCurrent } from "../import-legacy/generation";
import { previousGenerations } from "../import-legacy/schema-registry";
import { identify } from "../import-legacy";
import {
  assertSame,
  check,
  checkCopySpace,
  directory,
  durable,
  inventory,
  lockLibrary,
  locked,
  managedSelection,
  marker,
  markerExists,
  pointer,
  publishedRoot,
  readDb,
  regular,
  requireSafe,
  sync,
  type FileRecord,
} from "../import-legacy/storage";
import { isValidPdfBuffer } from "../pipeline/pdf";
import { openRepository } from "./index";
import { derivedTables } from "./read-model";
import { sourceIdentity } from "./reading-source";

// SQLite's backup API sees committed WAL frames. The source connection itself
// is on a private DB + WAL copy so even recovery cannot touch the old library.
function userCounts(db: Database.Database) {
  const tables = db
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' ORDER BY name",
    )
    .pluck()
    .all() as string[];
  const counts = new Map<string, number>();
  for (const name of tables) {
    if (name.startsWith("sqlite_") || derivedTables.has(name)) continue;
    const quoted = '"' + name.replaceAll('"', '""') + '"';
    // Rebinding a PDF path fires 0.11's watch trigger. Only task history
    // persists across generations, the copied outbox is discarded on freeze.
    const where = name === "work_events" ? " WHERE item_id IS NOT NULL" : "";
    counts.set(
      name,
      db
        .prepare("SELECT count(*) FROM " + quoted + where)
        .pluck()
        .get() as number,
    );
  }
  return counts;
}

function validateDatabase(dir: string) {
  directory(dir);
  requireSafe(regular(join(dir, "app.db")).size > 0);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (markerExists(dir, "app.db" + suffix)) regular(join(dir, "app.db" + suffix));
  }
}

// Native UI preferences live at the original root across all generations.
// Copy only per-library settings. Do not transfer login profiles, external
// backup destinations, automatic download watchers, leases or update caches.
function settings(dir: string, target?: string) {
  const files = [];
  for (const name of ["desktop.json", "ai-models.json", "proxy.txt"]) {
    if (!markerExists(dir, name)) continue;
    const path = join(/* turbopackIgnore: true */ dir, name);
    requireSafe(regular(path).size <= 16 * 1024 * 1024);
    const bytes = readFileSync(/* turbopackIgnore: true */ path);
    if (target)
      writeFileSync(join(/* turbopackIgnore: true */ target, name), bytes, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    files.push([name, createHash("sha256").update(bytes).digest("hex")]);
  }
  return files;
}

function rebind(db: Database.Database, files: FileRecord[], from: string, to: string) {
  const byName = new Map(files.map((file) => [file.key, file]));
  function map(path: string, kind: string, sha?: string) {
    const key = (isAbsolute(path) ? relative(from, path) : path)
      .split(sep)
      .join("/")
      .replace(/^data\//, "");
    const file = byName.get(key);
    requireSafe(key.startsWith(kind + "/") && file);
    const dest = join(to, key);
    if (kind === "pdfs") {
      requireSafe(!sha || file.sha256 === sha);
      const fd = openSync(dest, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const header = Buffer.alloc(1024);
        requireSafe(isValidPdfBuffer(header.subarray(0, readSync(fd, header))));
      } finally {
        closeSync(fd);
      }
    }
    return kind === "clips" ? key : dest;
  }
  const hasInterestSignals = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name='interest_signals' AND type='table'",
      )
      .get(),
  );
  const hasInterestTrigger =
    hasInterestSignals &&
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name='interest_pdf_changed' AND type='trigger'",
        )
        .get(),
    );
  const beforeInterestSignals = hasInterestSignals
    ? (db.prepare("SELECT COUNT(*) FROM interest_signals").pluck().get() as number)
    : 0;
  let purgedInterestSignals = 0;

  db.transaction(() => {
    const papers = db
      .prepare(
        "SELECT id, pdf_path, parsed_md_path, pdf_status, metadata_json, json_extract(metadata_json,'$.pdfSha256') AS sha FROM papers",
      )
      .all() as {
      id: string;
      pdf_path: string | null;
      parsed_md_path: string | null;
      pdf_status: string;
      metadata_json: string | null;
      sha?: string;
    }[];
    const update = db.prepare(
      "UPDATE papers SET pdf_path=?, parsed_md_path=? WHERE id=?",
    );
    const countPurgedSignals = hasInterestTrigger
      ? db.prepare(`
          SELECT COUNT(*) FROM interest_signals
          WHERE paper_id = ?
            AND attachment_token IS NOT NULL
            AND (
              ? IS NULL
              OR attachment_token IS NOT (
                ? || ':' ||
                coalesce(CASE WHEN json_valid(?) THEN json_extract(?, '$.pdfVersion') END, 0) || ':' ||
                coalesce(CASE WHEN json_valid(?) THEN json_extract(?, '$.pdfSha256') END, ?)
              )
            )
        `)
      : undefined;
    const hasDesk = db.prepare(
      "SELECT 1 FROM sqlite_schema WHERE name='desk_entries' AND type='table'",
    ).get();
    const anchored = new Set(hasDesk ? db.prepare(
      "SELECT DISTINCT paper_id FROM desk_entries WHERE changed=0 AND anchor_json IS NOT NULL",
    ).pluck().all() : []);
    const bindAnchor = anchored.size ? db.prepare(`
      UPDATE desk_entries SET anchor_json=json_set(anchor_json,'$.identity',?)
      WHERE paper_id=? AND changed=0 AND anchor_json IS NOT NULL
        AND CASE WHEN json_valid(anchor_json) THEN json_extract(anchor_json,'$.version') END=?
    `) : undefined;
    for (const paper of papers) {
      const { pdf_path: pdf, parsed_md_path: parsed, sha, metadata_json: meta } = paper;
      requireSafe(pdf || (!sha && !parsed && paper.pdf_status !== "ready"));
      const nextPdf = pdf && map(pdf, "pdfs", sha);
      const nextParsed = parsed && map(parsed, "parsed");
      if (pdf !== nextPdf || parsed !== nextParsed) {
        if (countPurgedSignals && pdf !== nextPdf) {
          purgedInterestSignals +=
            (countPurgedSignals
              .pluck()
              .get(
                paper.id,
                nextPdf ?? null,
                paper.id,
                meta,
                meta,
                meta,
                meta,
                nextPdf ?? null,
              ) as number) ?? 0;
        }
        update.run(nextPdf, nextParsed, paper.id);
      }
      // A byte-verified copy has a new file identity. Never carry a stale
      // excerpt over to a different PDF version, even on a pending restore.
      if (bindAnchor && anchored.has(paper.id) && nextPdf && sha) {
        const identity = sourceIdentity(nextPdf);
        if (identity) bindAnchor.run(identity, paper.id, sha);
      }
    }
    for (const [table, column, kind] of [
      ["highlights", "image_path", "clips"],
      ["venues", "logo_path", "logos"],
    ]) {
      const rows = db
        .prepare(
          "SELECT id, " +
            column +
            " AS path FROM " +
            table +
            " WHERE " +
            column +
            " IS NOT NULL",
        )
        .all() as { id: string; path: string }[];
      const set = db.prepare("UPDATE " + table + " SET " + column + "=? WHERE id=?");
      for (const { id, path } of rows) {
        const next = map(path, kind);
        if (next !== path) set.run(next, id);
      }
    }
  }).immediate();

  if (hasInterestSignals) {
    const afterInterestSignals = db
      .prepare("SELECT COUNT(*) FROM interest_signals")
      .pluck()
      .get() as number;
    requireSafe(
      afterInterestSignals === beforeInterestSignals - purgedInterestSignals,
    );
  }
  return { purgedInterestSignals };
}

// The previous managed root has its own explicit "base" marker. Never use
// pointer(original) for it: that is the independent pre-0.10 selection.
function originalLibrary(original: string) {
  // The presence of a newer tree, even a damaged one, forbids silently
  // selecting stale data from an earlier generation.
  for (const version of previousGenerations) {
    if (!markerExists(original, version)) continue;
    const generation = publishedRoot(join(/* turbopackIgnore: true */ original, version));
    requireSafe(!markerExists(generation, "next-library"));
    const selected = managedSelection(generation);
    const source = selected === "base" ? generation : join(generation, selected);
    validateDatabase(source);
    return { source, version };
  }
  const source = join(original, pointer(original));
  if (markerExists(source, "app.db")) {
    validateDatabase(source);
    return { source, version: undefined };
  }
  // Orphaned attachments or journals indicate a damaged library, not first use.
  requireSafe(
    !readdirSync(/* turbopackIgnore: true */ source).some((entry) =>
      entry.startsWith("restored-"),
    ),
  );
  for (const name of [
    "app.db-wal",
    "app.db-shm",
    "app.db-journal",
    "pdfs",
    "parsed",
    "clips",
    ".imports",
  ])
    requireSafe(!markerExists(source, name));
}

// Windows may defer updates to file times until the last writer closes.
// Check bytes as well as identities, including a reused, same-size WAL.
async function databaseHashes(file: string, wal: boolean) {
  const hashes = [];
  for (const path of wal ? [file, file + "-wal"] : [file]) {
    regular(path);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(/* turbopackIgnore: true */ path))
      hash.update(chunk);
    hashes.push(hash.digest("hex"));
  }
  return hashes;
}

async function capture(original: string, root: string) {
  const selection = originalLibrary(original);
  if (!selection)
    return {
      fresh: true,
      validate: check,
      unchanged: async () => requireSafe(!originalLibrary(original)),
    };

  const { source } = selection;
  checkCopySpace(source, root);
  const view = readDb(source);
  try {
    check(view.db);
    const { schema } = identify(view.db, selection.version);
    requireSafe(schema.managed === (selection.version !== undefined));
    const counts = userCounts(view.db);
    const wal = markerExists(source, "app.db-wal");
    const hashes = await databaseHashes(view.db.name, wal);
    const { bavail, bsize } = statfsSync(root);
    const pages = Number(view.db.pragma("page_count", { simple: true }));
    const size = Number(view.db.pragma("page_size", { simple: true }));
    requireSafe(bavail * bsize >= pages * size);
    const file = join(root, "app.db");
    await view.db.backup(file);
    const files = await inventory(source, root);
    const config = settings(source, root);
    assertSame(config, settings(root));
    const copy = new Database(file, { fileMustExist: true });
    let purgedInterestSignals = 0;
    try {
      check(copy);
      assertSame([...counts], [...userCounts(copy)]);
      ({ purgedInterestSignals } = rebind(copy, files, source, root));
    } finally {
      copy.close();
    }
    function validate(db: Database.Database) {
      check(db);
      const actual = userCounts(db);
      for (const [name, count] of counts) {
        // A preceding journal may add migrations, never drop user rows.
        // Legacy interest_signals with non-canonical path attachment tokens
        // are deterministically purged by interest_pdf_changed during rebind.
        const after = actual.get(name);
        requireSafe(
          after !== undefined &&
            (name === "__drizzle_migrations"
              ? after >= count
              : name === "interest_signals"
                ? after === count - purgedInterestSignals
                : after === count),
        );
      }
    }
    const unchanged = async () => {
      assertSame(files, await inventory(root));
      assertSame(files, await inventory(source));
      assertSame(config, settings(source));
      assertSame(hashes, await databaseHashes(join(source, "app.db"), wal));
      assertSame(selection, originalLibrary(original));
      requireSafe(view.unchanged());
    };
    return { fresh: false, validate, unchanged };
  } finally {
    view.close();
  }
}

function publish(source: string, destination: string) {
  renameSync(source, destination);
  // The rename is the commit point. Never report a rollback or remove
  // the selected copy if the volume does not support a directory flush.
  try {
    sync(dirname(destination));
  } catch {
    console.warn("文库入口已切换，目录同步未完成。");
  }
}

// A missing requested file is recoverable only inside the already published
// generation. Never create that database or modify the active one to test it.
async function retireMissingRequest(root: string, active: string, target: string) {
  const request = join(root, "next-library");
  const before = regular(request);
  const selected = join(root, active);
  const missing = join(root, target);
  await locked(root, () => {
    validateDatabase(selected);
    const view = readDb(selected);
    try {
      check(view.db);
      requireCurrent(view.db);
      const after = regular(request);
      requireSafe(
        before.dev === after.dev && before.ino === after.ino && before.ctimeMs === after.ctimeMs &&
          pointer(root) === active && managedSelection(root, "next-library") === target &&
          publishedRoot(dirname(root)) === root && view.unchanged() &&
          !markerExists(directory(missing), "app.db"),
      );
      renameSync(request, join(root, ".failed-" + randomUUID()));
      sync(root);
    } finally {
      view.close();
    }
  });
}

// Rust only proposes a directory. Recheck its identity in the engine before
// opening anything writable. Serialize competing launches through publication.
export async function prepareDesktopLibrary() {
  const original = directory(process.env.OPENFOLIO_ORIGINAL_ROOT!);
  const root = process.env.OPENFOLIO_LIBRARY_ROOT!;
  const data = process.env.FOLIO_DATA_DIR!;
  const versions = join(original, currentGeneration);
  const id = basename(root);
  requireSafe(
    !process.env.FOLIO_DB_PATH && dirname(root) === versions && /^[a-f0-9]{32}$/.test(id),
  );
  mkdirSync(versions, { recursive: true, mode: 0o700 });
  const gate = lockLibrary(versions);
  let pending: string | undefined;
  try {
    const entry = join(versions, "entry");
    const published = markerExists(versions, "entry");
    let verify: Awaited<ReturnType<typeof capture>> | undefined;
    let active: string | undefined;
    if (!published) {
      requireSafe(data === root);
      mkdirSync(root, { mode: 0o700 });
      directory(root);
      verify = await capture(original, root);
      durable(join(root, "active-library"), "base");
    } else {
      requireSafe(marker(entry, "current") === id);
      active = pointer(root);
      if (markerExists(root, "next-library")) {
        const target = managedSelection(root, "next-library");
        const requested = target === "base" ? "" : target;
        // A newer request may have replaced the one seen by the shell.
        requireSafe(join(root, requested) === data);
        if (requested && requested !== active && !markerExists(directory(data), "app.db")) {
          await retireMissingRequest(root, active, requested);
          throw Error("Missing requested library. Reopen to use the previous selection.");
        }
        requireSafe(pointer(root, "next-library") === requested);
        pending = requested;
      }
      requireSafe(join(root, pending ?? active) === data);
      validateDatabase(data);
    }
    const filename = join(data, "app.db");
    const repo = openRepository(filename, {
      desktop: verify ? (verify.fresh ? "new" : "captured") : "existing",
    });
    try {
      repo.health();
      verify?.validate(repo.client);
      requireCurrent(repo.client);
      if (verify && !verify.fresh) {
        // Session idempotency results and wake times belong to the old engine.
        repo.client.exec("DELETE FROM desk_board_ops; DELETE FROM platform_due");
        freezeCopiedWork(repo.client);
      }
      if (pending !== undefined) {
        check(repo.client);
        rebind(repo.client, await inventory(data), data, data);
      }
    } catch (error) {
      repo.close();
      throw error;
    }
    const identity = regular(filename);
    const revision = repo.client.pragma("data_version", { simple: true });
    const confirm = () => {
      validateDatabase(data);
      const [checkpoint] = repo.client.pragma("wal_checkpoint(FULL)") as {
        busy: number;
      }[];
      requireSafe(!checkpoint.busy);
      sync(filename);
      const file = regular(filename);
      requireSafe(
        file.dev === identity.dev &&
          file.ino === identity.ino &&
          repo.client.pragma("data_version", { simple: true }) === revision,
      );
    };
    return {
      repo,
      abort() {
        repo.close();
        gate.close();
      },
      async activate() {
        try {
          requireSafe(
            gate.inTransaction && (!published || marker(entry, "current") === id),
          );
          if (verify) {
            const temp = join(versions, ".current-" + randomUUID());
            // Publish the directory in one rename. A missing/damaged file
            // inside an existing entry is never mistaken for first use.
            mkdirSync(temp, { mode: 0o700 });
            durable(join(temp, "current"), id);
            sync(temp);
            sync(root);
            sync(versions);
            await verify.unchanged();
            confirm();
            requireSafe(pointer(root) === "" && !markerExists(versions, "entry"));
            publish(temp, entry);
          } else if (pending !== undefined) {
            await locked(root, () => {
              confirm();
              requireSafe(
                pointer(root) === active && pointer(root, "next-library") === pending,
              );
              publish(join(root, "next-library"), join(root, "active-library"));
            });
          } else requireSafe(join(root, pointer(root)) === data);
        } finally {
          gate.close();
        }
      },
    };
  } catch (error) {
    try {
      // A damaged import/restore must not trap every subsequent cold start.
      // Archive only this failed request. Retain both libraries and the old selection.
      if (pending !== undefined)
        await locked(root, () => {
          if (marker(root, "next-library") === (pending || "base"))
            renameSync(join(root, "next-library"), join(root, ".failed-" + randomUUID()));
        });
    } finally {
      gate.close();
    }
    throw error;
  }
}
