import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as discover } from "@/app/api/models/discover/route";
import { GET as getModels, PUT as putModels } from "@/app/api/models/route";
import { DELETE, GET, POST } from "@/app/api/steward/chat/route";
import { paperInput } from "@/shared";
import { chatText, resolveAiConfig } from "@/server/ai/provider";
import * as database from "@/server/db";

const key = "test-fixture-deepseek-secret";
const endpoint = "https://example.test/v1";
const custom = "gateway/gpt-research@nightly";
let directory: string;
let repo: database.Repository;

function jsonRequest(path: string, data?: unknown, method = "POST") {
  return new Request(`http://localhost/api/${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}

async function configure(data: object = {}) {
  const response = await putModels(
    jsonRequest(
      "models",
      {
        allowPlaintextDev: true,
        providerUpdate: { id: "deepseek", apiKey: key, baseUrl: endpoint },
        ...data,
      },
      "PUT",
    ),
  );
  expect(response.status).toBe(200);
  return response.json();
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "folio-models-v41-unit-"));
  vi.stubEnv("FOLIO_DATA_DIR", directory);
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
});

afterEach(() => {
  repo.close();
  rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("publishes the V4.1 starter and keeps both legacy model IDs", async () => {
  const models = await configure();
  expect(models.activeChat).toEqual({
    provider: "deepseek",
    model: "deepseek-flash",
    label: "DeepSeek V4.1 Flash (1214)",
  });
  expect(models.providers[0].availableModels).toEqual([
    "deepseek-flash",
    "deepseek-v4-pro",
    "deepseek-chat",
    "deepseek-reasoner",
  ]);
});

it("pulls, validates and caches unique models without returning credentials", async () => {
  await configure();
  const temporary = "test-temporary-secret";
  const upstream = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      data: [
        "deepseek-flash",
        custom,
        custom,
        key,
        temporary,
        "malformed id",
        "a".repeat(121),
      ].map((id) => ({ id })),
    }),
  );
  vi.stubGlobal("fetch", upstream);
  const response = await discover(
    jsonRequest("models/discover", {
      provider: "deepseek",
      baseUrl: "https://temporary.example/v1/",
      apiKey: temporary,
    }),
  );
  const raw = await response.text();
  expect(raw).not.toContain(key);
  expect(raw).not.toContain(temporary);
  expect(upstream).toHaveBeenCalledWith(
    "https://temporary.example/v1/models",
    expect.objectContaining({
      headers: { authorization: `Bearer ${temporary}` },
      redirect: "error",
    }),
  );
  expect(JSON.parse(raw)).toMatchObject({
    ok: true,
    message: "已拉取 2 个模型",
  });
  const cached = await getModels().json();
  expect(cached.providers[0]).toMatchObject({
    baseUrl: endpoint,
    availableModels: [
      "deepseek-flash",
      "deepseek-v4-pro",
      "deepseek-chat",
      "deepseek-reasoner",
      custom,
    ],
  });
  expect(resolveAiConfig({ role: "chat" }).apiKey).toBe(key);
});

it.each([
  {
    upstream: () => Response.json({ error: key }, { status: 401 }),
    message: /API Key 无效/,
  },
  {
    upstream: () => Response.json({ error: key }, { status: 429 }),
    message: /限额/,
  },
  {
    upstream: () =>
      Response.json({
        data: Array.from({ length: 501 }, (_, i) => ({ id: `model-${i}` })),
      }),
    message: /大小限制/,
  },
  {
    upstream: () => {
      throw new DOMException(key, "TimeoutError");
    },
    message: /超时/,
  },
])(
  "retains presets and the last successful list on discovery failure ($message)",
  async ({ upstream, message }) => {
    await configure();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: custom }] }))
      .mockImplementationOnce(async () => upstream());
    vi.stubGlobal("fetch", fetcher);
    const request = () =>
      jsonRequest("models/discover", { provider: "deepseek" });
    await discover(request());
    const raw = await (await discover(request())).text();
    const result = JSON.parse(raw);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(message);
    expect(raw).not.toContain(key);
    expect(result.models.providers[0].availableModels).toEqual(
      expect.arrayContaining([custom, "deepseek-flash"]),
    );
    expect(fetcher).toHaveBeenCalledWith(
      `${endpoint}/models`,
      expect.objectContaining({
        headers: { authorization: `Bearer ${key}` },
      }),
    );
  },
);

it("keeps the configured key scoped to its configured Base URL", async () => {
  await configure();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const response = await discover(
    jsonRequest("models/discover", {
      provider: "deepseek",
      baseUrl: "https://other.example",
    }),
  );
  expect(await response.json()).toMatchObject({
    ok: false,
    message: expect.stringContaining("API Key"),
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("routes both roles to the selected model and remembers a custom ID across switches", async () => {
  await configure();
  const upstream = vi
    .fn<typeof fetch>()
    .mockImplementation(async (_, options) => {
      const { model } = JSON.parse(String(options?.body));
      return Response.json({
        model,
        choices: [{ message: { role: "assistant", content: "已收到" } }],
      });
    });
  vi.stubGlobal("fetch", upstream);
  for (const [chat, reader] of [
    [custom, "deepseek-flash"],
    ["deepseek-flash", custom],
  ]) {
    const models = await configure({
      activeChatProvider: "deepseek",
      activeChatModel: chat,
      activeReaderProvider: "deepseek",
      activeReaderModel: reader,
    });
    expect(models.activeChat.model).toBe(chat);
    expect(models.activeReader.model).toBe(reader);
    expect(models.providers[0].availableModels).toContain(custom);
    const turn = await POST(
      jsonRequest("steward/chat", {
        message: "介绍一下",
        provider: "deepseek",
        model: chat,
      }),
    );
    expect(await turn.json()).toMatchObject({
      modelInfo: { actualModel: chat, executionMode: "online" },
    });
    expect(
      await chatText({ prompt: "回答论文问题", role: "reader" }),
    ).toMatchObject({ provider: "deepseek", model: reader });
    expect(resolveAiConfig({ model: reader }).provider).toBe("deepseek");
  }
  expect(
    upstream.mock.calls.map(([url, options]) => [
      url,
      JSON.parse(String(options?.body)).model,
    ]),
  ).toEqual(
    [custom, "deepseek-flash", "deepseek-flash", custom].map((model) => [
      `${endpoint}/chat/completions`,
      model,
    ]),
  );
  expect(
    (
      await putModels(
        jsonRequest("models", { activeChatModel: "invalid model" }, "PUT"),
      )
    ).status,
  ).toBe(400);
});

it("clears only the current Steward conversation and preserves the paper table", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const paper = repo.addPaper(
    paperInput.parse({
      title: "Paper retained after clearing",
      uniqueKey: "doi:10.1234/steward-clear",
      authors: ["Li"],
      externalUrl: "https://example.org/paper",
    }),
  );
  await POST(jsonRequest("steward/chat", { message: "你好" }));
  await POST(
    jsonRequest("steward/chat", {
      message: "其他会话",
      conversationId: "another",
    }),
  );
  expect(
    (await (await GET(jsonRequest("steward/chat", undefined, "GET"))).json())
      .messages,
  ).toHaveLength(2);
  expect(
    (await DELETE(jsonRequest("steward/chat", undefined, "DELETE"))).status,
  ).toBe(200);
  expect(
    await (await GET(jsonRequest("steward/chat", undefined, "GET"))).json(),
  ).toMatchObject({ messages: [] });
  expect(
    (
      await (
        await GET(
          jsonRequest("steward/chat?conversationId=another", undefined, "GET"),
        )
      ).json()
    ).messages,
  ).toHaveLength(2);
  expect(repo.getPaper(paper.id)?.title).toBe(paper.title);
});
