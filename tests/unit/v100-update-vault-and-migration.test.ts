import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import { prepareDesktopLibrary } from "@/server/db/desktop-library";
import { GET as getDesktop } from "@/app/api/desktop/route";
import {
  pruneRollbackSnapshots,
  updateRequest,
} from "@/server/desktop/update";
import { storageLedger } from "@/server/import-legacy/storage-ledger";
import {
  freezeCopiedWork,
  readMigrationNotice,
} from "@/server/research/work/holds";
import {
  NextGenerationUpdateBanner,
  VaultStatusBanner,
} from "@/components/settings/desktop";
import { beforeV019 } from "./legacy-schema";
import { renderLocalized } from "./i18n-render";

function hashDir(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (cur: string, rel = "") => {
    for (const entry of readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(cur, entry.name);
      const key = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, key);
      else if (entry.isFile()) {
        result[key] = createHash("sha256").update(readFileSync(full)).digest("hex");
      }
    }
  };
  walk(dir);
  return result;
}

describe("P0-1 & P2-1: cross-generation update contract & rollback DB pruning", () => {
  let root: string;
  let repo: database.Repository;

  const invoke = (op: string, body?: unknown) =>
    updateRequest(
      op,
      new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "folio-v100-update-")));
    mkdirSync(join(root, "updates"));
    repo = database.openRepository(join(root, "app.db"));
    vi.spyOn(database, "repository").mockReturnValue(repo);
    vi.stubEnv("FOLIO_DATA_DIR", root);
  });

  afterEach(() => {
    repo.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  });

  it("returns nextGeneration: true cleanly on check without throwing HTTP 502 and blocks in-place download/install with UPDATE_NEXT_GENERATION", async () => {
    const native = vi.fn(async (op: string) => {
      if (op === "check_update") {
        return {
          available: true,
          nextGeneration: true,
          current: "0.19.1",
          latest: "1.0.0",
          releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
          notesZh: "v1.0.0 跨代发布",
          notesEn: "v1.0.0 major release",
        };
      }
      throw new Error("unexpected op " + op);
    });
    vi.stubGlobal("openfolio", { keys: {}, native });

    const checked = await invoke("check");
    expect(checked.status).toBe(200);
    expect(await checked.json()).toMatchObject({
      available: true,
      nextGeneration: true,
      current: "0.19.1",
      latest: "1.0.0",
      releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
    });

    const dl = await invoke("download", {});
    expect(dl.status).toBe(409);
    expect(dl.headers.get("X-OpenFOLIO-Reason")).toBe("UPDATE_NEXT_GENERATION");

    const inst = await invoke("install", { installToken: "a".repeat(64) });
    expect(inst.status).toBe(409);
    expect(inst.headers.get("X-OpenFOLIO-Reason")).toBe("UPDATE_NEXT_GENERATION");

    const zhBanner = renderLocalized(
      createElement(NextGenerationUpdateBanner, {
        latest: "1.0.0",
        releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
      }),
      "zh-CN",
    );
    expect(zhBanner).toContain("新大版本 v1.0.0 已发布");
    expect(zhBanner).toContain("并列安装");
    expect(zhBanner).toContain(
      "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
    );

    const enBanner = renderLocalized(
      createElement(NextGenerationUpdateBanner, {
        latest: "1.0.0",
        releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
      }),
      "en-US",
    );
    expect(enBanner).toContain("Major release v1.0.0 is available");
    expect(enBanner).toContain("install side by side");
    expect(enBanner).toContain(
      "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
    );
  });

  it("handles UPDATE_NEXT_GENERATION thrown by native check_update or install_update without reporting 502", async () => {
    const runId = "1".repeat(64);
    const installToken = "2".repeat(64);
    const fileName = "openFOLIO_1.0.0_arm64.dmg";
    const payload = "pkg";
    const sha256 = createHash("sha256").update(payload).digest("hex");
    const manifest = `${sha256}  ${fileName}\n`;

    // Case 1: check_update throws UPDATE_NEXT_GENERATION
    vi.stubGlobal("openfolio", {
      keys: {},
      native: vi.fn(async () => {
        throw new Error("UPDATE_NEXT_GENERATION: v1.0.0");
      }),
    });
    const res1 = await invoke("check");
    expect(res1.status).toBe(200);
    expect(await res1.json()).toMatchObject({
      available: true,
      nextGeneration: true,
      latest: "1.0.0",
      releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
    });

    // Case 2: install_update throws UPDATE_NEXT_GENERATION
    vi.stubGlobal("openfolio", {
      keys: {},
      native: vi.fn(async (op: string) => {
        if (op === "check_update") {
          return {
            available: true,
            current: "0.19.1",
            latest: "1.0.0",
            releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/tag/v1.0.0",
            asset: { name: fileName, size: payload.length },
            runId,
          };
        }
        if (op === "download_update") {
          writeFileSync(join(root, "updates", fileName + ".part"), payload);
          return { fileName, manifest, size: payload.length, sha256 };
        }
        if (op === "verify_update") {
          return { fileName, installToken, sha256 };
        }
        if (op === "install_update") {
          throw new Error("UPDATE_NEXT_GENERATION");
        }
        return { ok: true };
      }),
    });
    await invoke("check");
    await (await invoke("download", { runId })).text();
    const res2 = await invoke("install", { installToken });
    expect(res2.status).toBe(409);
    expect(res2.headers.get("X-OpenFOLIO-Reason")).toBe("UPDATE_NEXT_GENERATION");
    expect(await res2.text()).toContain("并列安装");
  });

  it("prunes rollback/<uuid>.db snapshots to the latest 2 copies and counts rollback/ bytes in storageLedger", async () => {
    const rollbackDir = join(root, "rollback");
    mkdirSync(rollbackDir, { recursive: true });
    const ids = [
      "00000000-0000-4000-8000-000000000001.db",
      "00000000-0000-4000-8000-000000000002.db",
      "00000000-0000-4000-8000-000000000003.db",
      "00000000-0000-4000-8000-000000000004.db",
    ];
    const baseTime = Date.now() - 10_000;
    ids.forEach((name, idx) => {
      const p = join(rollbackDir, name);
      writeFileSync(p, "x".repeat(100 + idx * 10));
      const t = new Date(baseTime + idx * 1000);
      utimesSync(p, t, t);
    });

    pruneRollbackSnapshots(rollbackDir, 2, ids[3]);
    expect(readdirSync(rollbackDir).sort()).toEqual([ids[2], ids[3]]);

    // Also verify storageLedger includes rollback/ bytes in databaseBytes
    const orig = join(root, "managed");
    const libId = "c".repeat(32);
    const libRoot = join(orig, "v0.19", libId);
    mkdirSync(join(orig, "v0.19", "entry"), { recursive: true });
    mkdirSync(join(libRoot, "rollback"), { recursive: true });
    writeFileSync(join(orig, "v0.19", "entry", "current"), libId);
    writeFileSync(join(libRoot, "active-library"), "base");
    writeFileSync(join(libRoot, "app.db"), "a".repeat(50));
    writeFileSync(join(libRoot, "rollback", ids[2]), "b".repeat(120));
    writeFileSync(join(libRoot, "rollback", ids[3]), "c".repeat(130));
    vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", orig);
    vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", libRoot);
    vi.stubEnv("FOLIO_DATA_DIR", libRoot);

    const ledger = await storageLedger();
    expect(ledger.generations[0].databaseBytes).toBe(300);
    expect(ledger.logicalBytes).toBe(300);
  });
});

