import {
  check, durable, lockLibrary, managed, pointer, requestSwitch, requireWritableLocation, sync,
} from "../import-legacy/storage";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { prepareDesk } from "../db/desk-schema";
import { currentGeneration, generationLedger, requireCurrent } from "../import-legacy/generation";
import { freezeCopiedWork, scrubWorkSnapshot } from "../research/work/holds";
import { clipExtension } from "@/server/clips/storage";
import { existingRepository } from "../db";
import { scheduleDue, track } from "../lifecycle";
import { safeDownloadJob } from "@/server/pipeline/pdf";
import Database from "better-sqlite3";
import { createTarArchive, extractTarArchive, listTarEntries } from "./tar";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { z } from "zod";
import { AI_PROVIDER_IDS } from "@/server/ai/models";
import {
  getDataDir,
  getParsedDir,
  getPdfsDir,
  isValidPdfBuffer,
  parsedDocumentSchema,
} from "@/server/pipeline/pdf";

const HOUR = 3_600_000;
const FOLDER = "Folio-Backups";
const LATEST = "app-latest.sqlite";
const OWNED_SNAPSHOT = /^app-\d{8}-\d{6}\.sqlite(?:\.folio)?$/;
const COUNTS = {
  papers: "papers",
  notes: "notes",
  highlights: "highlights",
  collections: "paper_collections",
} as const;

export const backupSettingsPatch = z
  .strictObject({
    targetDir: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[^\x00-\x1f]+$/)
      .optional(),
    autoEnabled: z.boolean().optional(),
    intervalHours: z
      .int()
      .min(1)
      .max(24 * 365)
      .optional(),
    maxSnapshots: z.int().min(1).max(365).optional(),
  })
  .refine((value) => Object.keys(value).length > 0);

const summarySchema = z.object({
  backupAt: z.iso.datetime(),
  snapshot: z.string().regex(OWNED_SNAPSHOT),
  dbBytes: z.int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  copiedPdfs: z.int().nonnegative(),
  skippedPdfs: z.int().nonnegative(),
  totalPdfs: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
});
const runSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("success"),
    at: z.iso.datetime(),
    trigger: z.enum(["manual", "auto"]).optional(),
    summary: summarySchema,
  }),
  z.object({
    status: z.literal("error"),
    at: z.iso.datetime(),
    trigger: z.enum(["manual", "auto"]).optional(),
    error: z.string(),
  }),
]);
const configSchema = z.object({
  targetDir: z.string().nullable().optional(),
  autoEnabled: z.boolean().optional(),
  intervalHours: z
    .int()
    .min(1)
    .max(24 * 365)
    .default(24),
  maxSnapshots: z.int().min(1).max(365).default(7),
  lastAutoAttemptAt: z.iso.datetime().nullable().default(null),
  lastAutoSuccessAt: z.iso.datetime().nullable().default(null),
  nextDueAt: z.iso.datetime().nullable().default(null),
  skipReason: z.string().nullable().default(null),
  lastBackupAt: z.iso.datetime().nullable().default(null),
  lastStatus: z.enum(["success", "error"]).nullable().default(null),
  lastSummary: summarySchema.nullable().default(null),
  lastError: z.string().nullable().default(null),
  recentRuns: z.array(runSchema).max(10).default([]),
});

type BackupSettingsPatch = z.infer<typeof backupSettingsPatch>;
export type BackupSummary = z.infer<typeof summarySchema>;
type BackupRun = z.infer<typeof runSchema>;
type BackupConfig = Omit<
  z.infer<typeof configSchema>,
  "targetDir" | "autoEnabled"
> & {
  targetDir: string | null;
  autoEnabled: boolean;
};

export class BackupError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const runtime = globalThis as typeof globalThis & {
  folioBackup?: {
    run?: Promise<BackupSummary | null>;
    saving?: boolean;
    scheduled?: boolean;
  };
};
const state = (runtime.folioBackup ??= {});

function configPath() {
  return join(getDataDir(), "backup-config.json");
}

