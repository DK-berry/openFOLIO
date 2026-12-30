import { fixturePdf } from "../fixtures/polish-r2-pdf";
import {maskApiKey} from "@/server/ai/models";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET as getModels, PUT as putModels } from "@/app/api/models/route";
import { POST as testModel } from "@/app/api/models/test/route";
import { GET as getPublishers } from "@/app/api/publishers/route";
import {
  DELETE as deletePublisherSession,
  GET as getPublisherSession,
  PUT as putPublisherSession,
} from "@/app/api/publishers/[id]/session/route";
import { POST as loginPublisher } from "@/app/api/publishers/[id]/login/route";
import { POST as testPublisher } from "@/app/api/publishers/[id]/test/route";
import { chatJson, chatText, getAiConfig, resolveAiConfig } from "@/server/ai/provider";
import { buildPublisherRequestHeaders } from "@/server/publishers/session";
import { downloadAndParsePaperPdf } from "@/server/pipeline/pdf";
import { openRepository } from "@/server/db";
import { paperInput } from "@/shared";

const jsonReq = (body: unknown, method = "POST", url = "http://localhost") =>
  new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let currentDir = "";
let rootDir = "";

beforeAll(() => {
  rootDir = mkdtempSync(join(tmpdir(), "folio-v5-models-publishers-"));
});

