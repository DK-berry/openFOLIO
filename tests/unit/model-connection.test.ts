import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PUT as saveApi } from "@/app/api/models/route";
import { routing, saveRouting } from "@/server/ai/routing";
import { getModelsPayload } from "@/server/ai/models";
import { POST } from "@/app/api/desktop/route";
import { POST as testApi } from "@/app/api/models/test/route";
import { matchesAssignment } from "@/components/settings/assignment-evidence";
import * as tools from "@/server/desktop/accounts";
import { checkCapabilities, resetCliChecks, routeCapabilities } from "@/server/ai/capabilities";
import { apiKeyIssue } from "@/components/settings/api-key";
import { describeEndpointReadiness } from "@/components/settings/model-routing-utils";

let dir: string;
const network = vi.fn();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "model-connection-"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  for (const key of ["AI_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"]) vi.stubEnv(key, "");
  vi.stubGlobal("openfolio", { keys: {} });
  vi.stubGlobal("fetch", network.mockReset());
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function probe(signal?: AbortSignal) {
  const result = await POST(new Request("http://localhost/api/desktop", {
    method: "POST",
    signal,
    body: JSON.stringify({ action: "test", selection: { mode: "ollama", model: "tiny" } }),
  }));
  return result.json();
}

it.each(["zh-CN", "en-US"])("distinguishes local model errors from sign-in (%s)", async (locale) => {
  vi.stubGlobal("openfolio", { keys: {}, uiLocale: { preference: "system", locale } });
  const en = locale === "en-US";
  for (const [reply, expected] of [
    [new TypeError("unreachable"), /11434/],
    [new DOMException("deadline", "TimeoutError"), en ? /timed out/ : /超时/],
    [Response.json({ unexpected: true }), en ? /model list/ : /模型列表/],
    [Response.json({ models: [] }), en ? /no models/i : /没有.*模型/],
    [Response.json({ models: [{ name: "other" }] }), en ? /selected model/ : /所选模型/],
  ] as const) {
    if (reply instanceof Response) network.mockResolvedValueOnce(reply);
    else network.mockRejectedValueOnce(reply);
    const result = await probe();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(expected);
    expect(result.message).not.toMatch(/CLI|登录|sign.in|proxy/i);
  }
  network.mockResolvedValueOnce(Response.json({ models: [{ name: "tiny:latest" }] }));
  expect(await probe()).toMatchObject({ ok: true, models: ["tiny:latest"] });
  expect(network).toHaveBeenCalledTimes(6);
  expect(network).toHaveBeenCalledWith("http://127.0.0.1:11434/api/tags", expect.objectContaining({ redirect: "error" }));
});

it("distinguishes cancellation from disabled checks and does not retry", async () => {
  const controller = new AbortController();
  network.mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  expect(await probe(controller.signal)).toMatchObject({ ok: false, message: expect.stringMatching(/取消/) });
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  expect(await probe()).toMatchObject({ ok: false, message: expect.stringMatching(/离线/) });
  expect(network).toHaveBeenCalledTimes(1);
});

it("does not mistake an empty model inventory for a missing selection", () => {
  const ref = { channel: "ollama", model: "tiny" } as const;
  const readiness = (models: string[]) => describeEndpointReadiness(ref, undefined, undefined, { reachable: true, models });
  expect(readiness([]).text).toMatch(/没有.*模型/);
  expect(readiness(["other"]).text).toMatch(/所选模型/);
  expect(readiness(["tiny:latest"]).ready).toBe(true);
});

it("distinguishes API authentication, timeout and cancellation without echoing a response", async () => {
  vi.stubGlobal("openfolio", { keys: {}, uiLocale: { preference: "system", locale: "en-US" } });
  const run = async (signal?: AbortSignal) => (await testApi(new Request("http://localhost/api/models/test", {
    method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "openai", apiKey: crypto.randomUUID() }),
  }))).json();
  network.mockResolvedValueOnce(new Response("private", { status: 401 }))
    .mockRejectedValueOnce(new DOMException("deadline", "TimeoutError"));
  const denied = await run();
  expect(denied.message).toMatch(/API key/i);
  expect(denied.message).not.toMatch(/private|Ollama|CLI/);
  expect((await run()).message).toMatch(/timed out/);
  const controller = new AbortController();
  network.mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  expect((await run(controller.signal)).message).toMatch(/cancel/i);
  expect(network).toHaveBeenCalledTimes(3);
});