function databasePath() {
  return (
    process.env.FOLIO_DB_PATH?.trim() || join(getDataDir(), "app.db")
  );
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function entries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

async function directory(path: string, followLink = false) {
  try {
    const info = await (followLink ? stat(path) : lstat(path));
    if (!info.isDirectory())
      throw new BackupError("备份目录与现有文件或链接冲突");
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

async function readLocalFile(path: string) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await handle.stat()).isFile())
      throw new BackupError("备份源包含无效文件");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function optionalJson(path: string): Promise<unknown> {
  try {
    return JSON.parse((await readLocalFile(path)).toString("utf8"));
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function atomicFile(
  path: string,
  stage: (temp: string) => Promise<unknown>,
) {
  const temp = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    await stage(temp);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

function atomicWrite(path: string, contents: string | Buffer) {
  return atomicFile(path, (temp) =>
    writeFile(temp, contents, { flag: "wx", mode: 0o600, flush: true }),
  );
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}

async function detectBackupTargets() {
  const cloud =
    process.env.FOLIO_CLOUD_STORAGE_DIR?.trim() ||
    join(homedir(), "Library", "CloudStorage");
  const candidates: string[] = [];
  const accounts = await entries(cloud).catch(() => []);
  for (const account of accounts.sort((a, b) => a.name.localeCompare(b.name))) {
    if (account.isDirectory() && /^(OneDrive|iCloud Drive)(?:-|$)/i.test(account.name)) {
      candidates.push(join(cloud, account.name, FOLDER));
      continue;
    }
    if (!account.name.startsWith("GoogleDrive-") || !account.isDirectory())
      continue;
    for (const name of ["我的云端硬盘", "My Drive"]) {
      const drive = join(/* turbopackIgnore: true */ cloud, account.name, name);
      if (await directory(drive, true).catch(() => false))
        candidates.push(join(drive, FOLDER));
    }
  }
  if (!process.env.FOLIO_CLOUD_STORAGE_DIR?.trim()) {
    const home = homedir();
    for (const root of [
      join(home, "Library", "Mobile Documents", "com~apple~CloudDocs"),
      join(home, "iCloudDrive"), join(home, "Google Drive"), join(home, "OneDrive"),
      process.env.OneDrive, process.env.OneDriveCommercial, process.env.OneDriveConsumer,
    ]) {
      if (root && isAbsolute(root) && await directory(root, true).catch(() => false))
        candidates.push(join(root, FOLDER));
    }
  }
  return [...new Set(candidates)];
}

async function readConfig(candidates: string[]): Promise<BackupConfig> {
  const saved = configSchema.parse((await optionalJson(configPath())) ?? {});
  return {
    ...saved,
    targetDir: saved.targetDir ?? candidates[0] ?? null,
    autoEnabled: saved.autoEnabled ?? false,
  };
}

export async function readBackupHealth() {
  const config = await readConfig([]);
  config.nextDueAt ??= nextDue(config);
  return config;
}
function nextDue(config: BackupConfig) {
  return config.autoEnabled && config.targetDir
    ? new Date(
        config.lastBackupAt
          ? Date.parse(config.lastBackupAt) + config.intervalHours * HOUR
          : Date.now(),
      ).toISOString()
    : null;
}
async function writeConfig(config: BackupConfig) {
  config.nextDueAt = nextDue(config);
  await mkdir(getDataDir(), { recursive: true });
  await atomicWrite(configPath(), json(config));
}

function contains(root: string, path: string) {
  const offset = relative(root, path);
  return (
    offset === "" ||
    (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset))
  );
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if (!missing(error) || parent === path) throw error;
    return join(
      /* turbopackIgnore: true */ await canonicalPath(parent),
      basename(path),
    );
  }
}

async function validateTarget(input: string) {
  const path = input.startsWith("~/") ? join(homedir(), input.slice(2)) : input;
  if (!isAbsolute(path)) throw new BackupError("请输入本机同步目录的绝对路径");
  const requested = resolve(path);
  const target =
    basename(requested) === FOLDER ? requested : join(requested, FOLDER);
  const [canonicalTarget, source, projectData, db] = await Promise.all([
    canonicalPath(target),
    canonicalPath(getDataDir()),
    canonicalPath(join(/* turbopackIgnore: true */ process.cwd(), "data")),
    canonicalPath(resolve(/* turbopackIgnore: true */ databasePath())),
  ]);
  if (
    [source, projectData, ...(process.env.OPENFOLIO_ORIGINAL_ROOT ? [process.env.OPENFOLIO_ORIGINAL_ROOT] : [])].some(
      (dir) => contains(dir, canonicalTarget) || contains(canonicalTarget, dir),
    ) ||
    contains(canonicalTarget, db)
  ) {
    throw new BackupError("备份目录不能与 Folio 的数据目录或数据库重叠");
  }
  if (!(await directory(dirname(target), true))) {
    throw new BackupError("同步目录不可用，请先挂载云盘或创建上一级目录");
  }
  const exists = await directory(target);
  await access(
    exists ? target : dirname(target),
    constants.W_OK | constants.X_OK,
  ).catch(() => {
    throw new BackupError("备份目录没有写入权限");
  });
  return { target, exists };
}

async function findSnapshots(target: string) {
  const dir = join(target, "database");
  if (!(await directory(dir))) return [];
  const files = (await entries(dir)).filter(
    (entry) => OWNED_SNAPSHOT.test(entry.name) && entry.isFile(),
  );
  return Promise.all(
    files
      .sort((a, b) => b.name.localeCompare(a.name))
      .map(async ({ name }) => {
        const { size, mtime } = await lstat(join(dir, name));
        return { name, bytes: size, modifiedAt: mtime.toISOString() };
      }),
  );
}

async function* regularFiles(
  dir: string,
  include: (name: string) => boolean,
): AsyncGenerator<string> {
  for (const entry of await entries(dir)) {
    if (entry.name.startsWith(".") || entry.name === "publisher-sessions")
      continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* regularFiles(path, include);
    if (entry.isFile() && include(entry.name)) yield path;
  }
}

async function directoryBytes(dir: string) {
  if (!(await directory(dir))) return 0;
  let bytes = 0;
  for await (const file of regularFiles(dir, () => true)) {
    const info = await lstat(file);
    if (info.isFile()) bytes += info.size;
  }
  return bytes;
}

async function metadataBytes(target: string) {
  const sizes = await Promise.all(
    [
      "manifest.json",
      "RESTORE.md",
      "ai-models.json",
      "downloads-bridge.json",
    ].map(async (name) => {
      const info = await lstat(
        join(/* turbopackIgnore: true */ target, name),
      ).catch(() => null);
      return info?.isFile() ? info.size : 0;
    }),
  );
  return sizes.reduce((total, bytes) => total + bytes, 0);
}

export async function getBackupStatus() {
  const candidates = await detectBackupTargets();
  const config = await readConfig(candidates);
  const checked = config.targetDir
    ? await validateTarget(config.targetDir).catch(() => null)
    : null;
  const snapshots = checked?.exists
    ? await findSnapshots(checked.target).catch(() => [])
    : [];
  const bytes = checked?.exists
    ? await Promise.all([
        ...["database", "pdfs", "parsed", "clips", "logos"].map((dir) =>
          directoryBytes(
            join(/* turbopackIgnore: true */ checked.target, dir),
          ).catch(() => 0),
        ),
        metadataBytes(checked.target),
      ])
    : [0, 0, 0, 0, 0, 0];
  return {
    config,
    candidates,
    candidateDetails:candidates.map(path=>({path,provider:/onedrive/i.test(path)?"OneDrive":/google.?drive/i.test(path)?"Google Drive":/icloud|CloudDocs/i.test(path)?"iCloud":"local"})),
    desktop: Boolean(globalThis.openfolio),
    encrypted: Boolean((globalThis.openfolio?.keys.backup ?? process.env.FOLIO_BACKUP_KEY)?.trim()),
    available: Boolean(checked),
    running: Boolean(state.run),
    snapshots,
    usage: {
      databaseBytes: bytes[0],
      pdfBytes: bytes[1],
      parsedBytes: bytes[2],
      clipsBytes: bytes[3],
      logosBytes: bytes[4],
      metadataBytes: bytes[5],
      totalBytes: bytes.reduce((a, b) => a + b, 0),
    },
  };
}

export type BackupStatus = Awaited<ReturnType<typeof getBackupStatus>>;

export async function updateBackupSettings(patch: BackupSettingsPatch) {
  if (state.run || state.saving)
    throw new BackupError("备份设置正在使用，请稍后重试", 409);
  state.saving = true;
  try {
    const config = await readConfig(await detectBackupTargets());
    if (patch.targetDir !== undefined) {
      const { target } = await validateTarget(patch.targetDir);
      if (target !== config.targetDir) {
        config.lastBackupAt = null;
        config.lastAutoAttemptAt = null;
        config.lastAutoSuccessAt = null;
        config.skipReason = null;
        config.recentRuns = [];
        config.lastStatus = null;
        config.lastSummary = null;
        config.lastError = null;
      }
      patch = { ...patch, targetDir: target };
    }
    const updated = { ...config, ...patch, skipReason: null };
    if (updated.autoEnabled && !updated.targetDir)
      throw new BackupError("请先设置备份目录");
    await writeConfig(updated);
    return await getBackupStatus();
  } finally {
    state.saving = false;
  }
}

const keyPattern =
  /(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{35}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})/;
const keyAssignment =
  /(?:api[_-]?key|password|refresh[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[\w-]{8,}/i;

function credentialCheck(keys: string[]) {
  const saved = keys
    .filter((key) => key.length >= 8)
    .map((key) => Buffer.from(key).toString("latin1"));
  function matches(contents: string) {
    return (
      keyPattern.test(contents) ||
      keyAssignment.test(contents) ||
      saved.some((key) => contents.includes(key))
    );
  }
  return {
    matches,
    overlap: Math.max(128, ...saved.map((key) => key.length)),
    reject(contents: string) {
      if (matches(contents))
        throw new BackupError("备份数据包含疑似凭据，请移除后重试", 422);
    },
  };
}

type CredentialCheck = ReturnType<typeof credentialCheck>;

function rejectDatabaseCredentials(path: string, check: CredentialCheck) {
  const snapshot = new Database(path, { fileMustExist: true, readonly: true });
  try {
    for (const { name, sql } of snapshot
      .prepare("SELECT name, sql FROM sqlite_master")
      .all() as { name: string; sql: string | null }[]) {
      check.reject(name);
      if (sql) check.reject(sql);
    }
    const tables = snapshot
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .pluck()
      .all() as string[];
    for (const table of tables) {
      const name = `"${table.replaceAll('"', '""')}"`;
      const rows = snapshot
        .prepare(`SELECT * FROM ${name}`)
        .iterate() as IterableIterator<Record<string, unknown>>;
      for (const row of rows) {
        for (const value of Object.values(row)) {
          if (value === null) continue;
          check.reject(
            Buffer.isBuffer(value) ? value.toString("latin1") : String(value),
          );
        }
      }
    }
  } finally {
    snapshot.close();
  }
}

async function fingerprint(path: string, check?: CredentialCheck) {
  const hash = createHash("sha256");
  let tail = "";
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    if (check) {
      const text = tail + chunk.toString("latin1");
      check.reject(text);
      tail = text.slice(-check.overlap);
    }
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function makeSnapshot(path: string) {
  const db = new Database(databasePath(), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    await db.backup(path);
  } finally {
    db.close();
  }

  const snapshot = new Database(path, { fileMustExist: true });
  try {
    snapshot.pragma("journal_mode = DELETE");
    const tables = snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    if (tables.get("jobs")) {
      const rows = snapshot.prepare("SELECT id, payload_json, last_error FROM jobs WHERE kind = 'download'").all() as
        Array<{ id: string; payload_json: string; last_error: string | null }>;
      const update = snapshot.prepare("UPDATE jobs SET payload_json = ?, last_error = ? WHERE id = ?");
      for (const row of rows) {
        const { payload, lastError } = safeDownloadJob({
          payload: JSON.parse(row.payload_json), lastError: row.last_error,
        });
        update.run(JSON.stringify(payload), lastError, row.id);
      }
    }
    if (snapshot.prepare("SELECT 1 FROM pragma_table_info('papers') WHERE name = 'metadata_json'").get())
      snapshot.exec(`UPDATE papers SET metadata_json = json_set(metadata_json, '$.pdfError', 'PDF 下载与解析失败')
        WHERE json_type(metadata_json, '$.pdfError') = 'text'`);
    // Keep committed board layouts, their source cards and captions. Discard
    // local reading/focus history, undo entries and cached operation responses.
    if (tables.get("desk_entries")) {
      if (tables.get("desk_board_state") && snapshot.prepare("SELECT 1 FROM desk_board_state").get()) {
        snapshot.exec("DELETE FROM desk_entries WHERE removed<>0");
      } else snapshot.exec("DELETE FROM desk_entries");
    }
    for (const name of ["platform_due", "desk_board_ops", "desk_state", "reader_workspace", "paper_reading_positions"]) {
      if (tables.get(name)) snapshot.exec(`DELETE FROM ${name}`);
    }
    if (tables.get("v3_cache")) {
      snapshot.exec("DELETE FROM v3_cache WHERE key LIKE 'reader:note-draft:%'");
    }
    scrubWorkSnapshot(snapshot);
    // Drop deleted pages before the snapshot leaves the machine.
    snapshot.exec("VACUUM");
    if (snapshot.pragma("integrity_check", { simple: true }) !== "ok") {
      throw new BackupError("数据库快照完整性校验失败", 500);
    }
    const counts = { papers: 0, notes: 0, highlights: 0, collections: 0 };
    const tableExists = snapshot.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    );
    for (const key of Object.keys(COUNTS) as (keyof typeof COUNTS)[]) {
      const table = COUNTS[key];
      if (tableExists.get(table)) {
        counts[key] = (
          snapshot.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as {
            total: number;
          }
        ).total;
      }
    }
    return counts;
  } finally {
    snapshot.close();
  }
}

async function ensureDirectory(path: string) {
  if (await directory(path)) return;
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      !(await directory(path))
    )
      throw error;
  }
}

async function mirror(
  source: string,
  target: string,
  kind: "pdfs" | "parsed" | "clips" | "logos",
  check: CredentialCheck,
  protectedAttachments: ReadonlySet<string>,
) {
  const stats = { copied: 0, skipped: 0 };
  if (!(await directory(source))) return stats;
  const supported =
    kind === "pdfs"
      ? /\.(?:pdf|txt|md|json)$/i
      : kind === "clips"
        ? /\.(?:png|webp)$/i
        : kind === "logos"
          ? /\.(?:png|webp|jpe?g|gif|svg|ico)$/i
          : /\.(?:txt|md|json)$/i;
  await ensureDirectory(target);
  for await (const file of regularFiles(source, (name) =>
    supported.test(name),
  )) {
    const local = await lstat(file);
    if (!local.isFile()) continue;
    const offset = relative(source, file);
    check.reject(Buffer.from(offset).toString("latin1"));
    const parts = offset.split(sep);
    const name = parts.pop()!;
    let parent = target;
    for (const part of parts) {
      parent = join(parent, part);
      await ensureDirectory(parent);
    }
    const destination = join(parent, name);
    const existing = await lstat(destination).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (existing && !existing.isFile())
      throw new BackupError("备份附件与现有目录或链接冲突");
    const isPdf = /\.pdf$/i.test(name);
    const contents = await readLocalFile(file);
    if (isPdf && !isValidPdfBuffer(contents)) continue;
    if (kind === "clips" && !clipExtension(contents)) continue;
    if (/\.json$/i.test(name)) {
      try {
        if (
          !parsedDocumentSchema.safeParse(JSON.parse(contents.toString("utf8")))
            .success
        )
          continue;
      } catch {
        continue;
      }
    }
    check.reject(contents.toString("latin1"));
    const digest = createHash("sha256").update(contents).digest("hex");
    if (existing?.size === contents.length && await fingerprint(destination) === digest) {
      if (isPdf) stats.skipped++;
      continue;
    }
    if (existing && protectedAttachments.has(attachmentKey(kind, offset)))
      throw new BackupError("附件内容已变更，无法保留上次备份的完整性", 500);
    await atomicFile(destination, async (temp) => {
      await writeFile(temp, contents, { flag: "wx", mode: 0o600, flush: true });
      await utimes(temp, local.atime, local.mtime);
    });
    if (isPdf) stats.copied++;
  }
  return stats;
}

type AttachmentRef = {
  kind: "pdfs" | "parsed" | "clips" | "logos";
  path: string;
  sha256?: string;
};

function snapshotAttachments(path: string): AttachmentRef[] {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const columnExists = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?");
    const refs: AttachmentRef[] = [];
    if (columnExists.get("papers", "pdf_path")) {
      const rows = db.prepare(`SELECT pdf_path, parsed_md_path,
        json_extract(metadata_json, '$.pdfSha256') AS sha FROM papers
        WHERE pdf_path IS NOT NULL OR parsed_md_path IS NOT NULL`).all() as
        Array<{ pdf_path: string | null; parsed_md_path: string | null; sha: string | null }>;
      for (const row of rows) {
        if (row.pdf_path) refs.push({ kind: "pdfs", path: row.pdf_path, sha256: row.sha ?? undefined });
        if (row.parsed_md_path) refs.push({ kind: "parsed", path: row.parsed_md_path, sha256: row.sha ?? undefined });
      }
    }
    if (columnExists.get("highlights", "image_path")) {
      const rows = db.prepare("SELECT image_path FROM highlights WHERE image_path IS NOT NULL").all() as Array<{ image_path: string }>;
      for (const row of rows) refs.push({ kind: "clips", path: row.image_path });
    }
    if (columnExists.get("venues", "logo_path")) {
      const rows = db.prepare("SELECT logo_path FROM venues WHERE logo_path IS NOT NULL").all() as Array<{ logo_path: string }>;
      for (const row of rows) refs.push({ kind: "logos", path: row.logo_path });
    }
    return refs;
  } finally {
    db.close();
  }
}

