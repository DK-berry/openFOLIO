import { beforeV019, beforeV018, beforeV017, beforeV016, beforeV015, beforeLocale, beforeBoard, beforePlatform, beforeWork } from "./legacy-schema";
import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openRepository } from "@/server/db";
import { editDesk, snapshot } from "@/server/db/desk";
import { readBoard, organizeBoard } from "@/server/desk/board";
import { figureClip } from "@/server/gallery";
import { storeClip } from "@/server/clips/storage";
import { importRequest } from "@/server/import-legacy/api";
import { prepareDesktopLibrary } from "@/server/db/desktop-library";
import {
  activate,
  cleanupCopies,
  listCopies,
  rollback,
  stage,
} from "@/server/import-legacy";
import { restoreDesktopBackup, runBackup, updateBackupSettings } from "@/server/backup";

const space = vi.hoisted(() => ({ full: false, denied: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync: (path: string, options?: { throwIfNoEntry: false }) => {
      if (space.denied && path === space.denied)
        throw Object.assign(Error("permission denied"), { code: "EACCES" });
      return options ? fs.lstatSync(path, options) : fs.lstatSync(path);
    },
    statfsSync: (path: string) =>
      space.full ? { bavail: 0, bsize: 4096 } : fs.statfsSync(path),
  };
});

let temp: string, original: string, versions: string, current: string, root: string;
const hash = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const db = (dir: string) => join(dir, "app.db");
const marker = (name = "active-library") => readFileSync(join(root, name), "utf8");
function plan(id = randomBytes(16).toString("hex"), child = "") {
  root = join(versions, id);
  vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", root);
  vi.stubEnv("FOLIO_DATA_DIR", join(root, child));
}
beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), "offline-upgrade-")));
  original = join(temp, "original");
  mkdirSync(original);
  versions = join(original, "v0.19");
  current = join(versions, "entry", "current");
  vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", original);
  vi.stubEnv("FOLIO_CLOUD_STORAGE_DIR", join(temp, "cloud"));
  vi.stubEnv("FOLIO_DB_PATH", "");
  plan();
});
afterEach(() => {
  space.full = false;
  space.denied = "";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(temp, { recursive: true, force: true });
});

function seed() {
  const repo = openRepository(db(original));
  beforeWork(repo.client);
  repo.client.exec(
    "DROP TRIGGER desk_pdf_changed; DROP TABLE desk_entries; DROP TABLE desk_state;" +
      "DROP TABLE reader_workspace; DROP TABLE library_views; DROP INDEX recent_reading;" +
      "CREATE TABLE custom_history(id INTEGER PRIMARY KEY); INSERT INTO custom_history VALUES(1)",
  );
  repo.close();
}
async function start() {
  const launch = await prepareDesktopLibrary();
  await launch.activate();
  return launch.repo;
}

it("requires the shell's health confirmation, serializes first launch and never repopulates a lost selection", async () => {
  const first = await prepareDesktopLibrary();
  expect(existsSync(current)).toBe(false);
  expect(existsSync(db(original))).toBe(false);
  await expect(prepareDesktopLibrary()).rejects.toMatchObject({ code: "SQLITE_BUSY" });
  first.abort();
  expect(existsSync(current)).toBe(false);
  plan();
  (await start()).close();
  expect(readFileSync(current, "utf8")).toBe(basename(root));
  rmSync(db(root));
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(existsSync(db(root))).toBe(false);
  rmSync(current);
  plan();
  await expect(prepareDesktopLibrary()).rejects.toThrow();
});

it("rejects direct writes and rolls back library_views on the recent_reading conflict", async () => {
  seed();
  const file = db(original);
  const legacy = new Database(file);
  legacy.exec("CREATE TABLE recent_reading(v TEXT)");
  legacy.close();
  const before = hash(file);
  expect(() => openRepository(file)).toThrow(/upgrade/);
  await expect(prepareDesktopLibrary()).rejects.toThrow(/recent_reading/);
  expect(hash(file)).toBe(before);
  expect(existsSync(current)).toBe(false);
  const failed = new Database(db(root), { readonly: true });
  expect(
    failed.prepare("SELECT 1 FROM sqlite_schema WHERE name='library_views'").get(),
  ).toBeUndefined();
  failed.close();
});

it("checks unlisted user tables after migration, even when SQLite is structurally sound", async () => {
  seed();
  const legacy = new Database(db(original));
  legacy.exec(
    "CREATE TRIGGER lose_history BEFORE INSERT ON research_profile BEGIN DELETE FROM custom_history; END",
  );
  legacy.close();
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(existsSync(current)).toBe(false);
});

it("rejects a torn WAL instead of exposing the older, healthy main DB", async () => {
  const live = join(temp, "writer");
  const writer = openRepository(db(live));
  writer.client.pragma("wal_checkpoint(TRUNCATE)");
  writer.client.exec("UPDATE research_profile SET markdown='WAL only'");
  copyFileSync(db(live), db(original));
  const wal = readFileSync(db(live) + "-wal");
  writer.close();
  writeFileSync(db(original) + "-wal", wal.subarray(0, -1));
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(existsSync(current)).toBe(false);
});

