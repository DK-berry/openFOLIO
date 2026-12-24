import { describe, expect, it, vi, afterEach } from "vitest";
import { candidates, recommend } from "@/server/desktop/recommend";
import { validIssn } from "@/shared/issn";
import { venueIssns } from "@/server/connectors/crossref";
import { selection } from "@/server/desktop/runtime";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getModelsConfigPath,
  saveModels,
  getModelsPayload,
} from "@/server/ai/models";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("desktop tracking", () => {
  it("keeps the two Computers & Education journals distinct and collapses punctuation aliases", () => {
    const rows = candidates("AI in Education", [
      {
        title: "Computers & Education: Artificial Intelligence",
        kind: "journal",
        abbr: "CAEAI",
      },
    ]);
    expect(rows.length).toBeGreaterThanOrEqual(15);
    expect(rows.length).toBeLessThanOrEqual(25);
    expect(rows.filter((r) => r.abbr.startsWith("C&E"))).toHaveLength(2);
    expect(rows.map((r) => r.kind)).toContain("conference");
    expect(candidates("机器学习", []).length).toBeGreaterThanOrEqual(15);
  });
  it("rejects bad check digits and passes explicitly added ISSNs to Crossref", () => {
    expect(validIssn("2666-920X")).toBe(true);
    expect(validIssn("2666-9209")).toBe(false);
    expect(
      venueIssns({
        abbr: "Test",
        fullName: "Test",
        connectorConfig: { issn: "2666-920X" },
      }),
    ).toEqual(["2666-920X"]);
  });
  it("runs concurrent requests and preserves curated connector identifiers when offline", async () => {
    vi.stubEnv("FOLIO_DISABLE_LLM", "1");
    let pending = 0,
      peak = 0;
    vi.stubGlobal("fetch", async () => {
      peak = Math.max(peak, ++pending);
      await Promise.resolve();
      pending--;
      throw Error("offline");
    });
    const events: object[] = [];
    await recommend("人工智能教育", new AbortController().signal, (msg) =>
      events.push(msg),
    );
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(16);
    expect(events[0]).toMatchObject({ step: 1 });
    expect(events[1]).toMatchObject({ step: 2 });
    expect(events[2]).toMatchObject({ step: 3, checked: 0 });
    expect(events.at(-1)).toMatchObject({
      step: 4,
      checked: 20,
      verified: 20,
      rows: expect.arrayContaining([
        expect.objectContaining({ abbr: "IJAIED", issn: "1560-4292" }),
        expect.objectContaining({ abbr: "C&E: AI", issn: "2666-920X" }),
        expect.objectContaining({
          abbr: "EDM",
          preset: expect.objectContaining({ connectorType: "dblp" }),
        }),
      ]),
    });
  });
  it("rejects model arguments outside the fixed CLI grammar", () => {
    expect(
      selection.safeParse({ mode: "agy", model: "--command" }).success,
    ).toBe(false);
    expect(selection.safeParse({ mode: "shell" }).success).toBe(false);
  });
});
it("fails closed when the OS vault rejects a write and strips credentials on subsequent saves", async () => {
  const data = mkdtempSync(join(tmpdir(), "folio-vault-"));
  vi.stubEnv("FOLIO_DATA_DIR", data);
  const persist = vi
    .fn()
    .mockRejectedValueOnce(Error("locked"))
    .mockResolvedValue(undefined);
  vi.stubGlobal("openfolio", { keys: {}, persist });
  const input = {
    providerUpdate: { id: "deepseek" as const, apiKey: "temporary-test-value" },
  };
  try {
    await expect(saveModels(input)).rejects.toThrow("系统凭据库");
    expect(existsSync(getModelsConfigPath())).toBe(false);
    await saveModels(input);
    await saveModels({ activeChatProvider: "deepseek" });
    expect(getModelsPayload().providers[0].hasKey).toBe(true);
    expect(readFileSync(getModelsConfigPath(), "utf8")).not.toContain(
      input.providerUpdate.apiKey,
    );
    await saveModels({
      providerUpdate: { id: "deepseek", baseUrl: "https://example.org/v1" },
    });
    expect(persist).toHaveBeenLastCalledWith("deepseek", null);
    expect(getModelsPayload().providers[0].hasKey).toBe(false);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});