function attachmentKey(kind: AttachmentRef["kind"], offset: string) {
  return `${kind}/${offset.split(sep).join("/")}`;
}

function attachmentOffset(ref: AttachmentRef) {
  const sources = {
    pdfs: getPdfsDir(),
    parsed: getParsedDir(),
    clips: join(getDataDir(), "clips"),
    logos: join(getDataDir(), "logos"),
  };
  const sourceRoot = sources[ref.kind];
  const sourcePath =
    ref.kind === "clips" || (ref.kind === "logos" && !isAbsolute(ref.path))
      ? resolve(getDataDir(), ref.path)
      : resolve(ref.path);
  if (!contains(sourceRoot, sourcePath) || sourcePath === sourceRoot)
    throw new BackupError("数据库快照包含无效的附件引用", 500);
  return { offset: relative(sourceRoot, sourcePath), sourcePath, sourceRoot };
}

async function protectCurrentBackup(database: string) {
  const latest = join(database, LATEST);
  const file = await lstat(latest).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!file) return new Set<string>();
  if (!file.isFile()) throw new BackupError("上次备份与现有目录或链接冲突");
  const protectedFiles = new Set<string>();
  for (const ref of snapshotAttachments(latest)) {
    // The previous database can come from another machine. Only its mapped
    // backup path matters here, never the source path stored in that snapshot.
    const path = ref.path.replaceAll("\\", "/");
    const marker = `${ref.kind}/`;
    const start = path.startsWith(marker) ? 0 : path.lastIndexOf("/" + marker) + 1;
    if (start === 0 && !path.startsWith(marker)) continue;
    const offset = path.slice(start + marker.length);
    if (offset && offset.split("/").every((part) => part && part !== "." && part !== ".."))
      protectedFiles.add(attachmentKey(ref.kind, offset));
  }
  return protectedFiles;
}

