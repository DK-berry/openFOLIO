import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeRealPath,
  stripWindowsVerbatimPrefix,
} from "@/server/import-legacy/storage";
import {
  buildCliEnv,
  buildCliInvocation,
  candidateCliDirs,
  candidateCliFiles,
  cleanupStaleCliTempDirs,
  formatWindowsCmdCommand,
  locate,
  resolveWindowsCmdShim,
} from "@/server/desktop/accounts";
import {
  createTarArchive,
  extractTarArchive,
  listTarEntries,
  normalizeSafeTarEntryPath,
} from "@/server/backup/tar";
import {
  restoreDesktopBackup,
  runBackup,
  updateBackupSettings,
} from "@/server/backup";
import { prepareDesktopLibrary } from "@/server/db/desktop-library";
import { openRepository } from "@/server/db";
import { rollback } from "@/server/import-legacy";

describe("P1-1: Windows verbatim path normalization", () => {
  it("strips \\\\?\\ drive and UNC prefixes on win32 and normalizes drive letter case", () => {
    expect(
      stripWindowsVerbatimPrefix(
        "\\\\?\\C:\\Users\\测试 用户\\AppData\\Roaming\\openFOLIO",
        "win32",
      ),
    ).toBe("C:\\Users\\测试 用户\\AppData\\Roaming\\openFOLIO");
    expect(
      stripWindowsVerbatimPrefix("\\\\?\\UNC\\fileserver\\share\\openFOLIO", "win32"),
    ).toBe("\\\\fileserver\\share\\openFOLIO");
    expect(
      normalizeRealPath("\\\\?\\c:\\Users\\张三\\openFOLIO", "win32"),
    ).toBe("C:\\Users\\张三\\openFOLIO");
    expect(normalizeRealPath("c:\\Users\\张三\\openFOLIO", "win32")).toBe(
      normalizeRealPath("\\\\?\\C:\\Users\\张三\\openFOLIO", "win32"),
    );
    // No-op on POSIX platforms
    expect(stripWindowsVerbatimPrefix("/tmp/openFOLIO", "darwin")).toBe(
      "/tmp/openFOLIO",
    );
  });
});