it("retains the source and allows a clean retry after low space", async () => {
  seed();
  const before = hash(db(original));
  space.full = true;
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(hash(db(original))).toBe(before);
  expect(existsSync(current)).toBe(false);
  space.full = false;
  plan();
  (await start()).close();
  expect(hash(db(original))).toBe(before);
});

it.each(["database", "attachment", "selection", "copy"])(
  "rejects concurrent changes to the %s before publication",
  async (fault) => {
    seed();
    mkdirSync(join(original, "clips"));
    writeFileSync(join(original, "clips/doc"), "source");
    const launch = await prepareDesktopLibrary();
    if (fault === "database") {
      const writer = new Database(db(original));
      writer.exec("INSERT INTO custom_history VALUES (2)");
      writer.close();
    } else if (fault === "selection") {
      writeFileSync(join(original, "active-library"), "restored-" + randomUUID());
    } else
      writeFileSync(join(fault === "copy" ? root : original, "clips/doc"), "changed");
    await expect(launch.activate()).rejects.toThrow();
    launch.repo.close();
    expect(existsSync(current)).toBe(false);
  },
);

it.each([
  "missing",
  "hash",
  "absolute",
  "hardlink",
  "symlink",
  "corrupt",
  "orphan",
  "journal",
])("fails closed on %s without publishing an empty database", async (fault) => {
  seed();
  const file = db(original);
  const pdf = join(original, "pdfs", "doc.pdf");
  mkdirSync(join(original, "pdfs"));
  writeFileSync(pdf, "%PDF-1.7 sample");
  const legacy = new Database(file);
  legacy
    .prepare(
      "INSERT INTO papers(id,title,unique_key,external_url,pdf_status,pdf_path,metadata_json,created_at,updated_at) VALUES('p','p','p','https://example.org','ready',?,?,'','')",
    )
    .run(
      fault === "absolute" ? join(temp, "outside.pdf") : pdf,
      JSON.stringify({ pdfSha256: hash(pdf) }),
    );
  legacy.close();
  if (fault === "missing") rmSync(pdf);
  if (fault === "hash") writeFileSync(pdf, "%PDF-1.7 change");
  if (fault === "hardlink") linkSync(pdf, join(temp, "alias.pdf"));
  if (fault === "symlink") symlinkSync(temp, join(original, "clips"), "junction");
  if (fault === "corrupt") writeFileSync(file, "invalid database");
  if (fault === "orphan") rmSync(file);
  if (fault === "journal") writeFileSync(file + "-journal", "interrupted");
  const before = existsSync(file) && hash(file);
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(existsSync(current)).toBe(false);
  expect(existsSync(file) && hash(file)).toBe(before);
});

it("returns to the previous selection after a failed import launch and retains the failed copy", async () => {
  (await start()).close();
  const source = join(temp, "prior");
  openRepository(db(source)).close();
  const { runId } = await stage(source, root);
  await activate(root, runId);
  const id = basename(root);
  const child = marker("next-library");
  const candidate = db(join(root, child));
  writeFileSync(candidate, "corrupt");
  plan(id, child);
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(marker()).toBe("base");
  expect(readFileSync(candidate, "utf8")).toBe("corrupt");
  expect(existsSync(join(root, "next-library"))).toBe(false);
  plan(id);
  (await start()).close();
});

it("archives only a missing pending database, restarts on the intact selection and permits a new import", async () => {
  const prior = priorDesktop(false, "v0.18");
  const history = fingerprint(prior.versions);
  (await start()).close();
  const id = basename(root);
  const source = join(temp, "incoming");
  const incoming = openRepository(db(source));
  incoming.client.exec("UPDATE research_profile SET markdown='incoming'");
  incoming.close();
  const first = await stage(source, root);
  await activate(root, first.runId);
  const child = marker("next-library");
  const activeHash = hash(db(root));
  const candidate = join(root, child);
  renameSync(db(candidate), join(candidate, "retained"));
  const remains = fingerprint(candidate);
  plan(id, child);
  await expect(prepareDesktopLibrary()).rejects.toThrow();
  expect(marker()).toBe("base");
  expect(hash(db(root))).toBe(activeHash);
  expect(fingerprint(candidate)).toEqual(remains);
  expect(existsSync(join(root, "next-library"))).toBe(false);
  expect(readdirSync(root).filter((n) => n.startsWith(".failed-")).map((n) => marker(n))).toEqual([child]);
  const profile = "SELECT markdown FROM research_profile";
  plan(id);
  for (let attempt = 0; attempt < 2; attempt++) {
    const active = await start();
    expect(active.client.prepare(profile).pluck().get()).toBe("v0.18base");
    active.close();
  }
  const retry = await stage(source, root);
  await activate(root, retry.runId);
  const next = marker("next-library");
  await expect(prepareDesktopLibrary()).rejects.toThrow(); // a stale shell still points to base
  expect(marker("next-library")).toBe(next);
  plan(id, next);
  const restored = await start();
  expect(restored.client.prepare(profile).pluck().get()).toBe("incoming");
  restored.close();
  expect(fingerprint(candidate)).toEqual(remains);
  expect(fingerprint(prior.versions)).toEqual(history);
});