async function verifySnapshotAttachments(snapshot: string, target: string, check: CredentialCheck) {
  const records: Array<{ path: string; bytes: number; sha256: string }> = [];
  const canonicalTarget = await realpath(target);
  const canonicalSource = new Map<string, string>();
  for (const ref of snapshotAttachments(snapshot)) {
    const { offset, sourcePath, sourceRoot } = attachmentOffset(ref);
    const backedUp = join(target, ref.kind, offset);
    const root = join(target, ref.kind);
    try {
      if (await realpath(/* turbopackIgnore: true */ backedUp) !== join(canonicalTarget, ref.kind, offset) || !contains(root, backedUp))
        throw new Error();
      const bytes = await readLocalFile(backedUp);
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (ref.kind === "pdfs" && (!isValidPdfBuffer(bytes) || (ref.sha256 && digest !== ref.sha256)))
        throw new Error();
      if (ref.kind === "clips" && clipExtension(bytes) !== offset.split(".").at(-1))
        throw new Error();
      if (ref.kind === "parsed") {
        const parsed = parsedDocumentSchema.parse(JSON.parse(bytes.toString("utf8")));
        if (ref.sha256 && parsed.sha256 !== ref.sha256) throw new Error();
      }
      if (!ref.sha256 || ref.kind !== "pdfs") {
        const realSource = canonicalSource.get(sourceRoot) ?? await realpath(/* turbopackIgnore: true */ sourceRoot);
        canonicalSource.set(sourceRoot, realSource);
        if (await realpath(/* turbopackIgnore: true */ sourcePath) !== join(realSource, offset) || await fingerprint(sourcePath) !== digest)
          throw new Error();
      }
      check.reject(offset);
      check.reject(bytes.toString("latin1"));
      records.push({ path: attachmentKey(ref.kind, offset), bytes: bytes.length, sha256: digest });
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError("数据库快照引用的附件缺失或完整性校验失败", 500);
    }
  }
  return records;
}

