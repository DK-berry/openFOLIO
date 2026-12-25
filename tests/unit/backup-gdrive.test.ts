import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/backup/route";
import {
  checkScheduledBackup,
  getBackupStatus,
  runBackup,
  updateBackupSettings,
} from "@/server/backup";

let root: string;
let cloud: string;
let data: string;
let source: Database.Database | undefined;

async function drive() {
  const parent = join(cloud, "GoogleDrive-example", "My Drive");
  await mkdir(parent, { recursive: true });
  return join(parent, "Folio-Backups");
}

function writeDatabase() {
  source = new Database(join(data, "app.db"));
  source.pragma("journal_mode = WAL");
  source.pragma("wal_autocheckpoint = 0");
  source.exec(`
    CREATE TABLE papers (title TEXT);
    INSERT INTO papers VALUES ('A committed paper');
    CREATE TABLE notes (markdown TEXT);
    INSERT INTO notes VALUES ('A saved note');
    CREATE TABLE highlights (text TEXT);
    INSERT INTO highlights VALUES ('A highlight');
    CREATE TABLE paper_collections (name TEXT);
    INSERT INTO paper_collections VALUES ('Research');
  `);
  return source;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "folio-backup-test-"));
  cloud = join(root, "CloudStorage");
  data = join(root, "data");
  await mkdir(data);
  vi.stubEnv("FOLIO_CLOUD_STORAGE_DIR", cloud);
  vi.stubEnv("FOLIO_DATA_DIR", data);
  vi.stubEnv("FOLIO_DB_PATH", join(data, "app.db"));
});

afterEach(async () => {
  source?.close();
  source = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { force: true, recursive: true });
});