beforeEach(() => {
  currentDir = mkdtempSync(join(rootDir, "case-"));
  vi.stubEnv("FOLIO_DATA_DIR", currentDir);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("AI_BASE_URL", "");
  vi.stubEnv("AI_MODEL", "");
  vi.stubEnv("AI_MODEL_FAST", "");
  vi.stubEnv("AI_MODEL_STRONG", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("OPENAI_BASE_URL", "");
  vi.stubEnv("OPENAI_MODEL", "");
  vi.stubEnv("GEMINI_API_KEY", "");
  vi.stubEnv("GOOGLE_API_KEY", "");
  vi.stubEnv("GEMINI_BASE_URL", "");
  vi.stubEnv("GEMINI_MODEL", "");
  vi.stubEnv("VITEST", "true");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(currentDir, { recursive: true, force: true });
});

afterAll(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

it("saves DeepSeek/OpenAI/Gemini configs with chmod 600, masks keys, and switches active roles", async () => {
  const initialRes = await getModels();
  expect(initialRes.status).toBe(200);
  const initial = (await initialRes.json()) as {
    activeChat: { provider: string; model: string; label: string };
    activeReader: { provider: string; model: string; label: string };
    providers: Array<Record<string, unknown>>;
  };
  expect(initial.providers.map((provider) => provider.id)).toEqual([
    "deepseek",
    "openai",
    "gemini",
  ]);
  expect(initial.activeChat).toEqual({
    provider: "deepseek",
    model: "deepseek-flash",
    label: "DeepSeek V4.1 Flash (1214)",
  });
  expect(initial.activeReader).toEqual({
    provider: "deepseek",
    model: "deepseek-flash",
    label: "DeepSeek V4.1 Flash (1214)",
  });

  const deepKey = "sk" + "-demo-aaaaa-44e";
  const openKey = "sk" + "-demo-bbbbb-xyz";
  const gemKey = "sample-ccccc-9999";

  let res = await putModels(
    jsonReq(
      {
        allowPlaintextDev: true,
        providerUpdate: {
          id: "deepseek",
          apiKey: deepKey,
          baseUrl: "https://api.deepseek.com/",
          model: "deepseek-reasoner",
        },
      },
      "PUT",
    ),
  );
  expect(res.status).toBe(200);
  res = await putModels(
    jsonReq(
      {
        allowPlaintextDev: true,
        providerUpdate: {
          id: "openai",
          apiKey: openKey,
          baseUrl: "https://relay.example.org/v1/",
        },
      },
      "PUT",
    ),
  );
  expect(res.status).toBe(200);
  res = await putModels(
    jsonReq(
      {
        allowPlaintextDev: true,
        providerUpdate: {
          id: "gemini",
          apiKey: gemKey,
        },
      },
      "PUT",
    ),
  );
  expect(res.status).toBe(200);
  res = await putModels(
    jsonReq(
      {
        activeChatProvider: "openai",
        activeChatModel: "gpt-4.1",
        activeReaderProvider: "gemini",
        activeReaderModel: "gemini-2.5-flash",
      },
      "PUT",
    ),
  );
  expect(res.status).toBe(200);
  const payload = (await res.json()) as {
    activeChat: { provider: string; model: string; label: string };
    activeReader: { provider: string; model: string; label: string };
    providers: Array<Record<string, unknown>>;
  };
  expect(payload.activeChat).toEqual({
    provider: "openai",
    model: "gpt-4.1",
    label: "GPT-4.1",
  });
  expect(payload.activeReader).toEqual({
    provider: "gemini",
    model: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
  });
  const byId = Object.fromEntries(
    payload.providers.map((provider) => [provider.id, provider]),
  );
  expect(byId.deepseek).toMatchObject({
    hasKey: true,
    maskedKey: "sk" + "-••••-44e",
    source: "saved",
    configured: true,
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-reasoner",
    availableModels: ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"],
  });
  expect(byId.openai).toMatchObject({
    hasKey: true,
    maskedKey: "sk" + "-••••-xyz",
    source: "saved",
    configured: true,
    baseUrl: "https://relay.example.org/v1",
    availableModels: ["gpt-4o", "gpt-4.1", "gpt-5", "o3-mini"],
  });
  expect(byId.gemini).toMatchObject({
    hasKey: true,
    source: "saved",
    availableModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  });

  const serialized = JSON.stringify(payload);
  for (const rawKey of [deepKey, openKey, gemKey]) {
    expect(serialized).not.toContain(rawKey);
  }

  const configFile = join(currentDir, "ai-models.json");
  expect(existsSync(configFile)).toBe(true);
  expect(statSync(configFile).mode & 0o777).toBe(0o600);
  const stored = JSON.parse(readFileSync(configFile, "utf8")) as {
    activeChatProvider: string;
    activeChatModel: string;
    activeReaderProvider: string;
    activeReaderModel: string;
    providers: Record<string, { apiKey?: string; baseUrl?: string; model?: string }>;
  };
  expect(stored.activeChatProvider).toBe("openai");
  expect(stored.activeChatModel).toBe("gpt-4.1");
  expect(stored.activeReaderProvider).toBe("gemini");
  expect(stored.activeReaderModel).toBe("gemini-2.5-flash");
  expect(stored.providers.deepseek?.apiKey).toBe(deepKey);

  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  expect(resolveAiConfig({ role: "chat" })).toEqual({
    provider: "openai",
    providerLabel: "GPT-4.1",
    modelLabel: "GPT-4.1",
    model: "gpt-4.1",
    baseUrl: "https://relay.example.org/v1",
    apiKey: openKey,
  });
  expect(resolveAiConfig({ role: "reader" })).toEqual({
    provider: "gemini",
    providerLabel: "Gemini 2.5 Flash",
    modelLabel: "Gemini 2.5 Flash",
    model: "gemini-2.5-flash",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey: gemKey,
  });

  // Switching provider without an explicit model resets to that provider's saved model.
  res = await putModels(jsonReq({ activeChatProvider: "deepseek" }, "PUT"));
  expect(((await res.json()) as { activeChat: unknown }).activeChat).toMatchObject({
    provider: "deepseek",
    model: "deepseek-reasoner",
  });

  // Clearing a key removes it from both saved config and public payload.
  res = await putModels(
    jsonReq({ providerUpdate: { id: "gemini", clearKey: true } }, "PUT"),
  );
  const cleared = ((await res.json()) as { providers: Array<Record<string, unknown>> }).providers.find(
    (provider) => provider.id === "gemini",
  );
  expect(cleared).toMatchObject({
    hasKey: false,
    maskedKey: null,
    source: "none",
    configured: false,
  });
});

it("falls back to .env.private keys, preserves FOLIO_DISABLE_LLM, and routes chat overrides per provider", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "sk" + "-env-a-c123");
  vi.stubEnv("AI_BASE_URL", "https://api.deepseek.com/");
  vi.stubEnv("OPENAI_API_KEY", "sk" + "-env-b-z789");
  vi.stubEnv("GEMINI_API_KEY", "sample-env-c-6789");

  const envPayload = (await (await getModels()).json()) as {
    activeChat: { provider: string; model: string };
    providers: Array<Record<string, unknown>>;
  };
  expect(envPayload.activeChat).toMatchObject({
    provider: "deepseek",
    model: "deepseek-flash",
  });
  const byId = Object.fromEntries(
    envPayload.providers.map((provider) => [provider.id, provider]),
  );
  expect(byId.deepseek).toMatchObject({
    hasKey: true,
    source: "env",
    maskedKey: "sk" + "-••••c123",
  });
  expect(byId.openai).toMatchObject({
    hasKey: true,
    source: "env",
    maskedKey: "sk" + "-••••z789",
  });
  expect(byId.gemini).toMatchObject({ hasKey: true, source: "env" });
  expect(getAiConfig().apiKey).toBe("sk" + "-env-a-c123");

  // Saved keys take precedence over env fallback.
  await putModels(
    jsonReq(
      { allowPlaintextDev: true, providerUpdate: { id: "openai", apiKey: "sk" + "-saved-openai-999" } },
      "PUT",
    ),
  );
  const savedPayload = (await (await getModels()).json()) as {
    providers: Array<Record<string, unknown>>;
  };
  expect(
    savedPayload.providers.find((provider) => provider.id === "openai"),
  ).toMatchObject({ source: "saved", maskedKey: "sk" + "-••••-999" });

  const fetchMock = vi.fn(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const target = String(url);
      if (target.startsWith("https://api.openai.com/v1/chat/completions")) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
          usage: { total_tokens: 5 },
        });
      }
      if (
        target.startsWith(
          "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        )
      ) {
        return Response.json({
          choices: [{ message: { content: "OK" } }],
          usage: { total_tokens: 2 },
        });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
      });
    },
  );
  vi.stubGlobal("fetch", fetchMock);

  const jsonResult = await chatJson({
    system: "system",
    prompt: "prompt",
    schema: z.object({ ok: z.boolean() }),
    provider: "openai",
    model: "gpt-4.1",
  });
  expect(jsonResult).toMatchObject({
    data: { ok: true },
    tokens: 5,
  });
  expect(String(fetchMock.mock.calls[0]![0])).toBe(
    "https://api.openai.com/v1/chat/completions",
  );
  const jsonInit = fetchMock.mock.calls[0]![1] as RequestInit;
  expect((jsonInit.headers as Record<string, string>).authorization).toBe(
    "Bearer sk" + "-saved-openai-999",
  );
  expect(JSON.parse(String(jsonInit.body))).toMatchObject({
    model: "gpt-4.1",
  });

  const textResult = await chatText({
    prompt: "Reply OK",
    provider: "gemini",
    model: "gemini-2.5-flash",
    maxTokens: 2,
  });
  expect(textResult).toEqual({
    text: "OK",
    tokens: 2,
    provider: "gemini",
    model: "gemini-2.5-flash",
  });
  expect(String(fetchMock.mock.calls[1]![0])).toBe(
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  );
  const textInit = fetchMock.mock.calls[1]![1] as RequestInit;
  expect((textInit.headers as Record<string, string>).authorization).toBe(
    "Bearer sample-env-c-6789",
  );

  // FOLIO_DISABLE_LLM=1 disables live calls even when keys exist.
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  expect(getAiConfig().apiKey).toBeUndefined();
  expect(resolveAiConfig({ provider: "openai" }).apiKey).toBeUndefined();
  await expect(
    chatJson({
      system: "system",
      prompt: "prompt",
      schema: z.object({ ok: z.boolean() }),
      provider: "openai",
    }),
  ).rejects.toThrow("未配置 AI 密钥");
});