const modelPreference = z
  .string()
  .regex(/^[a-z\d][a-z\d_.:/-]{0,127}$/i)
  .optional()
  .catch(undefined);
const providerPreference = z.enum(AI_PROVIDER_IDS).optional().catch(undefined);
const safeModelConfig = z.object({
  activeChatProvider: providerPreference,
  activeChatModel: modelPreference,
  activeReaderProvider: providerPreference,
  activeReaderModel: modelPreference,
});

async function readBackupPreferences() {
  const downloads = z
    .object({ enabled: z.boolean() })
    .safeParse(await optionalJson(join(getDataDir(), "downloads-bridge.json")));
  const raw = await optionalJson(join(getDataDir(), "ai-models.json"));
  const preferences = safeModelConfig.safeParse(raw);
  const providers = z
    .object({
      providers: z
        .record(
          z.string(),
          z
            .object({ apiKey: z.string().optional().catch(undefined) })
            .catch({}),
        )
        .optional(),
    })
    .safeParse(raw);
  const knownKeys = [
    ...(["openai", "gemini", "deepseek"] as const).map(
      (id) => globalThis.openfolio?.keys[id]?.apiKey,
    ),
    globalThis.openfolio?.keys.backup ?? process.env.FOLIO_BACKUP_KEY,
    process.env.OPENALEX_API_KEY,
    process.env.SEMANTIC_SCHOLAR_API_KEY,
    process.env.AI_API_KEY,
    process.env.DEEPSEEK_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    ...Object.values(providers.data?.providers ?? {}).map(
      ({ apiKey }) => apiKey,
    ),
  ].flatMap((key) => key?.trim() || []);
  const check = credentialCheck(knownKeys);
  const models = preferences.success
    ? Object.fromEntries(
        Object.entries(preferences.data).filter(
          ([, value]) =>
            value &&
            !check.matches(value) &&
            !knownKeys.some((key) => value.includes(key)),
        ),
      )
    : undefined;
  return { downloads: downloads.data, models, check };
}

