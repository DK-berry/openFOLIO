import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openRepository } from "@/server/db";
import { prepareDesktopLibrary } from "@/server/db/desktop-library";
import {
  activate,
  cleanupCopies,
  listCopies,
  rollback,
  stage,
} from "@/server/import-legacy";
import { restoreDesktopBackup, runBackup, updateBackupSettings } from "@/server/backup";

const space = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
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
  versions = join(original, "v0.10");
  current = join(versions, "entry", "current");
  vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", original);
  vi.stubEnv("FOLIO_CLOUD_STORAGE_DIR", join(temp, "cloud"));
  vi.stubEnv("FOLIO_DB_PATH", "");
  plan();
});
afterEach(() => {
  space.full = false;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(temp, { recursive: true, force: true });
});

function seed() {
  const repo = openRepository(db(original));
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
    } else writeFileSync(join(fault === "copy" ? root : original, "clips/doc"), "changed");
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