it("validates model updates and handles bad provider test configs cleanly", async () => {
  const invalidUrl = await putModels(
    jsonReq(
      { providerUpdate: { id: "openai", baseUrl: "javascript:alert(1)" } },
      "PUT",
    ),
  );
  expect(invalidUrl.status).toBe(400);

  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const offline = await testModel(
    jsonReq({ provider: "deepseek", model: "deepseek-chat" }),
  );
  expect(offline.status).toBe(200);
  expect(await offline.json()).toMatchObject({
    ok: false,
    model: "deepseek-chat",
    latencyMs: expect.any(Number),
    message: expect.any(String),
  });

  const badUrl = await testModel(
    jsonReq({ provider: "openai", baseUrl: "not a url" }),
  );
  expect(badUrl.status).toBe(200);
  expect(await badUrl.json()).toMatchObject({ ok: false });

  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const missingKey = await testModel(jsonReq({ provider: "openai" }));
  expect(missingKey.status).toBe(200);
  expect(await missingKey.json()).toMatchObject({
    ok: false,
    model: "gpt-4o",
  });

  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: "OK" } }] }),
    )
    .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
  vi.stubGlobal("fetch", fetchMock);

  const live = await testModel(
    jsonReq({
      provider: "openai",
      model: "gpt-4o",
      apiKey: "sk" + "-live-health-check-key",
    }),
  );
  expect(await live.json()).toMatchObject({
    ok: true,
    model: "gpt-4o",
    latencyMs: expect.any(Number),
  });
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(String(url)).toBe("https://api.openai.com/v1/chat/completions");
  expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
    model: "gpt-4o",
    max_tokens: 1,
    messages: [{ role: "user", content: "Reply OK" }],
  });
  expect((init as RequestInit).headers).toMatchObject({
    authorization: "Bearer sk" + "-live-health-check-key",
  });

  const failed = await testModel(
    jsonReq({ provider: "openai", apiKey: "sk" + "-bad-health-check-key" }),
  );
  expect(await failed.json()).toMatchObject({ ok: false });

  const unknownProvider = await testModel(jsonReq({ provider: "unknown" }));
  expect(unknownProvider.status).toBe(400);
});