const restore = `# 恢复 openFOLIO 文库

桌面版请在「偏好与设置 → 数据备份」选择包含 Folio-Backups 的目录，选中加密快照并确认恢复。需要原系统凭据库中的备份密钥。换机前请先通过系统的安全迁移工具迁移凭据并验证可恢复性，保留旧设备与文库。
校验通过后完全退出并重新打开应用。默认目录为 macOS ~/Library/Application Support/openFOLIO 或 Windows %APPDATA%/openFOLIO。新版文库位于其下的 ${currentGeneration} 目录，包含独立的 app.db、pdfs、parsed 和 clips。旧版仍打开原库，两边的新增内容独立保存，不会自动合并。请勿手动移动入口文件。请重新确认下载监听、备份和模型设置。恢复文库不会更改本机界面语言。

# Restore an openFOLIO library

In the desktop app, open settings and select data backup. Choose the folder containing Folio-Backups, select an encrypted snapshot and confirm the restore. You need the backup key from the original system credential store. Before switching computers, migrate your credentials securely and verify recovery while keeping the old device and library.
After verification, quit the app completely and reopen it. The default root is ~/Library/Application Support/openFOLIO on macOS or %APPDATA%/openFOLIO on Windows. The ${currentGeneration} directory holds an independent app.db, pdfs, parsed and clips. Earlier versions still use their original libraries. Changes do not merge automatically. Leave the entry files in place and review download monitoring, backup and model settings. Restoring a library keeps the device’s interface language.
`;

function snapshotName(date: Date) {
  const [day, time] = date.toISOString().split("T");
  return `app-${day.replaceAll("-", "")}-${time.slice(0, 8).replaceAll(":", "")}.sqlite`;
}

function snapshotTime(name: string | undefined) {
  if (!name) return 0;
  const match =
    /^app-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.sqlite$/.exec(name);
  if (!match) return 0;
  const [, year, month, day, hour, minute, second] = match;
  return (
    Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) || 0
  );
}

// Only ciphertext leaves local staging when a backup key is configured.
// Format: ASCII FOLIO1, 12-byte nonce, AES-256-GCM ciphertext, 16-byte tag.
async function sealBackup(folder: string, destination: string, key: Buffer) {
  const archive = join(dirname(folder), "snapshot.tar");
  await createTarArchive(folder, archive);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  await atomicFile(destination, async (temp) => {
    await writeFile(temp, Buffer.concat([Buffer.from("FOLIO1"), nonce]), {
      flag: "wx", mode: 0o600,
    });
    await pipeline(createReadStream(archive), cipher, createWriteStream(temp, { flags: "a" }));
    await writeFile(temp, cipher.getAuthTag(), { flag: "a", flush: true });
  });
}