describe("P1-2 & P2-1: Windows CLI probing, env allowlist, safe .cmd execution & temp cleanup", () => {
  it("probes .cmd/.bat shims and Windows package manager directories (Antigravity, pnpm, scoop, nvm, fnm)", () => {
    const winEnv: Record<string, string> = {
      PATH: "C:\\Windows\\System32",
      APPDATA: "C:\\Users\\测试\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\测试\\AppData\\Local",
      USERPROFILE: "C:\\Users\\测试",
      ProgramFiles: "C:\\Program Files",
      NVM_SYMLINK: "C:\\Program Files\\nodejs",
      FNM_DIR: "C:\\Users\\测试\\AppData\\Roaming\\fnm",
    };

    const agyDirs = candidateCliDirs("agy", {
      platform: "win32",
      env: winEnv,
      home: "C:\\Users\\测试",
      listDir: (dir) =>
        dir.endsWith("node-versions") ? ["v22.14.0", "v24.1.0"] : [],
    });
    expect(agyDirs).toContain(
      "C:\\Users\\测试\\AppData\\Local\\Programs\\Antigravity\\bin",
    );
    expect(agyDirs).toContain("C:\\Users\\测试\\AppData\\Local\\pnpm");
    expect(agyDirs).toContain("C:\\Users\\测试\\scoop\\shims");
    expect(agyDirs).toContain("C:\\Program Files\\nodejs");
    expect(agyDirs).toContain(
      "C:\\Users\\测试\\AppData\\Roaming\\fnm\\aliases\\default",
    );
    expect(agyDirs).toContain(
      "C:\\Users\\测试\\AppData\\Roaming\\fnm\\node-versions\\v24.1.0\\installation",
    );

    expect(candidateCliFiles("C:\\Users\\测试\\AppData\\Local\\pnpm", "codex", "win32")).toEqual([
      "C:\\Users\\测试\\AppData\\Local\\pnpm\\codex.exe",
      "C:\\Users\\测试\\AppData\\Local\\pnpm\\codex.cmd",
      "C:\\Users\\测试\\AppData\\Local\\pnpm\\codex.bat",
      "C:\\Users\\测试\\AppData\\Local\\pnpm\\node_modules\\@openai\\codex\\bin\\codex.js",
      "C:\\Users\\测试\\AppData\\Local\\pnpm\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js",
    ]);

    const foundAgy = locate("agy", {
      platform: "win32",
      env: winEnv,
      home: "C:\\Users\\测试",
      listDir: () => [],
      isExecutableFile: (f) =>
        f === "C:\\Users\\测试\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
    });
    expect(foundAgy).toBe(
      "C:\\Users\\测试\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
    );

    const foundCodex = locate("codex", {
      platform: "win32",
      env: winEnv,
      home: "C:\\Users\\测试",
      listDir: () => [],
      isExecutableFile: (f) =>
        f === "C:\\Users\\测试\\scoop\\shims\\codex.cmd",
    });
    expect(foundCodex).toBe("C:\\Users\\测试\\scoop\\shims\\codex.cmd");
  });

  it("includes required Windows system variables in the subprocess env allowlist", () => {
    const env = buildCliEnv("C:\\Users\\Alice\\AppData\\Roaming\\npm\\codex.cmd", {
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      sourceEnv: {
        Path: "C:\\Windows\\System32",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
        windir: "C:\\Windows",
        HOMEDRIVE: "C:",
        HOMEPATH: "\\Users\\Alice",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        SECRET_API_KEY: "must-not-leak",
      },
    });
    expect(env.PATHEXT).toBe(".COM;.EXE;.BAT;.CMD");
    expect(env.COMSPEC).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(env.WINDIR).toBe("C:\\Windows");
    expect(env.HOMEDRIVE).toBe("C:");
    expect(env.HOMEPATH).toBe("\\Users\\Alice");
    expect(env["ProgramFiles(x86)"]).toBe("C:\\Program Files (x86)");
    expect(env.SECRET_API_KEY).toBeUndefined();
  });

  it("prefers direct node execution for .cmd shims and isolates fallback cmd.exe arguments against shell injection", () => {
    const shimPath = "C:\\Users\\Alice\\AppData\\Roaming\\npm\\codex.cmd";
    const expectedJs =
      "C:\\Users\\Alice\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js";
    const shimContent = [
      "@ECHO off",
      'IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe") ELSE (SET "_prog=node")',
      'endLocal & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    ].join("\r\n");

    const resolved = resolveWindowsCmdShim(shimPath, {
      platform: "win32",
      readText: () => shimContent,
      isRegularFile: (p) => p === expectedJs,
    });
    expect(resolved).toEqual({ kind: "node", script: expectedJs });

    const direct = buildCliInvocation(shimPath, ["exec", "--model", "gpt-5"], {
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      sourceEnv: { COMSPEC: "C:\\Windows\\System32\\cmd.exe" },
      readText: () => shimContent,
      isRegularFile: (p) => p === expectedJs,
    });
    expect(direct.bin).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(direct.argv).toEqual([expectedJs, "exec", "--model", "gpt-5"]);
    expect(direct.windowsVerbatimArguments).toBeUndefined();

    // Fallback when .cmd shim has no direct JS/exe target
    const fallback = buildCliInvocation(
      "C:\\Users\\Alice\\bin\\agy.cmd",
      ["--model", "test&calc.exe|whoami%TEMP%"],
      {
        platform: "win32",
        sourceEnv: { COMSPEC: "C:\\Windows\\System32\\cmd.exe" },
        readText: () => "@echo off\r\ncall internal_launcher %*\r\n",
        isRegularFile: () => false,
      },
    );
    expect(fallback.bin).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(fallback.argv.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(fallback.windowsVerbatimArguments).toBe(true);
    // Metacharacters are escaped with ^ so cmd.exe treats them as data
    expect(fallback.argv[3]).toContain("^&calc.exe^|whoami^%TEMP^%");
    expect(() =>
      formatWindowsCmdCommand("C:\\Users\\Alice\\bin\\agy.cmd", ["bad\ncalc"]),
    ).toThrow(/control character/i);
  });

  it("cleans up expired openfolio-login-* and openfolio-ai-* temp directories while keeping fresh ones and symlinks untouched", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "folio-tmp-sweep-")));
    try {
      const staleLogin = join(base, "openfolio-login-old123");
      const staleAi = join(base, "openfolio-ai-old456");
      const freshLogin = join(base, "openfolio-login-fresh1");
      const unrelated = join(base, "other-dir-123");
      const realTarget = join(base, "target-dir");
      const symlinkDir = join(base, "openfolio-login-link1");
      for (const d of [staleLogin, staleAi, freshLogin, unrelated, realTarget]) {
        mkdirSync(d, { recursive: true });
      }
      symlinkSync(realTarget, symlinkDir);

      const now = Date.now();
      const oldTime = new Date(now - 60 * 60_000);
      utimesSync(staleLogin, oldTime, oldTime);
      utimesSync(staleAi, oldTime, oldTime);

      const removed = cleanupStaleCliTempDirs({
        baseDir: base,
        now,
        maxAgeMs: 30 * 60_000,
        force: true,
      });
      expect(removed).toBe(2);
      expect(existsSync(staleLogin)).toBe(false);
      expect(existsSync(staleAi)).toBe(false);
      expect(existsSync(freshLogin)).toBe(true);
      expect(existsSync(unrelated)).toBe(true);
      expect(existsSync(realTarget)).toBe(true);
      expect(existsSync(symlinkDir)).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("P1-2 & P1-5: Pure-Node UTF-8 POSIX ustar/PAX TAR + logos/ backup→restore→restart→rollback loop", () => {
  let temp: string;

  beforeEach(() => {
    temp = realpathSync(mkdtempSync(join(tmpdir(), "folio-tar-backup-")));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(temp, { recursive: true, force: true });
  });

  it("packs and unpacks Chinese UTF-8 paths and >100-byte paths via PAX, interoperates with system tar, and rejects traversal", async () => {
    const src = join(temp, "中文源目录 样本");
    const longDir = join(
      src,
      "pdfs",
      "深度长目录_" + "文".repeat(40),
    );
    mkdirSync(longDir, { recursive: true });
    mkdirSync(join(src, "logos"), { recursive: true });
    const pdfPayload = Buffer.from("%PDF-1.7\n中文内容测试\n", "utf8");
    const logoPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    writeFileSync(join(longDir, "论文_2027.pdf"), pdfPayload);
    writeFileSync(join(src, "logos", "柳叶刀_logo.png"), logoPayload);

    const archive = join(temp, "归档测试.tar");
    await createTarArchive(src, archive);

    const listed = await listTarEntries(archive);
    expect(listed.some((e) => e.path.includes("论文_2027.pdf"))).toBe(true);
    expect(listed.some((e) => e.path === "./logos/柳叶刀_logo.png")).toBe(true);

    // Pure Node extraction
    const destNode = join(temp, "out-node");
    mkdirSync(destNode);
    await extractTarArchive(archive, destNode);
    expect(
      readFileSync(join(destNode, "pdfs", "深度长目录_" + "文".repeat(40), "论文_2027.pdf")),
    ).toEqual(pdfPayload);
    expect(readFileSync(join(destNode, "logos", "柳叶刀_logo.png"))).toEqual(logoPayload);

    // Interoperability check with system tar (used by scripts/restore-backup.mjs)
    const destSys = join(temp, "out-sys");
    mkdirSync(destSys);
    execFileSync("tar", ["-xf", archive, "-C", destSys]);
    expect(readFileSync(join(destSys, "logos", "柳叶刀_logo.png"))).toEqual(logoPayload);

    // Path safety checks
    expect(() => normalizeSafeTarEntryPath("../evil.txt")).toThrow();
    expect(() => normalizeSafeTarEntryPath("./a/../evil.txt")).toThrow();
    expect(() => normalizeSafeTarEntryPath("./a\\b")).toThrow();
    expect(() => normalizeSafeTarEntryPath("./C:/evil")).toThrow();
    expect(() => normalizeSafeTarEntryPath("/etc/passwd")).toThrow();
    expect(normalizeSafeTarEntryPath("./logos/柳叶刀_logo.png")).toBe("logos/柳叶刀_logo.png");
  });

  it("completes encrypted backup -> restore -> restart -> rollback with venues.logo_path and Chinese paths", async () => {
    const original = join(temp, "用户目录 openFOLIO");
    const id = "b".repeat(32);
    const root = join(original, "v0.19", id);
    const cloud = join(temp, "云盘备份");
    mkdirSync(original, { recursive: true });
    mkdirSync(cloud, { recursive: true });

    const key = "12".repeat(32);
    vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", original);
    vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", root);
    vi.stubEnv("FOLIO_DATA_DIR", root);
    vi.stubEnv("FOLIO_DB_PATH", "");
    vi.stubGlobal("openfolio", { keys: { backup: key } });

    // Initialize a real published v0.19 library via prepareDesktopLibrary()
    const initial = await prepareDesktopLibrary();
    const now = new Date().toISOString();
    const logoPath = join(root, "logos", "lancet-中文.png");
    const logoBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
    const pdfPath = join(root, "pdfs", "空间转录组.pdf");
    const pdfBytes = Buffer.from("%PDF-1.7\n%mock pdf content\n");
    const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");
    try {
      mkdirSync(join(root, "logos"), { recursive: true });
      mkdirSync(join(root, "pdfs"), { recursive: true });
      writeFileSync(logoPath, logoBytes);
      writeFileSync(pdfPath, pdfBytes);

      initial.repo.client
        .prepare(
          `INSERT INTO venues (id, abbr, full_name, kind, rank_system, rank_value, connector_type, connector_config_json, logo_path, created_at, updated_at)
           VALUES ('v-lancet', 'Lancet', 'The Lancet Oncology', 'journal', 'custom', 'A+', 'openalex', '{}', ?, ?, ?)`,
        )
        .run(logoPath, now, now);
      initial.repo.client
        .prepare(
          `INSERT INTO papers (id, unique_key, title, authors_json, external_url, pdf_path, pdf_status, metadata_json, created_at, updated_at)
           VALUES ('p-1', 'u-1', 'Spatial Oncology', '[]', 'https://example.org/p-1', ?, 'ready', ?, ?, ?)`,
        )
        .run(pdfPath, JSON.stringify({ pdfSha256: pdfSha }), now, now);
      await initial.activate();
    } finally {
      initial.repo.close();
    }

    // 1. Encrypted backup
    await updateBackupSettings({ targetDir: cloud });
    const summary = await runBackup();
    expect(summary.snapshot.endsWith(".folio")).toBe(true);

    // Modify live DB after backup so we can distinguish restored vs base on rollback
    const liveAfter = openRepository(join(root, "app.db"), { desktop: "existing" });
    liveAfter.client
      .prepare(
        `INSERT INTO papers (id, unique_key, title, authors_json, external_url, created_at, updated_at)
         VALUES ('p-after', 'u-after', 'Added After Backup', '[]', 'https://example.org/p-after', ?, ?)`,
      )
      .run(now, now);
    liveAfter.close();

    // 2. Restore encrypted backup (creates restored-<uuid> and next-library pointer)
    const restoredResult = await restoreDesktopBackup(summary.snapshot);
    expect(restoredResult.restartRequired).toBe(true);
    const restoredDir = join(root, restoredResult.library);
    expect(existsSync(join(restoredDir, "logos", "lancet-中文.png"))).toBe(true);
    expect(readFileSync(join(restoredDir, "logos", "lancet-中文.png"))).toEqual(logoBytes);

    // 3. Restart into restored library via prepareDesktopLibrary() (MUST pass validation & rebind!)
    vi.stubEnv("FOLIO_DATA_DIR", restoredDir);
    const started = await prepareDesktopLibrary();
    try {
      const venueLogo = started.repo.client
        .prepare("SELECT logo_path FROM venues WHERE id='v-lancet'")
        .pluck()
        .get() as string;
      expect(venueLogo).toBe(join(restoredDir, "logos", "lancet-中文.png"));
      expect(
        started.repo.client.prepare("SELECT COUNT(*) FROM papers").pluck().get(),
      ).toBe(1);
      expect(
        started.repo.client.pragma("integrity_check", { simple: true }),
      ).toBe("ok");
      await started.activate();
    } finally {
      started.repo.close();
    }
    expect(readFileSync(join(root, "active-library"), "utf8")).toBe(
      restoredResult.library,
    );

    // 4. Rollback back to base and restart
    const runId = restoredResult.library.slice("restored-".length);
    await rollback(root, runId);
    expect(readFileSync(join(root, "next-library"), "utf8")).toBe("base");
    vi.stubEnv("FOLIO_DATA_DIR", root);
    const rolledBack = await prepareDesktopLibrary();
    try {
      expect(
        rolledBack.repo.client.prepare("SELECT COUNT(*) FROM papers").pluck().get(),
      ).toBe(2);
      expect(
        rolledBack.repo.client.prepare("SELECT logo_path FROM venues WHERE id='v-lancet'").pluck().get(),
      ).toBe(logoPath);
      await rolledBack.activate();
    } finally {
      rolledBack.repo.close();
    }
    expect(readFileSync(join(root, "active-library"), "utf8")).toBe("base");

    // Verify no stale .failed-* markers were created
    expect(
      readdirSync(root).filter((name) => name.startsWith(".failed-")),
    ).toEqual([]);
  });
});