it.each(["missing active", "corrupt active", "invalid marker", "missing directory", "symlink", "denied", "stale path"])(
  "does not cancel a request when the missing-copy diagnosis is unsafe (%s)",
  async (fault) => {
    (await start()).close();
    const source = join(temp, "prior");
    openRepository(db(source)).close();
    const { runId } = await stage(source, root);
    await activate(root, runId);
    const child = marker("next-library");
    const target = join(root, child);
    renameSync(db(target), join(temp, "kept"));
    if (fault === "missing active") renameSync(db(root), join(temp, "active"));
    if (fault === "corrupt active") writeFileSync(db(root), "not a database");
    if (fault === "invalid marker") writeFileSync(join(root, "next-library"), "../old");
    if (fault === "missing directory") renameSync(target, join(temp, "aside"));
    if (fault === "symlink") {
      renameSync(target, join(temp, "aside"));
      symlinkSync(join(temp, "aside"), target, "junction");
    }
    if (fault === "denied") space.denied = db(target);
    const before = marker("next-library");
    plan(basename(root), fault === "stale path" ? "" : child);
    await expect(prepareDesktopLibrary()).rejects.toThrow();
    expect(marker("next-library")).toBe(before);
    expect(marker()).toBe("base");
    expect(readdirSync(root).some((n) => n.startsWith(".failed-"))).toBe(false);
  },
);

it("stages import, restore and rollback in the selected generation and protects pending and preceding copies", async () => {
  seed();
  const source = join(temp, "import");
  openRepository(db(source)).close();
  const initial = await start();
  const id = basename(root);
  const { runId } = await stage(source, root);
  const child = "restored-" + runId;
  await activate(root, runId);
  expect(marker()).toBe("base");
  expect(marker("next-library")).toBe(child);
  expect((await cleanupCopies(root, { ids: [child], confirm: true })).deletedIds).toEqual(
    [],
  );
  initial.close();
  plan(id, child);
  (await start()).close();
  expect(marker()).toBe(child);
  await rollback(root, runId);
  expect(marker()).toBe(child);
  plan(id);
  (await start()).close();
  expect(marker()).toBe("base");
  vi.stubGlobal("openfolio", { keys: { backup: randomBytes(32).toString("hex") } });
  mkdirSync(join(temp, "cloud"));
  const restore = async () => {
    const targetDir = join(temp, randomUUID());
    mkdirSync(targetDir);
    await updateBackupSettings({ targetDir });
    const { snapshot } = await runBackup();
    return (await restoreDesktopBackup(snapshot)).library;
  };
  const first = await restore();
  expect(marker()).toBe("base");
  plan(id, first);
  (await start()).close();
  const second = await restore();
  expect(marker()).toBe(first);
  plan(id, second);
  (await start()).close();
  expect(marker()).toBe(second);
  expect((await listCopies(root)).copies.find((c) => c.id === first)?.protectReason).toBe(
    "rollback_chain",
  );
  expect(existsSync(join(original, "active-library"))).toBe(false);
});

function priorDesktop(restored: boolean, version = "v0.10") {
  if (!existsSync(db(original))) seed();
  const versions = join(original, version);
  const id = randomBytes(16).toString("hex");
  const entry = join(versions, "entry");
  const base = join(versions, id);
  const child = "restored-" + randomUUID();
  const backup = join(base, child);
  mkdirSync(entry, { recursive: true });
  mkdirSync(backup, { recursive: true });
  writeFileSync(join(entry, "current"), id);
  writeFileSync(join(base, "active-library"), restored ? child : "base");
  writeFileSync(join(backup, ".previous-library"), "base");
  for (const [dir, label] of [
    [base, "base"],
    [backup, "restored"],
  ]) {
    const fixture = join(temp, "fixture-" + version, label);
    const repo = openRepository(db(fixture));
    if (version === "v0.18") {
      beforeV019(repo.client);
      repo.client.exec("INSERT INTO platform_due VALUES('social',12345)");
    } else if (version === "v0.17") {
      beforeV018(repo.client);
      repo.client.exec("INSERT INTO platform_due VALUES('social',12345)");
    } else if (version === "v0.16") {
      beforeV017(repo.client);
      repo.client.exec("INSERT INTO platform_due VALUES('social',12345)");
    } else if (version === "v0.15") {
      beforeV016(repo.client);
      repo.client.exec("INSERT INTO platform_due VALUES('social',12345)");
    } else if (version === "v0.14") {
      beforeV015(repo.client);
      repo.client.exec("INSERT INTO platform_due VALUES('social',12345)");
    } else if (version === "v0.13") {
      beforeLocale(repo.client);
      repo.client.exec("INSERT INTO platform_due VALUES('social',12345)");
    } else if (version === "v0.12") beforePlatform(repo.client);
    else if (version === "v0.11") beforeBoard(repo.client);
    else beforeWork(repo.client);
    repo.client.prepare("UPDATE research_profile SET markdown=?").run(version + label);
    repo.client.exec(`
      INSERT INTO jobs(id,kind,status,payload_json,run_at,created_at,updated_at)
      VALUES ('pending','radar','pending','{}','','',''),('finished','radar','succeeded','{}','','','');
      INSERT INTO research_automations(id,kind,enabled,schedule_json,condition_json,updated_at)
      VALUES ('automatic','radar',1,'{}','{}','');
    `);
    repo.close();
    copyFileSync(db(fixture), db(dir));
  }
  return { base, backup, entry, versions, child };
}