async function createBackup(
  config: BackupConfig,
  started: number,
): Promise<BackupSummary> {
  if (!config.targetDir) throw new BackupError("请先设置备份目录");
  const { target: destination } = await validateTarget(config.targetDir);
  const secret = (globalThis.openfolio?.keys.backup ?? process.env.FOLIO_BACKUP_KEY)?.trim();
  if (globalThis.openfolio && !secret) throw new BackupError("系统凭据库不可用，无法加密备份");
  if (secret && !/^[a-f0-9]{64}$/i.test(secret))
    throw new BackupError("备份密钥须为 64 位十六进制字符串");
  const history = await findSnapshots(destination);
  if (!secret && history.some(file => file.name.endsWith(".folio")))
    throw new BackupError("此目录已有加密快照，请先配置备份密钥");
  if (secret && (await entries(destination)).some(file => file.name !== "database" && !file.name.startsWith(".")))
    throw new BackupError("请为加密备份选择空目录");
  if (secret && (await entries(join(destination, "database"))).some(file => file.name.endsWith(".sqlite")))
    throw new BackupError("此目录已有明文快照，请为加密备份选择空目录");
  const staging = await mkdtemp(join(tmpdir(), "folio-backup-"));
  try {
    const { check, downloads, models } = await readBackupPreferences();
    const db = join(staging, "snapshot.sqlite");
    const counts = await makeSnapshot(db);
    rejectDatabaseCredentials(db, check);
    const sha256 = await fingerprint(db, check);
    const dbBytes = (await stat(db)).size;

    const target = secret ? join(staging, "payload") : destination;
    await ensureDirectory(target);
    const database = join(target, "database");
    await ensureDirectory(database);

    const protectedAttachments = await protectCurrentBackup(database);
    const pdfs = await mirror(getPdfsDir(), join(target, "pdfs"), "pdfs", check, protectedAttachments);
    await mirror(getParsedDir(), join(target, "parsed"), "parsed", check, protectedAttachments);
    await mirror(join(getDataDir(), "clips"), join(target, "clips"), "clips", check, protectedAttachments);
    await mirror(join(getDataDir(), "logos"), join(target, "logos"), "logos", check, protectedAttachments);
    const attachments = await verifySnapshotAttachments(db, target, check);
    if (downloads)
      await atomicWrite(join(target, "downloads-bridge.json"), json(downloads));
    if (models) await atomicWrite(join(target, "ai-models.json"), json(models));
    await atomicWrite(join(target, "RESTORE.md"), restore);


    const backupAt = new Date().toISOString();
    // Keep names ordered across same-second runs and clock adjustments.
    let timestamp = Math.max(
      Date.parse(backupAt),
      snapshotTime(history[0]?.name) + 1000,
    );
    const suffix = secret ? ".folio" : "";
    let snapshot = snapshotName(new Date(timestamp)) + suffix;
    const existingNames = new Set(
      (await entries(database)).map(({ name }) => name),
    );
    while (existingNames.has(snapshot)) {
      timestamp += 1000;
      snapshot = snapshotName(new Date(timestamp)) + suffix;
    }
    const summary = {
      backupAt,
      snapshot,
      dbBytes,
      sha256,
      copiedPdfs: pdfs.copied,
      skippedPdfs: pdfs.skipped,
      totalPdfs: pdfs.copied + pdfs.skipped,
    };
    const copy = async (temp: string) => {
      await copyFile(db, temp, constants.COPYFILE_EXCL);
      const handle = await open(temp, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    };
    if (!secret) await atomicFile(join(database, snapshot), copy);
    await atomicFile(join(database, LATEST), copy);
    await atomicWrite(
      join(target, "manifest.json"),
      json({ ...summary, counts, attachments }),
    );
    const output = join(destination, "database");
    if (secret) {
      await ensureDirectory(destination);
      await ensureDirectory(output);
      await sealBackup(target, join(output, snapshot), Buffer.from(secret, "hex"));
    }
    for (const { name } of history.slice(config.maxSnapshots - 1)) {
      await rm(join(output, name), { force: true });
    }
    return { ...summary, durationMs: Date.now() - started };
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

async function executeBackup(automatic: boolean) {
  const config = await readConfig(await detectBackupTargets());
  const now = Date.now();
  const trigger = automatic ? "auto" : "manual";
  if (automatic) {
    if (!config.autoEnabled) return null;
    const due = nextDue(config);
    if (due && Date.parse(due) > now) {
      if (config.nextDueAt !== due || config.skipReason !== "尚未到期") {
        config.skipReason = "尚未到期";
        await writeConfig(config);
      }
      return null;
    }
    config.lastAutoAttemptAt = new Date(now).toISOString();
    config.skipReason = null;
    await writeConfig(config);
  }
  let run: BackupRun;
  let failure: BackupError | undefined;
  try {
    if (
      automatic &&
      (!config.targetDir ||
        !(await directory(dirname(config.targetDir), true).catch(() => false)))
    ) {
      config.skipReason = "备份目录不可用，请检查挂载";
      throw new BackupError(config.skipReason);
    }
    const summary = await createBackup(config, now);
    if (automatic) config.lastAutoSuccessAt = summary.backupAt;
    config.skipReason = null;
    run = { trigger, status: "success", at: summary.backupAt, summary };
    config.lastBackupAt = summary.backupAt;
    config.lastSummary = summary;
    config.lastError = null;
  } catch (error) {
    failure =
      error instanceof BackupError
        ? error
        : new BackupError("备份失败，请检查磁盘空间、文件权限和数据库", 500);
    run = {
      trigger,
      status: "error",
      at: new Date().toISOString(),
      error: failure.message,
    };
    config.lastError = failure.message;
  }
  config.lastStatus = run.status;
  config.recentRuns = [run, ...config.recentRuns].slice(0, 10);
  await writeConfig(config);
  if (failure) throw failure;
  return run.status === "success" ? run.summary : null;
}

function beginBackup(automatic: boolean) {
  return (state.run ??= track(executeBackup(automatic)).finally(() => {
    delete state.run;
  }));
}

// Authenticate the complete stream before inspecting the archive. The live
// database stays open and untouched. Rust reads the selector only at startup.
export async function restoreDesktopBackup(name: string) {
  const key = globalThis.openfolio?.keys.backup;
  if (!key || !/^[a-f0-9]{64}$/i.test(key) || !OWNED_SNAPSHOT.test(name) || !name.endsWith(".folio"))
    throw new BackupError("请选择可用的桌面加密快照");
  if (state.run || state.saving) throw new BackupError("备份正在使用", 409);
  state.saving = true;
  let output: string | undefined;
  let gate: Database.Database | undefined;
  try {
    const {config, snapshots} = await getBackupStatus();
    if (!config.targetDir || !snapshots.some(s=>s.name===name)) throw Error();
    const root = process.env.OPENFOLIO_LIBRARY_ROOT || getDataDir();
    if (managed(root)) gate = lockLibrary(root);
    else requireWritableLocation(root);
    const id = "restored-" + randomUUID();
    const folder = join(/*turbopackIgnore: true*/ root, id);
    await mkdir(folder,{mode:0o700});
    output = folder;
    const archive=join(folder,"snapshot.tar");
    const source=join(config.targetDir,"database",name);
    const file=await open(source,"r");
    try {
      const {size}=await file.stat();
      const header=Buffer.alloc(18), tag=Buffer.alloc(16);
      if(size<=34 || (await file.read(header,0,18,0)).bytesRead!==18 ||
         header.toString("ascii",0,6)!=="FOLIO1" || (await file.read(tag,0,16,size-16)).bytesRead!==16) throw Error();
      const decipher=createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),header.subarray(6));
      decipher.setAuthTag(tag);
      await pipeline(createReadStream(source,{fd:file.fd,autoClose:false,start:18,end:size-17}),
        decipher,createWriteStream(archive,{flags:"wx",mode:0o600}));
    } finally {await file.close();}
    const tarEntries = await listTarEntries(archive);
    if (tarEntries.length === 0) throw Error();
    await extractTarArchive(archive, folder);
    await rm(archive);
    const manifest=JSON.parse((await readLocalFile(join(folder,"manifest.json"))).toString("utf8"));
    const dbFile=join(folder,"app.db");
    await rename(join(folder,"database",LATEST),dbFile);
    if(await fingerprint(dbFile)!==manifest.sha256)throw Error();
    const paths=new Set<string>();
    for(const item of manifest.attachments){
      const file=resolve(folder,item.path);
      if(!contains(folder,file) || await fingerprint(file)!==item.sha256)throw Error();
      paths.add(item.path);
    }
    const db=new Database(dbFile,{fileMustExist:true});
    try {
      check(db);
      const hasLedger = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='__drizzle_migrations'").get();
      if (gate || hasLedger) {
        // Migrate only the authenticated, unpublished copy. A pending pointer
        // must never grant an older file permission to migrate.
        const { schema } = generationLedger(db);
        if (schema.generation !== currentGeneration) {
          migrate(drizzle(db), { migrationsFolder: join(process.cwd(), "drizzle") });
          prepareDesk(db);
        }
        requireCurrent(db);
        // A restored library starts its own maintenance clock.
        db.exec("DELETE FROM platform_due");
        freezeCopiedWork(db, { kind: "restore", runId: id.slice(9) });
      }
      db.transaction(()=>{
        for(const [table,column,kind] of [
          ["papers","pdf_path","pdfs"],
          ["papers","parsed_md_path","parsed"],
          ["highlights","image_path","clips"],
          ["venues","logo_path","logos"],
        ]){
          if(!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?").get(table,column))continue;
          const rows=db.prepare(`SELECT DISTINCT ${column} AS path FROM ${table} WHERE ${column} IS NOT NULL`).all() as {path:string}[];
          const update=db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${column}=?`);
          for(const row of rows){
            const normalized=row.path.replaceAll("\\","/");
            const marker=kind+"/";
            const pos=normalized.startsWith(marker)?-1:normalized.lastIndexOf("/"+marker);
            const rel=pos===-1&&normalized.startsWith(marker)?normalized:pos>=0?normalized.slice(pos+1):"";
            if(!rel.startsWith(marker) || !paths.has(rel))throw Error();
            update.run(kind === "clips" ? rel : join(folder,rel),row.path);
          }
        }
      })();
      check(db);
    } finally {db.close();}
    // A restored copy must not silently re-enable a download watcher.
    await rm(join(folder,"downloads-bridge.json"),{force:true});
    if (gate) {
      durable(join(folder, ".previous-library"), pointer(root) || "base");
      sync(dbFile);
      sync(folder);
      requestSwitch(root, id);
    } else await atomicWrite(join(/*turbopackIgnore: true*/ root,"active-library"),id);
    output=undefined;
    return {restartRequired:true,library:id};
  } catch {
    throw new BackupError("恢复失败，请核对原系统密钥和快照完整性。当前文库未更改。");
  } finally {
    gate?.close();
    state.saving=false;
    if(output)await rm(output,{recursive:true,force:true}).catch(()=>undefined);
  }
}

export async function runBackup(): Promise<BackupSummary> {
  if (state.saving) throw new BackupError("正在保存备份设置，请稍后重试", 409);
  return (await beginBackup(false)) ?? runBackup();
}

export async function checkScheduledBackup() {
  if (state.run || state.saving) return;
  // Share the same lock even while checking eligibility, so PATCH can't race a run.
  await beginBackup(true).catch(() =>
    console.warn("自动备份失败，请检查备份状态"),
  );
}

export function startBackupScheduler() {
  const repo = existingRepository();
  if (!repo || state.scheduled) return;
  state.scheduled = true;
  scheduleDue(repo, "backup", HOUR, checkScheduledBackup, {
    onClose: () => { state.scheduled = false; },
  });
}