describe("P1-3 & P2-4: vaultStatus contract, VaultStatusBanner, and 500ms busy_timeout", () => {
  let root: string;
  let repo: database.Repository;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "folio-vault-status-")));
    repo = database.openRepository(join(root, "app.db"));
    vi.spyOn(database, "repository").mockReturnValue(repo);
    vi.stubEnv("FOLIO_DATA_DIR", root);
    vi.stubEnv("OPENFOLIO_SMOKE", "1");
  });

  afterEach(() => {
    repo.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  });

  it("raises SQLite default busy_timeout to 500ms and exposes vaultStatus in /api/desktop", async () => {
    expect(repo.client.pragma("busy_timeout", { simple: true })).toBe(500);

    vi.stubGlobal("openfolio", { keys: {}, connector: "tok" });
    vi.stubEnv("OPENFOLIO_VAULT_STATUS", "");
    const okRes = await getDesktop().json();
    expect(okRes.vaultStatus).toBe("ok");

    vi.stubEnv("OPENFOLIO_VAULT_STATUS", "denied");
    const deniedRes = await getDesktop().json();
    expect(deniedRes.vaultStatus).toBe("denied");

    const zhBanner = renderLocalized(
      createElement(VaultStatusBanner, { vaultStatus: "denied" }),
      "zh-CN",
    );
    expect(zhBanner).toContain("data-vault-status-banner=\"denied\"");
    expect(zhBanner).toContain("系统钥匙串读取授权被拒绝");

    const enBanner = renderLocalized(
      createElement(VaultStatusBanner, { vaultStatus: "denied" }),
      "en-US",
    );
    expect(enBanner).toContain("System keychain access was denied");

    expect(
      renderLocalized(createElement(VaultStatusBanner, { vaultStatus: "ok" }), "zh-CN"),
    ).toBe("");
  });
});