function olderDesktop(version: string, restored = false) {
  if (version === "v0.18") return priorDesktop(restored, "v0.17");
  if (version === "v0.17") return priorDesktop(false, "v0.16");
  if (version === "v0.16") return priorDesktop(false, "v0.15");
  if (version === "v0.15") return priorDesktop(false, "v0.14");
  if (version === "v0.14") return priorDesktop(false, "v0.13");
  if (version === "v0.13") return priorDesktop(false, "v0.12");
  if (version === "v0.12") return priorDesktop(false, "v0.11");
  if (version === "v0.11") return priorDesktop(restored);
}

function fingerprint(dir: string) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((file) => {
      const path = join(file.parentPath, file.name);
      return [path, file.isFile() ? hash(path) : ""];
    })
    .sort();
}

it("uses only direct generation roots, even with a newer private library nearby", async () => {
  const privateRoot = join(temp, "separate");
  const other = priorDesktop(true, "v0.18");
  mkdirSync(privateRoot);
  renameSync(other.versions, join(privateRoot, "v0.18"));
  const before = fingerprint(privateRoot);
  const selected = priorDesktop(true, "v0.16");
  const prior = fingerprint(selected.versions);
  const upgraded = await start();
  expect(upgraded.client.prepare("SELECT markdown FROM research_profile").pluck().get()).toBe("v0.16restored");
  upgraded.close();
  expect(fingerprint(privateRoot)).toEqual(before);
  expect(fingerprint(selected.versions)).toEqual(prior);
});

it("does not publish a stale snapshot if the old service commits while health is pending", async () => {
  const prior = priorDesktop(true, "v0.18");
  const launch = await prepareDesktopLibrary();
  const old = new Database(db(prior.backup));
  old.exec("UPDATE research_profile SET markdown='late edit'");
  old.close();
  const committed = fingerprint(prior.versions);
  await expect(launch.activate()).rejects.toThrow();
  launch.repo.close();
  expect(existsSync(current)).toBe(false);
  plan();
  const retried = await start();
  expect(retried.client.prepare("SELECT markdown FROM research_profile").pluck().get()).toBe("late edit");
  retried.close();
  expect(fingerprint(prior.versions)).toEqual(committed);
});