it("checks for a key before changing settings and keeps the existing key only for its destination", async () => {
  const persist = vi.fn();
  vi.stubGlobal("openfolio", { keys: {}, persist });
  const split = saveRouting({ version: 2, unified: false,
    fast: { channel: "agy", model: "", effort: "low" }, deep: { channel: "ollama", model: "tiny" } });
  const save = async (params: object) => (await saveApi(new Request("http://localhost/api/models", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ providerUpdate: { id: "openai", requireKey: true, ...params } }),
  }))).status;
  const configured = () => getModelsPayload().providers.find((p) => p.id === "openai")?.hasKey;
  expect(await save({})).toBe(400);
  expect(configured()).toBe(false);
  expect(persist).not.toHaveBeenCalled();
  expect(await save({ apiKey: crypto.randomUUID() })).toBe(200);
  expect(await save({ model: "changed" })).toBe(200);
  expect(await save({ baseUrl: "https://example.org/v1" })).toBe(400);
  expect(configured()).toBe(true);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(routing()).toEqual(split);
  expect(network).not.toHaveBeenCalled();
});

it("does not treat a blank key as a new credential, or reuse it at a different destination", () => {
  const provider = { hasKey: false, baseUrl: "https://example.org/v1" };
  const draft = { apiKey: "  ", baseUrl: "https://example.org/v1/" };
  expect(apiKeyIssue(provider, draft)).toBe("apiKeyRequired");
  provider.hasKey = true;
  expect(apiKeyIssue(provider, draft)).toBeUndefined();
  draft.baseUrl = "https://example.org/v2";
  expect(apiKeyIssue(provider, draft)).toBe("apiKeyNewUrl");
  expect(apiKeyIssue(provider, { ...draft, apiKey: crypto.randomUUID() })).toBeUndefined();
});

it("only displays a verified assignment at the exact model and effort within its lifetime", () => {
  const ref = { channel: "agy", model: "", effort: "low" } as const;
  const now = Date.now();
  const result = { ...ref, model: "agy", text: "verified", image: "verified",
    request: "succeeded", checkedAt: new Date(now).toISOString() } as const;
  expect(matchesAssignment(ref, result, now)).toBe(true);
  expect(matchesAssignment(ref, { ...result, image: "unsupported" }, now)).toBe(true);
  expect(matchesAssignment(ref, { ...result, effort: undefined }, now)).toBe(false);
  expect(matchesAssignment(ref, { ...result, request: "failed" }, now)).toBe(false);
  expect(matchesAssignment({ ...ref, model: "another" }, result, now)).toBe(false);
  expect(matchesAssignment({ ...ref, effort: "medium" }, result, now)).toBe(false);
  expect(matchesAssignment(ref, result, now + 86_400_000)).toBe(false);
  expect(matchesAssignment(ref, result, now - 1)).toBe(false);
  expect(routeCapabilities({ channel: "ollama", model: "tiny", effort: "high" }, "reader").effort).toBe("high");
});

it("discards only the signing-in tool's checks, including a late reply", async () => {
  const ref = { channel: "claude", model: "sample", effort: "low" } as const;
  vi.spyOn(tools, "locate").mockReturnValue("/synthetic/claude");
  vi.spyOn(tools, "inspectAccount").mockReturnValue({
    id: "claude", installed: true, authorized: null, version: null, modelCount: null,
  });
  const respond = vi.spyOn(tools, "complete").mockImplementation(async (_, prompt) =>
    JSON.stringify({ code: prompt.match(/OF\d{6}/)?.[0] }));
  const run = () => checkCapabilities(ref, new AbortController().signal);
  expect((await run()).text).toBe("verified");
  resetCliChecks("agy");
  expect(routeCapabilities(ref, "reader").text).toBe("verified");
  respond.mockImplementationOnce(async (_, prompt) => {
    resetCliChecks("claude");
    return JSON.stringify({ code: prompt.match(/OF\d{6}/)?.[0] });
  });
  await expect(run()).rejects.toThrow();
  expect(routeCapabilities(ref, "reader").text).toBe("unknown");
  expect(network).not.toHaveBeenCalled();
});