it("returns all 8 publisher channels without institution-specific defaults", async () => {
  const res = await getPublishers();
  expect(res.status).toBe(200);
  const list = (await res.json()).publishers as Array<Record<string, unknown>>;
  expect(list).toHaveLength(8);
  expect(list.map((publisher) => publisher.id)).toEqual([
    "elsevier",
    "ieee",
    "acm",
    "springer",
    "wiley",
    "tandf",
    "sage",
    "institution_proxy",
  ]);
  for (const publisher of list) {
    expect(publisher.institutionName).toBe("");
    if (publisher.id !== "institution_proxy") expect(String(publisher.loginUrl)).toMatch(/^https:\/\//);
    expect(Array.isArray(publisher.domains)).toBe(true);
    expect(publisher.hasSession).toBe(false);
  }
  expect(list.find((publisher) => publisher.id === "elsevier")).toMatchObject({
    domains: ["sciencedirect.com", "elsevier.com"],
    loginUrl: "https://www.sciencedirect.com/",
  });
  expect(list.find((publisher) => publisher.id === "ieee")).toMatchObject({
    domains: ["ieeexplore.ieee.org"],
    loginUrl: "https://ieeexplore.ieee.org/servlet/wayf.jsp",
  });
  expect(list.find((publisher) => publisher.id === "acm")).toMatchObject({
    domains: ["dl.acm.org"],
    loginUrl: "https://dl.acm.org/action/ssostart",
  });
  expect(list.find((publisher) => publisher.id === "springer")).toMatchObject({
    domains: ["link.springer.com", "nature.com"],
    loginUrl: "https://wayf.springernature.com/",
  });
  expect(list.find((publisher) => publisher.id === "wiley")).toMatchObject({
    domains: ["onlinelibrary.wiley.com"],
    loginUrl: "https://onlinelibrary.wiley.com/action/ssostart",
  });
  expect(list.find((publisher) => publisher.id === "tandf")).toMatchObject({
    domains: ["tandfonline.com"],
    loginUrl: "https://www.tandfonline.com/action/ssostart",
  });
  expect(list.find((publisher) => publisher.id === "sage")).toMatchObject({
    domains: ["journals.sagepub.com"],
    loginUrl: "https://journals.sagepub.com/action/ssostart",
  });
  expect(list.find((publisher) => publisher.id === "institution_proxy")).toMatchObject({
    domains: [],
    loginUrl: "",
    supportsProxyPrefix: true,
  });
});

it("saves manual cookies with chmod 600, scopes cookies strictly by domain, and deletes cleanly", async () => {
  const cookieHeader = "sessionid=elsevier-secret-cookie; sid=second-value";
  const res = await putPublisherSession(
    jsonReq({ cookieHeader }, "PUT"),
    ctx("elsevier"),
  );
  expect(res.status).toBe(200);
  const state = (await res.json()) as Record<string, unknown>;
  expect(state).toMatchObject({
    id: "elsevier",
    hasSession: true,
    hasCookies: true,
    cookieCount: 2,
  });
  const sessionFile = join(currentDir, "publisher-sessions", "elsevier.json");
  expect(existsSync(sessionFile)).toBe(true);
  expect(statSync(sessionFile).mode & 0o777).toBe(0o600);

  const metaFile = join(currentDir, "publisher-sessions", "meta.json");
  expect(existsSync(metaFile)).toBe(true);
  expect(statSync(metaFile).mode & 0o777).toBe(0o600);
  const metaText = readFileSync(metaFile, "utf8");
  expect(metaText).not.toContain("elsevier-secret-cookie");
  expect(metaText).not.toContain("second-value");
  const meta = JSON.parse(metaText) as {
    institutionName: string;
    publishers: Record<string, Record<string, unknown>>;
  };
  expect(meta.publishers.elsevier.institutionName).toBe("");
  expect(meta.publishers.elsevier).toMatchObject({
    cookieCount: 2,
    loggedInAt: expect.any(String),
  });

  expect(
    buildPublisherRequestHeaders(
      "https://www.sciencedirect.com/science/article/pii/S000",
    ),
  ).toEqual({
    headers: {
      Cookie: "sessionid=elsevier-secret-cookie; sid=second-value",
    },
    proxiedUrl: null,
  });
  expect(
    buildPublisherRequestHeaders("https://www.elsevier.com/article").headers
      .Cookie,
  ).toContain("elsevier-secret-cookie");
  expect(
    buildPublisherRequestHeaders("https://ieeexplore.ieee.org/document/1"),
  ).toEqual({ headers: {}, proxiedUrl: null });
  expect(
    buildPublisherRequestHeaders("https://example.org/paper.pdf").headers.Cookie,
  ).toBeUndefined();
  expect(
    buildPublisherRequestHeaders("https://notsciencedirect.com/x").headers
      .Cookie,
  ).toBeUndefined();

  await putPublisherSession(
    jsonReq({ cookieHeader: "ieeeToken=ieee-secret" }, "PUT"),
    ctx("ieee"),
  );
  const elsevierAccess = buildPublisherRequestHeaders(
    "https://www.sciencedirect.com/x",
  );
  expect(elsevierAccess.headers.Cookie).toContain("elsevier-secret-cookie");
  expect(elsevierAccess.headers.Cookie).not.toContain("ieee-secret");
  const ieeeAccess = buildPublisherRequestHeaders(
    "https://ieeexplore.ieee.org/x",
  );
  expect(ieeeAccess.headers.Cookie).toContain("ieee-secret");
  expect(ieeeAccess.headers.Cookie).not.toContain("elsevier-secret-cookie");

  const sessionRes = await getPublisherSession(
    new Request("http://localhost"),
    ctx("elsevier"),
  );
  const sessionText = await sessionRes.text();
  expect(sessionText).not.toContain("elsevier-secret-cookie");
  expect(JSON.parse(sessionText)).toMatchObject({
    id: "elsevier",
    hasSession: true,
    cookieCount: 2,
  });

  const testRes = await testPublisher(
    new Request("http://localhost", { method: "POST" }),
    ctx("elsevier"),
  );
  expect(testRes.status).toBe(200);
  expect(await testRes.json()).toMatchObject({
    ok: false,
    statusCode: null,
    cookieCount: 2,
    message: expect.stringContaining("离线"),
  });
  const pending = await getPublisherSession(new Request("http://localhost"), ctx("elsevier"));
  expect(await pending.json()).toMatchObject({ lastTestOk: null, lastTestedAt: null });

  const delRes = await deletePublisherSession(
    new Request("http://localhost", { method: "DELETE" }),
    ctx("elsevier"),
  );
  expect(delRes.status).toBe(200);
  expect(await delRes.json()).toMatchObject({
    ok: true,
    hasSession: false,
    cookieCount: 0,
  });
  expect(existsSync(sessionFile)).toBe(false);
  expect(
    buildPublisherRequestHeaders("https://www.sciencedirect.com/x"),
  ).toEqual({ headers: {}, proxiedUrl: null });
  expect(
    buildPublisherRequestHeaders("https://ieeexplore.ieee.org/x").headers
      .Cookie,
  ).toContain("ieee-secret");
});

it("ignores expired storage-state cookies and keeps metadata secret-free", () => {
  const wileyFile = join(currentDir, "publisher-sessions", "wiley.json");
  mkdirSync(dirname(wileyFile), { recursive: true });
  const nowSeconds = Math.floor(Date.now() / 1000);
  writeFileSync(
    wileyFile,
    JSON.stringify({
      publisherId: "wiley",
      savedAt: new Date().toISOString(),
      method: "browser",
      cookies: [
        {
          name: "valid",
          value: "valid-cookie",
          domain: ".onlinelibrary.wiley.com",
          expires: nowSeconds + 3600,
        },
        {
          name: "expired",
          value: "expired-cookie",
          domain: ".onlinelibrary.wiley.com",
          expires: nowSeconds - 10,
        },
      ],
      origins: [],
    }),
    { mode: 0o600 },
  );
  expect(
    buildPublisherRequestHeaders("https://onlinelibrary.wiley.com/doi/pdf/1")
      .headers.Cookie,
  ).toBe("valid=valid-cookie");
});

it("stores the institutional WebVPN/EZproxy prefix securely and never leaks proxy cookies to publishers", async () => {
  const prefix = "https://ezproxy.example.edu/login?url=";
  const res = await putPublisherSession(
    jsonReq(
      {
        proxyPrefixUrl: prefix,
        cookieHeader: "ezproxyTicket=proxy-secret",
      },
      "PUT",
    ),
    ctx("institution_proxy"),
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    id: "institution_proxy",
    proxyPrefixUrl: prefix,
    cookieCount: 1,
    hasSession: true,
  });

  const sessionFile = join(currentDir, "publisher-sessions", "institution_proxy.json");
  expect(statSync(sessionFile).mode & 0o777).toBe(0o600);
  const meta = JSON.parse(
    readFileSync(
      join(currentDir, "publisher-sessions", "meta.json"),
      "utf8",
    ),
  ) as { proxyPrefixUrl: string };
  expect(meta.proxyPrefixUrl).toBe(prefix);
  expect(JSON.stringify(meta)).not.toContain("proxy-secret");

  const target =
    "https://www.sciencedirect.com/science/article/pii/S123/pdf";
  const access = buildPublisherRequestHeaders(target);
  expect(access.proxiedUrl).toBe(prefix + encodeURIComponent(target));
  expect(access.headers.Cookie).toBeUndefined();
  const proxyAccess = buildPublisherRequestHeaders(access.proxiedUrl!);
  expect(proxyAccess.headers.Cookie).toBe("ezproxyTicket=proxy-secret");
  expect(buildPublisherRequestHeaders("https://example.org/x")).toEqual({
    headers: {},
    proxiedUrl: null,
  });

  // Clearing institution_proxy removes both the session file and proxy prefix.
  await deletePublisherSession(
    new Request("http://localhost", { method: "DELETE" }),
    ctx("institution_proxy"),
  );
  expect(existsSync(sessionFile)).toBe(false);
  expect(buildPublisherRequestHeaders(target).proxiedUrl).toBeNull();
});