it.each([
  ["v0.10", false],
  ["v0.10", true],
  ["v0.11", false],
  ["v0.11", true],
  ["v0.12", false],
  ["v0.12", true],
  ["v0.13", false],
  ["v0.13", true],
  ["v0.14", false],
  ["v0.14", true],
  ["v0.15", false],
  ["v0.15", true],
  ["v0.16", false],
  ["v0.16", true],
  ["v0.17", false],
  ["v0.17", true],
  ["v0.18", false],
  ["v0.18", true],
] as const)(
  "selects the exact %s library (restored=%s) and preserves the rollback pair",
  async (version, restored) => {
    const older = olderDesktop(version, !restored);
    const ui = join(original, "ui-preferences.v1.json");
    const saved = JSON.stringify({ v: 1, preference: "en-US" });
    writeFileSync(ui, saved);
    const untouched = older && fingerprint(older.versions);
    const prior = priorDesktop(restored, version);
    const expected = version + (restored ? "restored" : "base");
    const snapshot = fingerprint(prior.versions);
    const legacy = hash(db(original));
    const active = restored ? prior.backup : prior.base;
    expect(() => openRepository(db(active))).toThrow();
    await expect(
      cleanupCopies(prior.base, { ids: [prior.child], confirm: true }),
    ).rejects.toThrow();
    const repo = await start();
    expect(readFileSync(ui, "utf8")).toBe(saved);
    expect(existsSync(join(root, "ui-preferences.v1.json"))).toBe(false);
    expect(repo.client.prepare("SELECT COUNT(*) FROM platform_due").pluck().get()).toBe(0);
    for (const old of ["v0.17", "v0.18"])
      expect(() => repo.client.prepare("UPDATE engine_generation SET generation=?").run(old)).toThrow(/CHECK/);
    const profile = "SELECT markdown FROM research_profile";
    expect(repo.client.prepare(profile).pluck().get()).toBe(expected);
    expect(
      repo.client.prepare("SELECT generation FROM engine_generation").pluck().get(),
    ).toBe("v0.19");
    expect(
      repo.client.prepare("SELECT COUNT(*) FROM __drizzle_migrations").pluck().get(),
    ).toBe(20);
    expect(
      repo.client
        .prepare("SELECT object_id FROM work_holds WHERE kind='job'")
        .pluck()
        .all(),
    ).toEqual(["pending"]);
    expect(
      repo.client.prepare("SELECT jobs_paused FROM workspace_state").pluck().get(),
    ).toBe(1);
    expect(
      repo.client.prepare("SELECT enabled FROM research_automations").pluck().get(),
    ).toBe(0);
    vi.stubGlobal("folioRepository", repo);
    vi.stubGlobal("openfolio", { keys: {}, native: vi.fn() });
    const action = (op: string, payload?: unknown) =>
      importRequest(
        op,
        new Request("http://localhost/api/import", {
          method: payload ? "POST" : "GET",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
    const status = await (await action("status")).json();
    expect(status).toMatchObject({
      rollbackAvailable: false,
      jobsPaused: true,
      pendingReview: 1,
    });
    expect((await action("rollback", { runId: status.runId })).status).toBe(409);
    expect((await action("resume", { runId: status.runId, confirm: true })).status).toBe(
      200,
    );
    expect((await (await action("status")).json()).pendingReview).toBe(1);
    repo.client.exec("UPDATE research_profile SET markdown='new only'");
    repo.close();
    expect(fingerprint(prior.versions)).toEqual(snapshot);
    expect(hash(db(original))).toBe(legacy);
    const old = new Database(db(active), { readonly: true });
    expect(old.prepare(profile).pluck().get()).toBe(expected);
    if (older) expect(fingerprint(older.versions)).toEqual(untouched);
    old.close();
    const reopened = await start();
    expect(reopened.client.prepare(profile).pluck().get()).toBe("new only");
    expect(
      reopened.client.prepare("SELECT jobs_paused FROM workspace_state").pluck().get(),
    ).toBe(0);
    reopened.close();
  },
);

for (const version of ["v0.10", "v0.11", "v0.12", "v0.13", "v0.14", "v0.15", "v0.16", "v0.17", "v0.18"]) {
  it.each([
    "orphan",
    "current",
    "pending",
    "active",
    "missing",
    "journal",
    "future",
    "symlink",
  ])(`never falls through to an older library for an invalid ${version} %s`, async (fault) => {
    const older = olderDesktop(version);
    const untouched = older && fingerprint(older.versions);
    const prior = priorDesktop(true, version);
    if (fault === "orphan") rmSync(prior.entry, { recursive: true });
    if (fault === "current") writeFileSync(join(prior.entry, "current"), "../old");
    if (fault === "pending") writeFileSync(join(prior.base, "next-library"), "base");
    if (fault === "active") rmSync(join(prior.base, "active-library"));
    if (fault === "missing") rmSync(db(prior.backup));
    if (fault === "symlink") {
      rmSync(prior.backup, { recursive: true });
      symlinkSync(original, prior.backup, "junction");
    }
    if (fault === "journal" || fault === "future") {
      const old = new Database(db(prior.backup));
      old.exec(
        fault === "journal"
          ? "UPDATE __drizzle_migrations SET hash=lower(hex(randomblob(32))) WHERE created_at=1797490010000"
          : "INSERT INTO __drizzle_migrations(hash,created_at) VALUES(lower(hex(randomblob(32))),1797490020000)",
      );
      old.close();
    }
    const before = hash(db(original));
    await expect(prepareDesktopLibrary()).rejects.toThrow();
    expect(existsSync(current)).toBe(false);
    expect(hash(db(original))).toBe(before);
    if (older) expect(fingerprint(older.versions)).toEqual(untouched);
  });

  it.each(["selection", "generation", "pending"])(
    `revalidates both ${version} selectors before publishing after %s changes`,
    async (change) => {
      const prior = priorDesktop(true, version);
      const launch = await prepareDesktopLibrary();
      if (change === "selection") writeFileSync(join(prior.base, "active-library"), "base");
      if (change === "generation")
        writeFileSync(join(prior.entry, "current"), "a".repeat(32));
      if (change === "pending") writeFileSync(join(prior.base, "next-library"), "base");
      await expect(launch.activate()).rejects.toThrow();
      launch.repo.close();
      expect(existsSync(current)).toBe(false);
    },
  );
}

it.each([
  "marker",
  "journal",
  "missing_table",
  "replaced",
  "gallery",
  "board",
  "ops",
  "column",
  "due",
  "reading_plans",
  "reading_plan_rows",
  "feedback_binding",
  "suggestion_binding",
  "interest_overrides",
  "interest_signals",
  "interest_settings",
])(
  "does not adopt a published database with a broken 0.19 %s",
  async (fault) => {
    const current = await start();
    if (fault === "due") current.client.exec("DROP TABLE platform_due");
    if (fault === "reading_plans") {
      current.client.exec(
        "DROP TABLE reading_plan_rows_v2; DROP TABLE reading_plan_receipts_v2; DROP TABLE reading_plan_requests_v2; DROP TABLE reading_plans_v2;",
      );
    }
    if (fault === "reading_plan_rows") current.client.exec("DROP TABLE reading_plan_rows_v2");
    if (fault.startsWith("interest_")) current.client.exec("DROP TABLE " + fault);
    if (fault === "feedback_binding") current.client.exec("DROP TABLE memory_feedback_directions");
    if (fault === "suggestion_binding") current.client.exec("DROP TABLE memory_suggestion_directions");
    if (fault === "marker") current.client.exec("DELETE FROM engine_generation");
    if (fault === "journal")
      current.client.exec(
        "UPDATE __drizzle_migrations SET hash=lower(hex(randomblob(32))) WHERE created_at=1797490019000",
      );
    if (fault === "missing_table") current.client.exec("DROP TABLE work_receipts");
    if (fault === "replaced") beforeV019(current.client);
    if (fault === "gallery") current.client.exec("DROP TABLE figure_clip_meta");
    if (fault === "board") current.client.exec("DROP TABLE desk_board_state");
    if (fault === "ops") current.client.exec("DROP TABLE desk_board_ops");
    if (fault === "column") current.client.exec("ALTER TABLE desk_entries DROP COLUMN clip_id");
    current.close();
    const before = hash(db(root));
    expect(() => openRepository(db(root))).toThrow();
    await expect(prepareDesktopLibrary()).rejects.toThrow();
    expect(hash(db(root))).toBe(before);
    expect(marker()).toBe("base");
  },
);

function workFixture(client: Database.Database) {
  client.exec(`
    INSERT INTO jobs(id,kind,status,payload_json,run_at,created_at,updated_at)
      VALUES ('download','download','running','{"paperId":"sample"}','','','');
    INSERT INTO work_items(id,request_id,request_hash,library_scope,spec_json,state,route_digest,created_at,updated_at)
      VALUES ('pending','new','a','old','{}','needs_you','provider','',''),
             ('done','prior','b','old','{}','delivered',NULL,'','');
    INSERT INTO work_steps(item_id,step_key,position,kind,label,state,lease_epoch,lease_until,output_json,updated_at)
      VALUES ('pending','step',0,'verify','Verify','running',3,9999999999999,'{"temporary":true}','');
    INSERT INTO work_usage(item_id,step_key,lease_epoch,state,tokens)
      VALUES ('pending','step',3,'reserved',123);
    INSERT INTO work_gates(id,item_id,step_key,state,view_json,input_digest)
      VALUES ('open','pending','step','open','{"state":"open"}','a'),
             ('prior','pending','step','resolved','{"state":"resolved"}','b');
    INSERT INTO work_receipts(request_id,item_id,request_hash,gate_id,receipt_json,created_at)
      VALUES ('decision','pending','b','prior','{}','');
    INSERT INTO work_events(item_id,kind,summary,created_at)
      VALUES (NULL,'paper.changed','ephemeral',''), ('done','delivered','kept','');
    INSERT INTO research_artifacts(id,kind,title,summary,markdown,paper_ids_json,created_at,updated_at)
      VALUES ('artifact','evidence_table','Title','Summary','Text','[]','','');
    INSERT INTO artifact_editions(series_id,edition,artifact_id,input_digest)
      VALUES ('done',1,'artifact','receipt');
    INSERT INTO artifact_evidence(artifact_id,ordinal,paper_id,input_digest,source_json)
      VALUES ('artifact',1,'sample','source','{"page":2}');
    INSERT INTO watch_bindings(id,name,source_type,source_id,scope_digest,schedule,cursor,last_checked_at,delta_json)
      VALUES ('watch','Scope','direction','sample','digest','daily',1,'','{"count":1}');
    INSERT INTO watch_members(watch_id,subject_id,digest)
      VALUES ('watch','sample','digest');
  `);
}

function expectSuspended(client: Database.Database) {
  const one = (sql: string) => client.prepare(sql).pluck().get();
  expect(
    client.prepare("SELECT kind,object_id FROM work_holds ORDER BY kind").all(),
  ).toEqual([
    { kind: "item", object_id: "pending" },
    { kind: "job", object_id: "download" },
    { kind: "watch", object_id: "watch" },
  ]);
  expect(one("SELECT jobs_paused FROM workspace_state")).toBe(1);
  expect(one("SELECT job_id FROM import_job_holds WHERE reviewed_at IS NULL")).toBe(
    "download",
  );
  expect(one("SELECT state FROM work_gates WHERE id='open'")).toBe("cancelled");
  expect(
    one("SELECT json_extract(view_json,'$.state') FROM work_gates WHERE id='open'"),
  ).toBe("cancelled");
  expect(one("SELECT state FROM work_gates WHERE id='prior'")).toBe("resolved");
  expect(one("SELECT request_id FROM work_receipts")).toBe("decision");
  expect(one("SELECT state FROM work_usage WHERE tokens=123")).toBe("unknown");
  expect(one("SELECT route_digest FROM work_items WHERE id='pending'")).toBeNull();
  expect(
    client.prepare("SELECT state,lease_until,output_json FROM work_steps").get(),
  ).toEqual({
    state: "unknown",
    lease_until: null,
    output_json: null,
  });
  expect(one("SELECT COUNT(*) FROM work_events WHERE item_id IS NULL")).toBe(0);
  expect(one("SELECT summary FROM work_events WHERE item_id='done'")).toBe("kept");
  expect(one("SELECT series_id FROM artifact_editions")).toBe("done");
  expect(one("SELECT json_extract(source_json,'$.page') FROM artifact_evidence")).toBe(2);
  expect(
    client.prepare("SELECT enabled,cursor,delta_json FROM watch_bindings").get(),
  ).toEqual({
    enabled: 0,
    cursor: 0,
    delta_json: "{}",
  });
  expect(one("SELECT COUNT(*) FROM watch_members")).toBe(0);
  expect(client.pragma("foreign_key_check")).toEqual([]);
}

it.each(["manual import", "encrypted restore"])(
  "freezes copied work without stripping accepted receipts and evidence during %s",
  async (method) => {
    const live = await start();
    const id = basename(root);
    const source = join(temp, "external");
    const from = method === "manual import" ? openRepository(db(source)) : live;
    workFixture(from.client);
    from.client.exec("INSERT INTO platform_due(name,due_at) VALUES('social',12345)");
    let runId: string;
    if (method === "manual import") {
      ({ runId } = await stage(source, root));
      await activate(root, runId);
    } else {
      vi.stubGlobal("openfolio", { keys: { backup: randomBytes(32).toString("hex") } });
      const targetDir = join(temp, "snapshots");
      mkdirSync(targetDir);
      await updateBackupSettings({ targetDir });
      const { snapshot } = await runBackup();
      runId = (await restoreDesktopBackup(snapshot)).library.slice(9);
    }
    expect(
      from.client.prepare("SELECT state FROM work_gates WHERE id='open'").pluck().get(),
    ).toBe("open");
    expect(from.client.prepare("SELECT enabled FROM watch_bindings").pluck().get()).toBe(
      1,
    );
    expect(from.client.prepare("SELECT COUNT(*) FROM work_holds").pluck().get()).toBe(0);
    if (from !== live) from.close();
    live.close();
    const selected = "restored-" + runId;
    expect(marker("next-library")).toBe(selected);
    plan(id, selected);
    const restored = await start();
    expectSuspended(restored.client);
    expect(restored.client.prepare("SELECT COUNT(*) FROM platform_due").pluck().get()).toBe(0);
    expect(
      restored.client
        .prepare("SELECT id FROM import_runs ORDER BY rowid DESC")
        .pluck()
        .get(),
    ).toBe(runId);
    restored.close();
    await rollback(root, runId);
    expect(marker("next-library")).toBe("base");
    plan(id);
    const prior = await start();
    if (method === "encrypted restore")
      expect(
        prior.client
          .prepare("SELECT state FROM work_gates WHERE id='open'")
          .pluck()
          .get(),
      ).toBe("open");
    prior.close();
  },
);

it.each(["0.10", "0.11", "0.12", "0.13", "0.14", "0.15", "0.16", "0.17", "0.18"])("migrates and pauses an authenticated %s snapshot only inside the restored copy", async (version) => {
  const legacy = join(temp, "prior-backup");
  const backup = openRepository(db(legacy));
  if (version === "0.18") beforeV019(backup.client);
  else if (version === "0.17") beforeV018(backup.client);
  else if (version === "0.16") beforeV017(backup.client);
  else if (version === "0.15") beforeV016(backup.client);
  else if (version === "0.14") beforeV015(backup.client);
  else if (version === "0.13") beforeLocale(backup.client);
  else if (version === "0.12") beforePlatform(backup.client);
  else if (version === "0.11") beforeBoard(backup.client);
  else beforeWork(backup.client);
  backup.client.exec(`
    INSERT INTO jobs(id,kind,status,payload_json,run_at,created_at,updated_at)
      VALUES ('old','radar','pending','{}','','','');
    UPDATE research_profile SET markdown='from backup';
  `);
  backup.close();
  vi.stubGlobal("openfolio", { keys: { backup: randomBytes(32).toString("hex") } });
  const targetDir = join(temp, "old-snapshots");
  mkdirSync(targetDir);
  vi.stubEnv("FOLIO_DATA_DIR", legacy);
  await updateBackupSettings({ targetDir });
  const { snapshot } = await runBackup();
  const before = hash(db(legacy));
  plan();
  (await start()).close();
  await updateBackupSettings({ targetDir });
  const { library } = await restoreDesktopBackup(snapshot);
  plan(basename(root), library);
  const restored = await start();
  expect(
    restored.client.prepare("SELECT markdown FROM research_profile").pluck().get(),
  ).toBe("from backup");
  expect(
    restored.client.prepare("SELECT generation FROM engine_generation").pluck().get(),
  ).toBe("v0.19");
  expect(
    restored.client
      .prepare("SELECT object_id FROM work_holds WHERE kind='job'")
      .pluck()
      .get(),
  ).toBe("old");
  expect(
    restored.client.prepare("SELECT jobs_paused FROM workspace_state").pluck().get(),
  ).toBe(1);
  restored.close();
  expect(hash(db(legacy))).toBe(before);
});

it("checks new work tables even when the imported source predates them", async () => {
  const source = join(temp, "old");
  const prior = openRepository(db(source));
  beforeWork(prior.client);
  prior.close();
  (await start()).close();
  const { runId } = await stage(source, root);
  const candidate = new Database(db(join(root, ".imports", runId, "candidate")));
  candidate.exec("INSERT INTO work_events(kind,created_at) VALUES('paper.added','')");
  candidate.close();
  await expect(activate(root, runId)).rejects.toThrow();
  expect(existsSync(join(root, "next-library"))).toBe(false);
});

it("refuses to initialize an unmanaged import or cleanup lock in an unversioned 0.10 library", async () => {
  const legacy = join(temp, "previous");
  const prior = openRepository(db(legacy));
  beforeWork(prior.client);
  prior.close();
  const before = fingerprint(legacy);
  const source = join(temp, "current");
  openRepository(db(source)).close();
  await expect(stage(source, legacy)).rejects.toThrow();
  await expect(listCopies(legacy)).rejects.toThrow();
  expect(fingerprint(legacy)).toEqual(before);
});

it.each(["manual import", "encrypted restore"])(
  "preserves manual gallery metadata, source cards, layout and drafts without replaying cached operations on %s",
  async (method) => {
    vi.stubEnv("FOLIO_DISABLE_LLM", "1");
    const live = await start();
    const source = method === "manual import" ? join(temp, "portable") : root;
    const from = source === root ? live : openRepository(db(source));
    vi.stubEnv("FOLIO_DATA_DIR", source);
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const path = storeClip("paper", bytes);
    from.client.exec(`
      INSERT INTO papers(id,title,unique_key,external_url,created_at,updated_at)
        VALUES('paper','研究记录','title:sample','https://example.org','','');
    `);
    from.client.prepare(`
      INSERT INTO highlights(id,paper_id,page,rects_json,text,color,created_at,updated_at,kind,image_path)
        VALUES('clip','paper',7,'[]','area','#fff','','','area',?)
    `).run(path);
    from.client.prepare(`
      INSERT INTO figure_clip_meta(highlight_id,clip_type,caption_zh,tags_json,caption_status,width,height,byte_size,mime_type,updated_at)
        VALUES('clip','chart','趋势对比','["趋势"]','manual',1,1,?,'image/png','')
    `).run(bytes.length);
    const desk = await editDesk(from, snapshot(from).revision, {
      action: "add", source: { paperId: "paper", clipId: "clip" },
    });
    const startBoard = readBoard(from).board;
    const arranged = await organizeBoard(from, {
      action: "draft_outline", requestId: "draft", expectedRevision: startBoard.revision,
    }, AbortSignal.timeout(1000));
    if (arranged instanceof Response) throw Error("Expected an offline outline");
    expect(arranged.createdSynthesisNode?.markdown).toContain("趋势对比");
    const cached = "SELECT COUNT(*) FROM desk_board_ops";
    expect(from.client.prepare(cached).pluck().get()).toBe(1);
    vi.stubEnv("FOLIO_DATA_DIR", root);
    let selected;
    if (method === "manual import") {
      const { runId } = await stage(source, root);
      await activate(root, runId);
      selected = "restored-" + runId;
    } else {
      vi.stubGlobal("openfolio", { keys: { backup: randomBytes(32).toString("hex") } });
      const targetDir = join(temp, "archives");
      mkdirSync(targetDir);
      await updateBackupSettings({ targetDir });
      selected = (await restoreDesktopBackup((await runBackup()).snapshot)).library;
    }
    expect(from.client.prepare(cached).pluck().get()).toBe(1);
    if (from !== live) from.close();
    live.close();
    plan(basename(root), selected);
    const restored = await start();
    expect(figureClip(restored, "clip")).toMatchObject({
      captionStatus: "manual", captionZh: "趋势对比", tags: ["趋势"],
      clipType: "chart", width: 1, height: 1, byteSize: bytes.length, page: 7,
    });
    expect(readFileSync(join(root, selected, path))).toEqual(bytes);
    expect(snapshot(restored).items).toEqual(desk.items);
    expect(readBoard(restored).board).toEqual(arranged.board);
    expect(restored.client.prepare(cached).pluck().get()).toBe(0);
    restored.close();
  },
);

it("imports a 0.11 desk without copying its generation marker or inventing a clip reference", async () => {
  const source = join(temp, "external");
  const old = openRepository(db(source));
  beforeBoard(old.client);
  old.client.exec(`
    INSERT INTO papers(id,title,unique_key,external_url,created_at,updated_at)
      VALUES('ref','Observations','title:ref','https://example.org','','');
    INSERT INTO desk_entries(id,paper_id,rank)
      VALUES('11111111-1111-4111-8111-111111111111','ref',1);
  `);
  old.close();
  const original = fingerprint(source);
  (await start()).close();
  const { runId } = await stage(source, root);
  await activate(root, runId);
  plan(basename(root), "restored-" + runId);
  const imported = await start();
  expect(imported.client.prepare("SELECT generation FROM engine_generation").pluck().get()).toBe("v0.19");
  expect(snapshot(imported).items).toMatchObject([{ paperId: "ref", changed: false }]);
  expect(snapshot(imported).items[0].clipId).toBeUndefined();
  expect(readBoard(imported).board.presentationOrder).toEqual(["11111111-1111-4111-8111-111111111111"]);
  imported.close();
  expect(fingerprint(source)).toEqual(original);
});

it.each(["generation", "work table", "prior ledger"])(
  "rejects a broken 0.11 %s even with a valid 0.10 fallback",
  async (fault) => {
    const older = priorDesktop(false);
    const prior = priorDesktop(true, "v0.11");
    const damaged = new Database(db(prior.backup));
    if (fault === "generation") damaged.exec("DELETE FROM engine_generation");
    if (fault === "work table") damaged.exec("DROP TABLE work_receipts");
    if (fault === "prior ledger")
      damaged.exec("DELETE FROM __drizzle_migrations WHERE created_at=1797490011000");
    damaged.close();
    const before = [fingerprint(older.versions), fingerprint(prior.versions)];
    await expect(prepareDesktopLibrary()).rejects.toThrow();
    expect(existsSync(current)).toBe(false);
    expect([fingerprint(older.versions), fingerprint(prior.versions)]).toEqual(before);
  },
);
