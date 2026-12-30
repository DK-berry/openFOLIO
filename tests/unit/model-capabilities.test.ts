import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DELETE, GET, POST } from "@/app/api/models/capabilities/route";
import { GET as preview } from "@/app/api/reader/regions/interpret/route";
import { librarySession } from "@/server/library-session";
import { capabilitiesFor, checkCapabilities } from "@/server/ai/capabilities";
import { resolveAiConfig } from "@/server/ai/provider";
import { saveRouting } from "@/server/ai/routing";
import { updateModelsConfig, webRouting } from "@/server/ai/models";
import * as adapters from "@/server/desktop/accounts";

let dir: string;
const ref = { channel: "openai_api", model: "arbitrary" } as const;
const endpoint = "http://127.0.0.1:54321/v1";
const fixture = "synthetic-credential";
const check = () => checkCapabilities(ref, new AbortController().signal);
function configure(apiKey = fixture) {
  updateModelsConfig({ allowPlaintextDev: true, providerUpdate: { id: "openai", apiKey, baseUrl: endpoint } });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "of-model-checks-"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
  vi.stubEnv("FOLIO_DB_PATH", join(dir, "fixture.sqlite"));
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  for (const name of ["OPENAI_API_KEY", "AI_API_KEY", "AI_BASE_URL", "OPENAI_BASE_URL"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

function response(data: unknown) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(data) } }] });
}

// Simulate a provider by reading the actual PNG pixels. The expected sequence
// is not supplied by the app in the prompt or in a test-only metadata field.
async function answer(url: string, init: RequestInit) {
  expect(url).toBe(endpoint + "/chat/completions");
  const { model, messages, response_format } = JSON.parse(String(init.body));
  expect(model).toBe(ref.model);
  expect(response_format.type).toBe("json_object");
  const content = messages.at(-1).content;
  if (typeof content === "string") return response({ code: content.match(/OF\d{6}/)?.[0] });
  const png = Buffer.from(content[1].image_url.url.split(",")[1], "base64");
  expect(png.readUInt32BE(16)).toBe(384);
  expect(png.readUInt32BE(20)).toBe(64);
  const data = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  const lookup = new Map(Object.entries({
    ff0000: "red", "00b400": "green", "0000ff": "blue", ffff00: "yellow", "000000": "black", ffffff: "white",
  }));
  return response({ colors: Array.from({ length: 6 }, (_, i) => {
    const at = 32 * (384 * 3 + 1) + 1 + 3 * (64 * i + 32);
    return lookup.get(data.subarray(at, at + 3).toString("hex"));
  }) });
}