describe("Google Drive backup", () => {
  it.each(["我的云端硬盘", "My Drive"])(
    "detects the %s sync root",
    async (name) => {
      const drive = join(cloud, "GoogleDrive-example", name);
      await mkdir(drive, { recursive: true });
      const target = join(drive, "Folio-Backups");

      await expect(getBackupStatus()).resolves.toMatchObject({
        candidates: [target],
        config: {
          targetDir: target,
          autoEnabled: false,
          intervalHours: 24,
          maxSnapshots: 7,
        },
        available: true,
        snapshots: [],
      });
    },
  );

  it("writes an independent verified database snapshot including committed WAL data", async () => {
    const target = await drive();
    writeDatabase();
    const result = await runBackup();
    const path = join(target, "database", result.snapshot);
    const snapshot = new Database(path, {
      fileMustExist: true,
      readonly: true,
    });
    try {
      expect(snapshot.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(snapshot.pragma("journal_mode", { simple: true })).toBe("delete");
      expect(
        snapshot.prepare("SELECT title FROM papers").pluck().all(),
      ).toEqual(["A committed paper"]);
      expect(
        snapshot.prepare("SELECT markdown FROM notes").pluck().all(),
      ).toEqual(["A saved note"]);
    } finally {
      snapshot.close();
    }
    const bytes = await readFile(path);
    expect(bytes).toEqual(
      await readFile(join(target, "database", "app-latest.sqlite")),
    );
    expect(result.dbBytes).toBe(bytes.length);
    expect(result.sha256).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(
      JSON.parse(await readFile(join(target, "manifest.json"), "utf8")),
    ).toMatchObject({
      sha256: result.sha256,
      counts: { papers: 1, notes: 1, highlights: 1, collections: 1 },
    });
    expect(await readFile(join(target, "RESTORE.md"), "utf8")).toContain(
      "app.db",
    );
  });

  it("allows academic phrases that resemble credential prefixes", async () => {
    const target = await drive();
    const db = writeDatabase();
    const title =
      "Ask-Condition-Abstain: Risk-Aware-Decision with Mask-Conditioned-Model";
    const note =
      "Task-Oriented-Learning, Mask-Guided-Attention, and Risk-Aware-Policy";
    db.prepare("INSERT INTO papers VALUES (?)").run(title);
    db.prepare("INSERT INTO notes VALUES (?)").run(note);

    const result = await runBackup();
    const snapshot = new Database(join(target, "database", result.snapshot), {
      fileMustExist: true,
      readonly: true,
    });
    try {
      expect(snapshot.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(
        snapshot.prepare("SELECT title FROM papers").pluck().all(),
      ).toContain(title);
      expect(
        snapshot.prepare("SELECT markdown FROM notes").pluck().all(),
      ).toContain(note);
    } finally {
      snapshot.close();
    }
  });

  it("mirrors attachments incrementally and rotates only dated snapshots", async () => {
    const target = await drive();
    writeDatabase();
    await updateBackupSettings({ maxSnapshots: 2 });
    await mkdir(join(data, "pdfs", "nested"), { recursive: true });
    await mkdir(join(data, "parsed"));
    const pdf = join(data, "pdfs", "nested", "article.pdf");
    await writeFile(pdf, "%PDF-1.7\nexample");
    await writeFile(
      join(data, "parsed", "article.json"),
      JSON.stringify({
        paperId: "article",
        sha256: "a".repeat(64),
        pageCount: 1,
        parser: "builtin",
        extractedAt: "2026-12-19T00:00:00.000Z",
        pages: [{ page: 1, text: "A paper" }],
      }),
    );
    const first = await runBackup();
    expect(first).toMatchObject({
      copiedPdfs: 1,
      skippedPdfs: 0,
      totalPdfs: 1,
    });
    await writeFile(join(target, "pdfs", "cloud-only.pdf"), "extra file");
    await writeFile(
      join(target, "database", "other-project.sqlite"),
      "extra file",
    );

    const second = await runBackup();
    expect(second).toMatchObject({
      copiedPdfs: 0,
      skippedPdfs: 1,
      totalPdfs: 1,
    });
    await writeFile(pdf, "%PDF-1.7\nupdated example");
    const third = await runBackup();
    expect(third).toMatchObject({ copiedPdfs: 1, skippedPdfs: 0 });

    const result = await getBackupStatus();
    expect(result.snapshots.map(({ name }) => name)).toEqual([
      third.snapshot,
      second.snapshot,
    ]);
    expect(result.config.recentRuns).toHaveLength(3);
    expect(result.usage.totalBytes).toBeGreaterThan(third.dbBytes * 3);
    await expect(
      readFile(join(target, "pdfs", "nested", "article.pdf"), "utf8"),
    ).resolves.toContain("updated example");
    await expect(
      readFile(join(target, "parsed", "article.json"), "utf8"),
    ).resolves.toContain("A paper");
    await expect(
      readFile(join(target, "pdfs", "cloud-only.pdf"), "utf8"),
    ).resolves.toBe("extra file");
    await expect(
      readFile(join(target, "database", "other-project.sqlite"), "utf8"),
    ).resolves.toBe("extra file");
  });

  it("copies only allowlisted data and projects safe settings without credentials", async () => {
    const target = await drive();
    writeDatabase();
    const key = "fixture-backup-secret";
    await mkdir(join(data, "publisher-sessions"));
    await mkdir(join(data, "pdfs"));
    await writeFile(join(data, ".env"), `OPENAI_API_KEY=${key}`);
    await writeFile(join(data, ".env.private"), `PASSWORD=${key}`);
    await writeFile(
      join(data, "publisher-sessions", "session.json"),
      JSON.stringify({ cookie: key }),
    );
    await writeFile(
      join(data, "pdfs", "ignored.json"),
      JSON.stringify({ apiKey: key }),
    );
    await symlink(
      join(data, ".env.private"),
      join(data, "pdfs", "misleading.pdf"),
    );
    await writeFile(
      join(data, "ai-models.json"),
      JSON.stringify({
        activeChatProvider: "openai",
        activeChatModel: "gpt-4o",
        activeReaderModel: key,
        providers: { openai: { apiKey: key, baseUrl: `https://host/${key}` } },
      }),
    );
    await writeFile(
      join(data, "downloads-bridge.json"),
      JSON.stringify({
        enabled: false,
        libraryUrl: `https://host/?token=${key}`,
        apiKey: key,
      }),
    );

    await runBackup();
    const files = await readdir(target, {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of files) {
      expect(entry.name).not.toMatch(
        /publisher-sessions|\.env|misleading|ignored/,
      );
      if (entry.isFile()) {
        expect(
          (await readFile(join(entry.parentPath, entry.name))).toString(
            "latin1",
          ),
        ).not.toMatch(/apiKey/);
        expect(await readFile(join(entry.parentPath, entry.name), "utf8")).not.toContain(key);
      }
    }
    expect(
      JSON.parse(await readFile(join(target, "ai-models.json"), "utf8")),
    ).toEqual({ activeChatProvider: "openai", activeChatModel: "gpt-4o" });
    expect(
      JSON.parse(await readFile(join(target, "downloads-bridge.json"), "utf8")),
    ).toEqual({ enabled: false });
  });

  it.each(["deepseek", "openai", "gemini"])(
    "detects arbitrary managed %s credentials in the snapshot",
    async (provider) => {
      const target = await drive();
      const db = writeDatabase();
      const apiKey = crypto.randomUUID();
      vi.stubGlobal("openfolio", {
        keys: {
          backup: "ef".repeat(32),
          [provider]: { apiKey, keyBaseUrl: "https://example.org" },
        },
      });
      db.prepare("INSERT INTO notes VALUES (?)").run(apiKey);
      await expect(runBackup()).rejects.toThrow("疑似凭据");
      await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("rejects a credential in the database before creating any cloud backup", async () => {
    const target = await drive();
    const db = writeDatabase();
    db.prepare("INSERT INTO notes VALUES (?)").run(
      ["sk", "test", "x".repeat(20)].join("-"),
    );
    await expect(runBackup()).rejects.toThrow("疑似凭据");
    await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await getBackupStatus()).config).toMatchObject({
      lastStatus: "error",
      lastBackupAt: null,
    });
  });

  it.each([
    ["OpenAI", ["sk", "proj", "a".repeat(32)].join("-")],
    ["Anthropic", ["sk", "ant", "b".repeat(32)].join("-")],
    ["DeepSeek", ["sk", "demo", "c".repeat(32)].join("-")],
    ["Google", ["AI", "za", "d".repeat(35)].join("")],
    ["GitHub", ["ghp", "e".repeat(36)].join("_")],
    ["Slack", ["xoxb", "1234567890", "f".repeat(24)].join("-")],
    ["fixture", ["sk", "example", "g".repeat(24)].join("-")],
  ])("rejects a %s credential in the database", async (_provider, key) => {
    const target = await drive();
    const db = writeDatabase();
    db.prepare("INSERT INTO notes VALUES (?)").run(`provider key: ${key}`);
    await expect(runBackup()).rejects.toThrow("疑似凭据");
    await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects apiKey assignments in database records", async () => {
    const target = await drive();
    const db = writeDatabase();
    db.prepare("INSERT INTO notes VALUES (?)").run(
      "apiKey: local-fixture-provider-credential",
    );
    await expect(runBackup()).rejects.toThrow("疑似凭据");
    await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("blocks configured provider keys even when they lack a recognizable prefix", async () => {
    const target = await drive();
    const db = writeDatabase();
    const key = "local-fixture-provider-credential";
    await writeFile(
      join(data, "ai-models.json"),
      JSON.stringify({ providers: { openai: { apiKey: key } } }),
    );
    db.prepare("INSERT INTO notes VALUES (?)").run(key);
    await expect(runBackup()).rejects.toThrow("疑似凭据");
    await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects invalid API settings and cross-origin writes without changing config", async () => {
    await drive();
    const patch = (fields: unknown, origin = "http://127.0.0.1:4321") =>
      PATCH(
        new Request("http://127.0.0.1:4321/api/backup", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Origin: origin },
          body: JSON.stringify(fields),
        }),
      );
    for (const fields of [
      { autoEnabled: "false" },
      { intervalHours: 0 },
      { maxSnapshots: 1.5 },
      { targetDir: "  " },
      { unknown: true },
    ]) {
      const result = await patch(fields);
      expect(result.status).toBe(400);
    }
    expect(
      (await patch({ autoEnabled: false }, "https://unrelated.example")).status,
    ).toBe(403);
    expect((await getBackupStatus()).config.autoEnabled).toBe(false);
  });

  it("rejects data directory targets including through an alias", async () => {
    const alias = join(root, "alias");
    await symlink(data, alias);
    for (const targetDir of [data, alias, join(process.cwd(), "data")]) {
      await expect(updateBackupSettings({ targetDir })).rejects.toThrow(
        "不能与 Folio 的数据目录",
      );
    }
  });

  it("persists custom settings, shares concurrent runs and honors the automatic interval", async () => {
    const customDir = join(root, "custom-cloud");
    await mkdir(customDir);
    writeDatabase();
    expect((await getBackupStatus()).config).toMatchObject({
      targetDir: null,
      autoEnabled: false,
    });
    await updateBackupSettings({
      targetDir: customDir,
      autoEnabled: false,
      intervalHours: 1,
    });
    await checkScheduledBackup();
    expect((await getBackupStatus()).snapshots).toHaveLength(0);

    await updateBackupSettings({ autoEnabled: true });
    const [first, second] = await Promise.all([
      runBackup(),
      runBackup(),
      checkScheduledBackup(),
    ]);
    expect(first).toEqual(second);
    await checkScheduledBackup();
    expect((await getBackupStatus()).config).toMatchObject({
      targetDir: join(customDir, "Folio-Backups"),
      autoEnabled: true,
      intervalHours: 1,
      lastBackupAt: first.backupAt,
      recentRuns: [{ status: "success", trigger: "manual" }],
    });

    vi.spyOn(Date, "now").mockReturnValue(
      Date.parse(first.backupAt) + 3_600_001,
    );
    try {
      await checkScheduledBackup();
    } finally {
      vi.restoreAllMocks();
    }
    const status = await getBackupStatus();
    expect(status.snapshots).toHaveLength(2);
    expect(status.config.recentRuns[0].trigger).toBe("auto");
    expect(status.config.lastAutoSuccessAt).toBe(status.config.lastBackupAt);
    expect(Date.parse(status.config.nextDueAt!)).toBe(
      Date.parse(status.config.lastBackupAt!) + 3_600_000,
    );
  });
});

it.each(["OneDrive-Personal", "iCloud Drive"])("detects %s without scheduling uploads", async name => {
  const folder = join(cloud, name);
  await mkdir(folder, { recursive: true });
  const status = await getBackupStatus();
  expect(status.candidates).toContain(join(folder, "Folio-Backups"));
  expect(status.config.autoEnabled).toBe(false);
});

it("restores an authenticated archive and refuses a wrong key or a plaintext downgrade", async () => {
  const target = await drive();
  writeDatabase();
  await mkdir(join(data, "pdfs"));
  await writeFile(join(data, "pdfs", "report.pdf"), "%PDF-1.7\nmock report");
  vi.stubEnv("FOLIO_DB_PATH", "");
  vi.stubEnv("FOLIO_BACKUP_KEY", "aa".repeat(32));
  const result = await runBackup();
  const archive = join(target, "database", result.snapshot);
  const restored = join(root, "restored");
  expect(await readdir(target)).toEqual(["database"]);
  expect(await readdir(join(target, "database"))).toEqual([result.snapshot]);
  expect((await readFile(archive)).includes("A saved note")).toBe(false);
  const restore = () => execFileSync(process.execPath, [
    "scripts/restore-backup.mjs", archive, restored,
  ], { stdio: "pipe" });
  vi.stubEnv("FOLIO_BACKUP_KEY", "bb".repeat(32));
  expect(restore).toThrow();
  await expect(readdir(restored)).rejects.toMatchObject({ code: "ENOENT" });
  vi.stubEnv("FOLIO_BACKUP_KEY", "aa".repeat(32));
  restore();
  expect(await readFile(join(restored, "pdfs", "report.pdf"), "utf8")).toContain("mock report");
  const db = new Database(join(restored, "database", "app-latest.sqlite"), { readonly: true });
  try {
    expect(db.prepare("SELECT markdown FROM notes").pluck().get()).toBe("A saved note");
  } finally { db.close(); }
  vi.stubEnv("FOLIO_BACKUP_KEY", "");
  await expect(runBackup()).rejects.toThrow("加密快照");
});

it("activates only verified desktop copies on restart and preserves the live library", async () => {
  const target = await drive();
  const live = writeDatabase();
  const key = "ab".repeat(32);
  vi.stubGlobal("openfolio", {keys:{backup:key}});
  try {
    await updateBackupSettings({targetDir:target});
    const { snapshot } = await runBackup();
    live.exec("INSERT INTO notes VALUES ('newer')");
    const { PUT } = await import("@/app/api/backup/route");
    const recover = () => PUT(new Request("http://localhost/api/backup",{
      method:"PUT",headers:{"Content-Type":"application/json"}, body:JSON.stringify({snapshot,confirm:true})
    }));
    const marker=join(data,"active-library");
    globalThis.openfolio!.keys.backup="cd".repeat(32);
    expect((await recover()).status).toBe(400);
    await expect(readFile(marker)).rejects.toMatchObject({code:"ENOENT"});
    globalThis.openfolio!.keys.backup=key;
    const archive=join(target,"database",snapshot);
    const bytes=await readFile(archive);
    const bad=Buffer.from(bytes);
    bad[34]^=1;
    await writeFile(archive,bad);
    expect((await recover()).status).toBe(400);
    await expect(readFile(marker)).rejects.toMatchObject({code:"ENOENT"});
    await writeFile(archive,bytes);
    const response=await recover();
    expect(response.status).toBe(200);
    const restored = new Database(join(data,await readFile(marker,"utf8"),"app.db"),{readonly:true});
    try { expect(restored.prepare("SELECT markdown FROM notes").pluck().all()).toEqual(["A saved note"]); }
    finally {restored.close();}
    expect(live.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(2);
  } finally {vi.unstubAllGlobals();}
});
