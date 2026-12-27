import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import * as database from "@/server/db";
import { checksum, verifyDownload, updateRequest } from "@/server/desktop/update";
import { assetName } from "@/shared/desktop-update";
const version = "999.0.0",
  fileName = `openFOLIO_${version}_arm64.dmg`;
const runId = "1".repeat(64),
  installToken = "2".repeat(64);
const payload = "package";
const sha256 = createHash("sha256").update(payload).digest("hex");
const manifest = sha256 + "  " + fileName + "\n";
let root: string, file: string, repo: database.Repository;
const invoke = (op: string, body?: unknown) =>
  updateRequest(
    op,
    new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "updates-")));
  mkdirSync(join(root, "updates"));
  file = join(root, "updates", fileName + ".part");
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
it("accepts only canonical release names and rejects ambiguous checksums", () => {
  for (const bad of ["../" + fileName, "a.exe", fileName + ".exe"])
    expect(assetName.safeParse(bad).success).toBe(false);
  for (const bad of [
    manifest.repeat(2),
    manifest.toLowerCase(),
    manifest.replace("  ", " "),
    manifest.replace("  ", "  ../"),
  ])
    expect(() => checksum(bad, fileName)).toThrow();
  expect(checksum(manifest, fileName)).toBe(sha256);
});
it.each([
  { size: 8 },
  { manifest: manifest.toUpperCase() },
  { sha256: "3".repeat(64) },
  { bytes: "changed" },
])("deletes invalid downloads %#", async (p) => {
  writeFileSync(file, "bytes" in p && p.bytes ? p.bytes : payload);
  await expect(
    verifyDownload(root, { fileName, sha256, manifest, size: 7, ...p }),
  ).rejects.toThrow();
  expect(existsSync(file)).toBe(false);
});
function mockNative(direct = false) {
  const download = Promise.withResolvers<void>();
  let error = "",
    installed = 0,
    cancelled = false;
  const native = vi.fn(
    async (op: string, _args?: unknown, progress?: (e: unknown) => void) => {
      if (op === "check_update" && error === "check") throw Error("offline");
      if (op === "check_update")
        return {
          available: true,
          notesZh: "说明",
          notesEn: "Notes",
          releaseUrl: "https://github.com/DK-berry/openFOLIO/releases/latest",
          publishedAt: "2026-12-25T00:00:00Z",
          current: "0.7.0",
          latest: version,
          ...(direct
            ? { metadataSource: "direct_fallback", fallbackReason: "rate_limited" }
            : {}),
          asset: direct ? { name: fileName } : { name: fileName, size: 7 },
          runId,
        };
      if (op === "download_update") {
        cancelled = false;
        if (error === "disconnect") throw Error("offline");
        if (error === "integrity") throw Error("UPDATE_INTEGRITY");
        writeFileSync(file, payload);
        progress?.({
          downloadedBytes: 7,
          totalBytes: direct ? 0 : 7,
          percent: 100,
          speedBps: 1000,
          etaSec: 0,
        });
        if (error === "slow") await download.promise;
        return { fileName, manifest, size: 7, sha256 };
      }
      if (op === "verify_update") {
        if (error === "signature") throw Error();
        return { fileName, installToken, sha256 };
      }
      if (op === "cancel_update") {
        cancelled = true;
        rmSync(file, { force: true });
        return { ok: true };
      }
      if (op === "install_update") {
        installed++;
        return { ok: true, mode: "synthetic" };
      }
      throw Error("unexpected op");
    },
  );
  vi.stubGlobal("openfolio", { keys: {}, native });
  return {
    fail: (s: string) => {
      error = s;
    },
    installed: () => installed,
    finishDownload: download.resolve,
    cancelled: () => cancelled,
  };
}
it("preserves a rate-limited native check and verifies a download without content length", async () => {
  mockNative(true);
  expect(await (await invoke("check")).json()).toMatchObject({
    metadataSource: "direct_fallback",
    fallbackReason: "rate_limited",
    asset: { name: fileName },
  });
  const frames = await (await invoke("download", { runId })).text();
  expect(frames).toContain('"totalBytes":0');
  expect(frames).toContain("event: verified");
  await invoke("cancel");
});
it("checks both verifiers, streams progress, checkpoints before a one-shot install", async () => {
  const mock = mockNative();
  await invoke("check");
  const stream = await (await invoke("download", { runId })).text();
  expect(stream).toContain("event: progress");
  expect(stream).toContain("event: verified");
  expect((await invoke("install", { installToken: "0".repeat(64) })).status).toBe(409);
  expect((await invoke("install", { installToken })).status).toBe(200);
  expect(readdirSync(join(root, "rollback")).some((n) => n.endsWith(".db"))).toBe(true);
  expect((await invoke("install", { installToken })).status).toBe(409);
  expect(mock.installed()).toBe(1);
});
it("refuses signed verification failures and allows retry after explicit cancellation", async () => {
  const mock = mockNative();
  await invoke("check");
  mock.fail("signature");
  const error = await (await invoke("download", { runId })).text();
  expect(error).toContain("event: error");
  expect(mock.cancelled()).toBe(true);
  expect(existsSync(file)).toBe(false);
  expect((await invoke("install", { installToken })).status).toBe(409);
  mock.fail("slow");
  const result = await invoke("download", { runId });
  await invoke("cancel");
  mock.finishDownload();
  expect(await result.text()).not.toContain("event: verified");
  expect(mock.installed()).toBe(0);
  mock.fail("");
  expect(await (await invoke("download", { runId })).text()).toContain(
    "event: verified",
  );
  await invoke("cancel");
});
it("assembles one manifest for both systems and fails closed on malformed signatures", () => {
  writeFileSync(join(root, fileName), payload);
  for (const suffix of ["windows-x86_64-setup.exe", "darwin-aarch64.app.tar.gz"])
    writeFileSync(join(root, "openFOLIO-" + version + "-" + suffix), payload);
  const args = ["desktop/scripts/assemble-release.mjs", root, version];
  execFileSync(process.execPath, args);
  expect(checksum(readFileSync(join(root, "SHA256SUMS.txt"), "utf8"), fileName)).toBe(
    sha256,
  );
  expect(spawnSync(process.execPath, [...args, "--signed"]).status).not.toBe(0);
  expect(existsSync(join(root, "latest.json"))).toBe(false);
});
it("rejects privileged updates outside the desktop engine", async () => {
  expect((await invoke("check")).status).toBe(403);
});

it("keeps release metadata across status reads and explains check failures", async () => {
  const mock = mockNative();
  const checked = await (await invoke("check")).json();
  expect(checked).toMatchObject({
    notesZh: "说明",
    notesEn: "Notes",
    releaseUrl: expect.any(String),
    publishedAt: expect.any(String),
  });
  expect((await (await invoke("status")).json()).info).toEqual(checked);
  mock.fail("check");
  const failure = await invoke("check");
  expect(failure.status).toBe(502);
  expect(await failure.text()).toContain("暂时无法连接更新服务");
});
it.each([
  ["disconnect", "下载连接中断"],
  ["signature", "SHA-256"],
  ["integrity", "SHA-256"],
])("identifies %s", async (kind, reason) => {
  const mock = mockNative();
  await invoke("check");
  mock.fail(kind);
  expect(await (await invoke("download", { runId })).text()).toContain(reason);
  expect(mock.cancelled()).toBe(true);
});