describe("P1-5 & P2-5: holds.ts fidelity & dirty interest_signals token tolerant cross-gen migration", () => {
  let temp: string;

  beforeEach(() => {
    temp = realpathSync(mkdtempSync(join(tmpdir(), "folio-migration-fidelity-")));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(temp, { recursive: true, force: true });
  });

  it("preserves work_steps.output_json for delivered/cancelled/failed items while clearing unfinished items and recording migrationNotice", () => {
    const repo = database.openRepository(join(temp, "app.db"));
    try {
      const db = repo.client;
      db.exec(`
        INSERT INTO work_items(id,request_id,request_hash,library_scope,spec_json,state,created_at,updated_at)
        VALUES
          ('w-done','r1','h1','s1','{}','delivered','',''),
          ('w-cancelled','r2','h2','s1','{}','cancelled','',''),
          ('w-failed','r3','h3','s1','{}','failed','',''),
          ('w-running','r4','h4','s1','{}','running','',''),
          ('w-needs-you','r5','h5','s1','{}','needs_you','','');
        INSERT INTO work_steps(item_id,step_key,position,kind,label,state,lease_epoch,lease_until,output_json,updated_at)
        VALUES
          ('w-done','s',0,'verify','Done','succeeded',1,NULL,'{"result":"final"}',''),
          ('w-cancelled','s',0,'verify','Cancelled','succeeded',1,NULL,'{"result":"cancelled-keep"}',''),
          ('w-failed','s',0,'verify','Failed','failed',1,NULL,'{"result":"failed-keep"}',''),
          ('w-running','s',0,'verify','Running','running',2,999999999,'{"partial":true}',''),
          ('w-needs-you','s',0,'verify','Waiting','succeeded',2,NULL,'{"draft":true}','');
        INSERT INTO reading_plans_v2(scope,id,seq,phase,payload,digest)
        VALUES ('scope-1','plan-1',1,'open','{}','d1');
        INSERT INTO watch_bindings(id,name,source_type,source_id,scope_digest,schedule,enabled,cursor,last_checked_at,delta_json)
        VALUES ('watch-1','My Watch','direction','d1','dig','daily',1,5,'','{}');
      `);

      const summary = freezeCopiedWork(db);
      expect(summary).toMatchObject({
        clearedReadingPlans: 1,
        pausedWatches: 1,
      });

      const outputs = Object.fromEntries(
        (
          db
            .prepare("SELECT item_id, output_json FROM work_steps")
            .all() as Array<{ item_id: string; output_json: string | null }>
        ).map((r) => [r.item_id, r.output_json]),
      );
      expect(outputs["w-done"]).toBe('{"result":"final"}');
      expect(outputs["w-cancelled"]).toBe('{"result":"cancelled-keep"}');
      expect(outputs["w-failed"]).toBe('{"result":"failed-keep"}');
      expect(outputs["w-running"]).toBeNull();
      expect(outputs["w-needs-you"]).toBeNull();

      const notice = readMigrationNotice(db);
      expect(notice).toMatchObject({
        kind: "upgrade",
        clearedReadingPlans: 1,
        pausedWatches: 1,
      });
    } finally {
      repo.close();
    }
  });

  it("migrates v0.18 library with legacy path-like interest_signals attachment_token without modifying v0.18 files", async () => {
    const original = join(temp, "root");
    const scratch = join(temp, "seed-v018");
    const oldId = "a".repeat(32);
    const newId = "d".repeat(32);
    const v018Dir = join(original, "v0.18", oldId);
    const v019Dir = join(original, "v0.19", newId);
    mkdirSync(join(original, "v0.18", "entry"), { recursive: true });
    mkdirSync(join(v018Dir, "pdfs"), { recursive: true });
    writeFileSync(join(original, "v0.18", "entry", "current"), oldId);
    writeFileSync(join(v018Dir, "active-library"), "base");

    // Build an authentic v0.18 database in scratch (since v0.18 is write-protected)
    // and place it into v0.18/<id>/app.db.
    const oldRepo = database.openRepository(join(scratch, "app.db"));
    try {
      const oldDb = oldRepo.client;
      beforeV019(oldDb);
      const pdfBytes = Buffer.from("%PDF-1.7\nlegacy pdf\n");
      const oldPdfPath = join(v018Dir, "pdfs", "legacy.pdf");
      writeFileSync(oldPdfPath, pdfBytes);
      const sha = createHash("sha256").update(pdfBytes).digest("hex");
      const now = new Date().toISOString();
      oldDb
        .prepare(
          `INSERT INTO papers (id, unique_key, title, authors_json, external_url, pdf_path, pdf_status, metadata_json, created_at, updated_at)
           VALUES ('p-legacy', 'k-legacy', 'Legacy Paper', '[]', 'https://example.org/p-legacy', ?, 'ready', ?, ?, ?)`,
        )
        .run(oldPdfPath, JSON.stringify({ pdfSha256: sha, pdfVersion: 1 }), now, now);

      // Insert 1 canonical signal (should survive!) and 1 dirty path-like token signal (purged by interest_pdf_changed trigger!)
      const insertSignal = oldDb.prepare(`
        INSERT INTO interest_signals (
          id, dedupe_key, paper_id, subject_title, signal_kind, strength, polarity,
          facet, concept_key, concept_label, direction_ids_json, attachment_token,
          source_surface, base_weight, event_count, occurred_at, created_at, updated_at
        ) VALUES (?, ?, 'p-legacy', 'Legacy Paper', 'highlight', 'explicit', 1,
          'method', ?, ?, '[]', ?, 'reader', 1.0, 1, ?, ?, ?)
      `);
      const nowMs = Date.now();
      insertSignal.run(
        "sig-good",
        "dk-good",
        "good",
        "Good",
        `p-legacy:1:${sha}`,
        nowMs,
        now,
        now,
      );
      insertSignal.run(
        "sig-dirty",
        "dk-dirty",
        "dirty",
        "Dirty",
        oldPdfPath, // Non-canonical legacy path-like attachment_token!
        nowMs,
        now,
        now,
      );
      oldDb.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      oldRepo.close();
    }
    writeFileSync(join(v018Dir, "app.db"), readFileSync(join(scratch, "app.db")));
    rmSync(scratch, { recursive: true, force: true });

    const beforeV018 = hashDir(join(original, "v0.18"));

    vi.stubEnv("OPENFOLIO_ORIGINAL_ROOT", original);
    vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", v019Dir);
    vi.stubEnv("FOLIO_DATA_DIR", v019Dir);
    vi.stubEnv("FOLIO_DB_PATH", "");

    const prepared = await prepareDesktopLibrary();
    try {
      const remainingIds = prepared.repo.client
        .prepare("SELECT id FROM interest_signals ORDER BY id")
        .pluck()
        .all();
      expect(remainingIds).toEqual(["sig-good"]);
      expect(existsSync(join(v019Dir, "pdfs", "legacy.pdf"))).toBe(true);
      await prepared.activate();
    } finally {
      prepared.repo.close();
    }

    // Legacy v0.18 files MUST be 100% untouched byte-for-byte
    expect(hashDir(join(original, "v0.18"))).toEqual(beforeV018);
  });
});