it("checks both replies on one saved destination, without changing the route or persisting sensitive data", async () => {
  configure();
  const fetcher = vi.fn(answer);
  vi.stubGlobal("fetch", fetcher);
  expect(capabilitiesFor(resolveAiConfig(ref)).image).toBe("unknown");
  expect(fetcher).not.toHaveBeenCalled();
  const result = await check();
  expect(result).toMatchObject({ ...ref, text: "verified", image: "verified", request: "succeeded" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(webRouting()).toBeUndefined();
  saveRouting({ version: 2, unified: false, fast: { channel: "ollama", model: "local" }, deep: ref });
  expect(capabilitiesFor(resolveAiConfig({ role: "reader" }))).toEqual(result);
  expect(capabilitiesFor(resolveAiConfig({ role: "translate" })).image).toBe("unknown");
  const persisted = readFileSync(join(dir, "model-checks.json"), "utf8");
  for (const value of [fixture, endpoint, "base64", "colors", "OF"]) expect(persisted).not.toContain(value);
  expect(capabilitiesFor(resolveAiConfig({ ...ref, effort: "high" })).image).toBe("unknown");
  expect(capabilitiesFor(resolveAiConfig({ ...ref, model: "changed" })).image).toBe("unknown");
  configure("different-credential");
  expect(capabilitiesFor(resolveAiConfig(ref)).text).toBe("unknown");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("reads unassigned checks across tool switches until exactly 24 hours, without another request", async () => {
  configure();
  const fetcher = vi.fn(answer);
  vi.stubGlobal("fetch", fetcher);
  const result = await check();
  const lookup = async (effort?: string) => {
    const query = new URLSearchParams({ ...ref, ...(effort && { effort }) });
    const response = await GET(new Request("http://127.0.0.1/api/models/capabilities?" + query));
    expect(response.status).toBe(200);
    return (await response.json()).selected;
  };
  expect(await lookup()).toEqual(result);
  expect(await lookup("high")).toMatchObject({ text: "unknown", image: "unknown" });
  const expiry = Date.parse(result.checkedAt!) + 86_400_000;
  const now = vi.spyOn(Date, "now").mockReturnValue(expiry - 1);
  expect(await lookup()).toEqual(result);
  now.mockReturnValue(expiry);
  expect(await lookup()).toMatchObject({ reason: "expired", request: "untested" });
  expect(webRouting()).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

const headers = { "X-Library-Session": librarySession, "Content-Type": "application/json" };
const reader = async () => (await (await preview(new Request(
  "http://127.0.0.1/api/reader/regions/interpret", { headers },
))).json()).recipient;
const probe = (input: object, signal?: AbortSignal) => POST(new Request(
  "http://127.0.0.1/api/models/capabilities",
  { headers, method: "POST", body: JSON.stringify(input), signal },
));
const split = {
  version: 2, unified: false, fast: { channel: "ollama", model: "fast" },
  deep: { ...ref, effort: "high" },
} as const;

it("binds reader samples to the preview, rejects replay and preserves split assignments", async () => {
  configure();
  saveRouting(split);
  const fetcher = vi.fn(answer);
  vi.stubGlobal("fetch", fetcher);
  const before = await reader();
  expect(before).toMatchObject({ endpoint: split.deep, host: "127.0.0.1:54321", image: "unknown" });
  expect(JSON.stringify(before)).not.toContain(fixture);
  const input = { ...before.endpoint, reader: before.id };
  expect((await probe({ ...input, paperId: "not allowed" })).status).toBe(400);
  for (const change of [{ channel: "ollama" }, { channel: "codex" }, { model: "different" }, { effort: "low" }])
    expect(await (await probe({ ...input, ...change })).json()).toMatchObject({ reason: "changed" });
  expect(fetcher).not.toHaveBeenCalled();
  const result = await (await probe(input)).json();
  expect(result).toMatchObject({ text: "verified", image: "verified" });
  const after = await reader();
  expect(after).toMatchObject({ target: before.target, checkedAt: result.checkedAt, image: "verified" });
  expect(after.id).not.toBe(before.id);
  expect(await (await probe(input)).json()).toMatchObject({ reason: "changed" });
  for (const [, init] of fetcher.mock.calls) {
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: ref.model, reasoning_effort: "high", max_tokens: 128 });
    expect(body.messages[0].content).toContain("capability check");
  }
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(webRouting()).toEqual(split);
});

it("discards a changed reader before dispatch and between samples, even on the same model", async () => {
  configure();
  saveRouting(split);
  const fetcher = vi.fn(answer);
  vi.stubGlobal("fetch", fetcher);
  const old = await reader();
  configure("rotated");
  expect(await (await probe({ ...split.deep, reader: old.id })).json()).toMatchObject({ reason: "changed" });
  expect(fetcher).not.toHaveBeenCalled();
  const current = await reader();
  expect(current.target).not.toBe(old.target);
  fetcher.mockImplementationOnce((url, init) => {
    saveRouting({ ...split, deep: { ...ref, effort: "low" } });
    return answer(url, init);
  });
  expect(await (await probe({ ...split.deep, reader: current.id })).json()).toMatchObject({ reason: "changed" });
  expect(fetcher).toHaveBeenCalledTimes(1);
  saveRouting(split);
  expect((await reader()).checkedAt).toBeUndefined();
});

it("blocks concurrent probes and cancels a delayed sample without saving or starting vision", async () => {
  configure();
  saveRouting(split);
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const ctrl = new AbortController();
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    started.resolve();
    await reply.promise;
    return answer(url, init);
  });
  vi.stubGlobal("fetch", fetcher);
  const before = await reader();
  const input = { ...split.deep, reader: before.id };
  const first = probe(input, ctrl.signal);
  await started.promise;
  try {
    expect((await probe(input)).status).toBe(409);
  } finally {
    ctrl.abort();
    reply.resolve();
  }
  expect((await first).ok).toBe(false);
  expect(await reader()).toEqual(before);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("discards both samples when the assignment changes while the image reply is pending", async () => {
  configure();
  saveRouting(split);
  const old = await reader();
  const fetcher = vi.fn(answer).mockImplementationOnce(answer).mockImplementationOnce((url, init) => {
    saveRouting({ ...split, deep: { channel: "ollama", model: "other" } });
    return answer(url, init);
  });
  vi.stubGlobal("fetch", fetcher);
  const reply = await probe({ ...split.deep, reader: old.id });
  expect(await reply.json()).toMatchObject({ reason: "changed", image: "unknown", text: "unknown" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  saveRouting(split);
  expect(await reader()).toEqual(old);
});

it("stops only the requested check when the browser keeps the POST connection alive", async () => {
  configure();
  saveRouting(split);
  const before = await reader();
  const input = { ...before.endpoint, reader: before.id };
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    started.resolve();
    await reply.promise;
    return answer(url, init);
  });
  vi.stubGlobal("fetch", fetcher);
  const id = crypto.randomUUID();
  const make = (method: string, check = id, session = librarySession) => new Request(
    "http://127.0.0.1/api/models/capabilities", {
      method, headers: { ...headers, "X-Library-Session": session, "X-Capability-Check": check },
      body: method === "POST" ? JSON.stringify(input) : undefined,
    },
  );
  const first = POST(make("POST"));
  await started.promise;
  try {
    expect((await DELETE(make("DELETE", id, crypto.randomUUID()))).status).toBe(403);
    expect((await DELETE(make("DELETE", crypto.randomUUID()))).ok).toBe(true);
    expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(false);
    expect((await DELETE(make("DELETE"))).ok).toBe(true);
    expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true);
  } finally {
    reply.resolve();
  }
  expect((await first).status).toBe(409);
  expect(await reader()).toEqual(before);
  const delayed = crypto.randomUUID();
  expect((await DELETE(make("DELETE", delayed))).ok).toBe(true);
  expect((await POST(make("POST", delayed))).status).toBe(409);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("preserves the selected but unconfigured API in the reader without disclosing URL paths", async () => {
  saveRouting(split);
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const who = await reader();
  expect(who).toMatchObject({ endpoint: split.deep, reason: "credentials", image: "unknown" });
  expect(who.host).not.toContain("/");
  expect(fetcher).not.toHaveBeenCalled();
});

it("never probes in offline mode, without credentials, from another origin, or for a desktop CLI in Web", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(await check()).toMatchObject({ reason: "credentials", request: "untested" });
  expect(await checkCapabilities({ channel: "codex", model: "" }, new AbortController().signal)).toMatchObject({ reason: "missing" });
  configure();
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  expect(await check()).toMatchObject({ reason: "offline", request: "untested", text: "unknown", image: "unknown" });
  const req = new Request("http://127.0.0.1/api/models/capabilities", { headers: { origin: "https://example.org" } });
  expect((await GET(req)).status).toBe(403);
  expect((await POST(req)).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  [401, "auth"], [403, "auth"], [429, "rate"], [504, "timeout"], [500, "request"],
])("reports HTTP %s without leaking the body, switching model or retrying", async (status, reason) => {
  configure();
  const fetcher = vi.fn().mockResolvedValue(new Response(fixture, { status }));
  vi.stubGlobal("fetch", fetcher);
  const result = await check();
  expect(result).toMatchObject({ request: "failed", reason, text: "unknown", image: "unknown" });
  expect(JSON.stringify(result)).not.toContain(fixture);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("does not count a successful HTTP response as working text or vision", async () => {
  configure();
  const fetcher = vi.fn().mockResolvedValue(response({ code: "OK" }));
  vi.stubGlobal("fetch", fetcher);
  expect(await check()).toMatchObject({ request: "succeeded", text: "unknown", image: "unknown", reason: "textMismatch" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
  ["explicit", "unsupported", "imageUnsupported"],
  ["wrong", "unknown", "imageMismatch"],
  ["ambiguous", "unknown", "request"],
  ["timeout", "unknown", "timeout"],
  ["network", "unknown", "unreachable"],
])("keeps verified text on %s image failure", async (kind, image, reason) => {
  configure();
  const fetcher = vi.fn(answer).mockImplementationOnce(answer).mockImplementationOnce(async () => {
    if (kind === "wrong") return response({ colors: ["red"] });
    if (kind === "network") throw new TypeError("network error");
    if (kind === "timeout") throw new DOMException("deadline", "TimeoutError");
    return new Response(kind === "explicit" ? "model does not support images" : "bad request", { status: 400 });
  });
  vi.stubGlobal("fetch", fetcher);
  expect(await check()).toMatchObject({ text: "verified", image, reason });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("drops stale in-flight replies, expires old checks and keeps cancellation from replacing a result", async () => {
  configure();
  vi.stubGlobal("fetch", vi.fn(answer));
  await check();
  const ctrl = new AbortController();
  ctrl.abort();
  await expect(checkCapabilities(ref, ctrl.signal)).rejects.toThrow();
  expect(capabilitiesFor(resolveAiConfig(ref)).image).toBe("verified");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_401_000);
  expect(capabilitiesFor(resolveAiConfig(ref))).toMatchObject({ reason: "expired", image: "unknown" });
  const stale = check();
  configure("rotated");
  expect(await stale).toMatchObject({ reason: "changed", image: "unknown" });
});

it("uses the selected CLI with no account switch, never attaches to a text-only adapter", async () => {
  vi.stubGlobal("openfolio", { keys: {} });
  vi.spyOn(adapters, "locate").mockReturnValue("/synthetic/claude");
  vi.spyOn(adapters, "inspectAccount").mockReturnValue({
    id: "claude", installed: true, authorized: null, version: null, modelCount: null,
  });
  const auth = vi.spyOn(adapters, "recordAccountAuth");
  const complete = vi.spyOn(adapters, "complete").mockImplementation(async (selection, prompt) => {
    expect(selection.mode).toBe("claude");
    return JSON.stringify({ code: prompt.match(/OF\d{6}/)?.[0] });
  });
  expect(await checkCapabilities({ channel: "claude", model: "" }, new AbortController().signal))
    .toMatchObject({ channel: "claude", text: "verified", image: "unsupported", reason: "adapter" });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(auth).not.toHaveBeenCalled();
  adapters.recordAccountAuth("claude", false);
  expect(capabilitiesFor(resolveAiConfig({ channel: "claude" }))).toMatchObject({ reason: "login", text: "unknown" });
  adapters.clearAccountCache();
});