it("returns official login URLs without launching a browser during offline tests and validates session inputs", async () => {
  const res = await loginPublisher(
    new Request("http://localhost", { method: "POST" }),
    ctx("acm"),
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    status: "closed",
    mode: "default_browser",
    loginUrl: "https://dl.acm.org/action/ssostart",
    message: expect.any(String),
  });
  const unknown = await loginPublisher(
    new Request("http://localhost", { method: "POST" }),
    ctx("unknown"),
  );
  expect(unknown.status).toBe(404);

  const empty = await putPublisherSession(
    jsonReq({}, "PUT"),
    ctx("elsevier"),
  );
  expect(empty.status).toBe(400);
  const badProxy = await putPublisherSession(
    jsonReq({ proxyPrefixUrl: "javascript:alert(1)" }, "PUT"),
    ctx("institution_proxy"),
  );
  expect(badProxy.status).toBe(400);
});

it("attaches saved institutional cookies to matching publisher PDF downloads and follows DOI redirects", async () => {
  await putPublisherSession(
    jsonReq({ cookieHeader: "sessionid=elsevier-pdf-secret" }, "PUT"),
    ctx("elsevier"),
  );
  const repo = openRepository(":memory:");
  try {
    const paper = repo.addPaper(
      paperInput.parse({
        uniqueKey: "doi:10.1000/elsevier-pdf",
        title: "Institutional PDF Access",
        authors: ["Sample Author One"],
        externalUrl: "https://doi.org/10.1000/elsevier-pdf",
        oaPdfUrl:
          "https://www.sciencedirect.com/science/article/pii/S000/pdf",
      }),
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(fixturePdf(paper.title + "\n" + paper.authors.join(", "))), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await downloadAndParsePaperPdf(repo, paper.id, { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://www.sciencedirect.com/science/article/pii/S000/pdf",
    );
    expect(
      (fetchMock.mock.calls[0]![1] as RequestInit).headers,
    ).toMatchObject({
      Accept: "application/pdf,*/*;q=0.8",
      Cookie: "sessionid=elsevier-pdf-secret",
    });

    // DOI redirect resolves to ScienceDirect and attaches the cookie on the second hop.
    const redirectPaper = repo.addPaper(
      paperInput.parse({
        uniqueKey: "doi:10.1000/doi-redirect",
        title: "DOI Redirect PDF",
        authors: ["Sample Author One"],
        externalUrl: "https://doi.org/10.1000/doi-redirect",
        oaPdfUrl: "https://doi.org/10.1000/doi-redirect",
      }),
    );
    const redirectFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location:
              "https://www.sciencedirect.com/science/article/pii/S111/pdf",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(fixturePdf(redirectPaper.title + "\n" + redirectPaper.authors.join(", "))), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
      );
    await downloadAndParsePaperPdf(repo, redirectPaper.id, {
      fetchImpl: redirectFetch,
    });
    expect(redirectFetch).toHaveBeenCalledTimes(2);
    expect(redirectFetch.mock.calls[0]![0]).toBe(
      "https://doi.org/10.1000/doi-redirect",
    );
    expect(redirectFetch.mock.calls[1]![0]).toBe(
      "https://www.sciencedirect.com/science/article/pii/S111/pdf",
    );
    expect(
      (redirectFetch.mock.calls[1]![1] as RequestInit).headers,
    ).toMatchObject({ Cookie: "sessionid=elsevier-pdf-secret" });

    // Unrelated publisher hosts never receive the Elsevier cookie.
    const openPaper = repo.addPaper(
      paperInput.parse({
        uniqueKey: "arxiv:2604.00001",
        title: "Open Access PDF",
        authors: ["Lin Mei"],
        externalUrl: "https://example.org/open.pdf",
        oaPdfUrl: "https://example.org/open.pdf",
      }),
    );
    const openFetch = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(fixturePdf(openPaper.title + "\n" + openPaper.authors.join(", "))), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await downloadAndParsePaperPdf(repo, openPaper.id, {
      fetchImpl: openFetch,
    });
    expect(
      (openFetch.mock.calls[0]![1] as RequestInit).headers,
    ).not.toHaveProperty("Cookie");
  } finally {
    repo.close();
  }
});

it("uses the saved institutional proxy prefix when fetching publisher PDFs", async () => {
  await putPublisherSession(
    jsonReq(
      {
        proxyPrefixUrl: "https://webvpn.example.edu/",
        cookieHeader: "vpnSession=vpn-secret",
      },
      "PUT",
    ),
    ctx("institution_proxy"),
  );
  const repo = openRepository(":memory:");
  try {
    const paper = repo.addPaper(
      paperInput.parse({
        uniqueKey: "doi:10.1000/proxied-pdf",
        title: "Proxied Publisher PDF",
        authors: ["Sample Author One"],
        externalUrl: "https://www.ieeexplore.ieee.org/document/123",
        oaPdfUrl: "https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=1",
      }),
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(fixturePdf(paper.title + "\n" + paper.authors.join(", "))), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await downloadAndParsePaperPdf(repo, paper.id, { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://webvpn.example.edu/https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=1",
    );
    expect(
      (fetchMock.mock.calls[0]![1] as RequestInit).headers,
    ).toMatchObject({ Cookie: "vpnSession=vpn-secret" });
  } finally {
    repo.close();
  }
});

it("never reveals short key material and labels each model",()=>{
 expect(maskApiKey("sk" + "-abc")).toBe("••••");
 expect(maskApiKey("abcdefgh")).toBe("••••efgh");
 expect(maskApiKey("sk" + "-abcdefgh")).toBe("sk" + "-••••efgh");
 for(const [model,label] of Object.entries({"deepseek-reasoner":"DeepSeek Reasoner","gpt-4o":"GPT-4o","gpt-5":"GPT-5","o3-mini":"OpenAI o3-mini","gemini-2.5-pro":"Gemini 2.5 Pro"}))
 expect(resolveAiConfig({model})).toMatchObject({providerLabel:label,modelLabel:label});
});
