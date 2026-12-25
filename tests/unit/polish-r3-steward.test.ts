import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/steward/chat/route";
import { GET as getModels, PUT as putModels } from "@/app/api/models/route";
import { chatEvent, type ChatEvent } from "@/components/steward/chat-contract";
import { createSteward } from "@/server/ai/steward";
import * as database from "@/server/db";

const apiKey = "test-r3-unit-private-5135";
const model = { apiKey, baseUrl: "https://model.example/v1", model: "gpt-4o" };
const completion = (content: string, actualModel = "gpt-4o-2024-08-06") =>
  Response.json({
    model: actualModel,
    choices: [{ message: { role: "assistant", content } }],
  });

function post(
  data: Record<string, unknown>,
  accept = "application/json",
  signal?: AbortSignal,
) {
  return POST(
    new Request("http://localhost/api/steward/chat", {
      method: "POST",
      headers: { accept, "content-type": "application/json" },
      body: JSON.stringify(data),
      signal,
    }),
  );
}

function upstreamStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
    cancel,
  });
  const write = (text: string) =>
    controller.enqueue(new TextEncoder().encode(text));
  return {
    cancel,
    response: new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    }),
    chunk(delta: object, finish_reason: string | null = null) {
      write(
        `data: ${JSON.stringify({
          model: "gpt-4o-2024-08-06",
          choices: [{ delta, finish_reason }],
        })}\r\n\r\n`,
      );
    },
    finish() {
      write("data: [DONE]\r\n\r\n");
      controller.close();
    },
  };
}

let repo: database.Repository;
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "folio-r3-unit-"));
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DATA_DIR", directory);
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("OPENAI_API_KEY", apiKey);
  vi.stubEnv("OPENAI_BASE_URL", model.baseUrl);
});
afterEach(() => {
  repo.close();
  rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Steward turn execution", () => {
  it.each([
    [401, "API Key 无效 (401)"],
    [429, "上游限流 (429)"],
  ] as const)(
    "records %s as an error and can recover in the next turn",
    async (status, reason) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ error: apiKey }, { status }))
        .mockResolvedValueOnce(completion("服务已恢复"));
      const steward = createSteward(repo, { model, request });
      const failed = await steward.turn("介绍一下", { provider: "openai" });
      expect(failed.modelInfo).toMatchObject({
        providerLabel: "OpenAI GPT",
        executionMode: "error",
        errorReason: reason,
        actualModel: null,
      });
      expect(failed.assistantMessage.content).toBe(reason);
      expect(JSON.stringify(failed)).not.toContain(apiKey);
      const recovered = await steward.turn("请继续", {
        provider: "openai",
        model: "gpt-4o",
      });
      expect(recovered.modelInfo).toMatchObject({
        executionMode: "online",
        requestedModel: "gpt-4o",
        actualModel: "gpt-4o-2024-08-06",
      });
      expect(steward.history().messages.at(-1)?.modelInfo).toEqual(
        recovered.modelInfo,
      );
    },
  );

  it("times out uncooperative upstreams without running local writes", async () => {
    const request = vi.fn<typeof fetch>(() => new Promise(() => {}));
    const steward = createSteward(repo, { model, request });
    const result = await steward.turn("添加方向 Timeout Topic", {
      timeoutMs: 20,
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(result.modelInfo).toMatchObject({
      executionMode: "error",
      errorReason: "请求超时",
    });
    expect(result.toolCalls).toEqual([]);
    expect(repo.listDirections()).toEqual([]);
  });

  it("streams deltas before completion, redacts split credentials, and stores a cancelled partial reply", async () => {
    const source = upstreamStream();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(source.response);
    vi.stubGlobal("fetch", fetcher);
    const abort = new AbortController();
    const response = await post(
      {
        message: "介绍一下",
        turnId: "cancel",
        provider: "openai",
        model: "gpt-4o",
      },
      "application/x-ndjson",
      abort.signal,
    );
    const reader = response.body!.getReader();
    const read = async () =>
      chatEvent.parse(
        JSON.parse(new TextDecoder().decode((await reader.read()).value)),
      );
    expect(await read()).toMatchObject({ type: "meta", turnId: "cancel" });
    source.chunk({ content: "首段 " + apiKey.slice(0, 12) });
    expect(await read()).toMatchObject({ type: "delta", text: "首段 " });
    expect(fetcher.mock.calls[0][1]?.body).toContain('"stream":true');
    source.chunk({ content: apiKey.slice(12) + " 后文" });
    expect(await read()).toMatchObject({
      type: "delta",
      text: "[已隐藏] 后文",
    });
    abort.abort();
    await expect
      .poll(
        () =>
          createSteward(repo).history().messages.at(-1)?.modelInfo
            ?.executionMode,
      )
      .toBe("error");
    const saved = createSteward(repo).history().messages.at(-1);
    expect(saved).toMatchObject({
      content: "首段 [已隐藏] 后文",
      modelInfo: {
        executionMode: "error",
        errorReason: "已手动停止",
        actualModel: "gpt-4o-2024-08-06",
      },
    });
    expect(source.cancel).toHaveBeenCalledOnce();
  });

  it("serializes a conversation while letting a fast conversation complete", async () => {
    const blocked = Promise.withResolvers<Response>();
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(blocked.promise)
      .mockResolvedValueOnce(completion("快回合"))
      .mockResolvedValueOnce(completion("同会话后续"));
    const slow = createSteward(repo, {
      model,
      request,
      conversationId: "slow",
    });
    const fast = createSteward(repo, {
      model,
      request,
      conversationId: "fast",
    });
    const first = slow.turn("第一问");
    await expect.poll(() => request.mock.calls.length).toBe(1);
    const second = slow.turn("第二问");
    await expect(fast.turn("快速问题")).resolves.toMatchObject({
      assistantMessage: { content: "快回合" },
    });
    expect(request).toHaveBeenCalledTimes(2);
    blocked.resolve(completion("第一个回合"));
    await first;
    expect((await second).assistantMessage.content).toBe("同会话后续");
  });

  it("accumulates streamed tool calls, emits progress, and replays a written turn from reopened SQLite", async () => {
    const file = join(directory, "replay.db");
    const live = database.openRepository(file);
    const source = upstreamStream();
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(source.response)
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const events: ChatEvent[] = [];
    const options = {
      turnId: "write-once",
      onEvent: (event: ChatEvent) => events.push(event),
    };
    const turn = createSteward(live, { model, request }).turn("你好", options);
    source.chunk({
      tool_calls: [
        {
          index: 0,
          id: "call-1",
          function: {
            name: "upsert_",
            arguments: '{"abbr":"',
          },
        },
      ],
    });
    source.chunk(
      {
        tool_calls: [
          {
            index: 0,
            function: {
              name: "venue",
              arguments: 'R3_TEST","kind":"conference"}',
            },
          },
        ],
      },
      "tool_calls",
    );
    source.finish();
    const original = await turn;
    expect(original).toMatchObject({
      mutated: true,
      modelInfo: { executionMode: "error", errorReason: "上游限流 (429)" },
    });
    expect(events.map(({ type }) => type)).toEqual([
      "meta",
      "tool_start",
      "tool_done",
    ]);
    expect(
      live.listVenues().filter(({ abbr }) => abbr === "R3_TEST"),
    ).toHaveLength(1);
    live.close();

    const reopened = database.openRepository(file);
    try {
      const steward = createSteward(reopened, { model, request });
      expect(
        (await steward.turn("你好", { turnId: options.turnId }))
          .assistantMessage.id,
      ).toBe(original.assistantMessage.id);
      expect(request).toHaveBeenCalledTimes(2);
      expect(
        steward.history().messages.filter(({ role }) => role === "tool"),
      ).toHaveLength(1);
      await expect(
        steward.turn("其他消息", { turnId: options.turnId }),
      ).rejects.toThrow("已提交");
      await steward.clear();
      await expect(
        steward.turn("你好", { turnId: options.turnId }),
      ).rejects.toThrow("已提交");
      expect(steward.history().messages).toEqual([]);
    } finally {
      reopened.close();
    }
  });

  it("negotiates SSE and distinguishes an unconfigured or mismatched provider from upstream errors", async () => {
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", request);
    const response = await post(
      { message: "你好", provider: "openai", model: "deepseek-chat" },
      "text/event-stream",
    );
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const stream = await response.text();
    expect(stream).toContain("event: meta\n");
    expect(stream).toContain("event: delta\n");
    expect(stream).toContain("event: done\n");
    expect(stream).toContain('"executionMode":"local_fallback"');
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps raw credentials out of config responses and persisted history", async () => {
    const update = await putModels(
      new Request("http://localhost/api/models", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          allowPlaintextDev: true,
          providerUpdate: { id: "openai", apiKey },
          activeChatProvider: "openai",
          activeChatModel: "gpt-4o",
        }),
      }),
    );
    expect(update.ok).toBe(true);
    expect(await update.text()).not.toContain(apiKey);
    expect(await (await getModels()).text()).not.toContain(apiKey);
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(completion("echo " + apiKey, apiKey)),
    );
    const turn = await post({ message: "你好" });
    expect(turn.ok).toBe(true);
    expect(await turn.text()).not.toContain(apiKey);
    const history = await GET(new Request("http://localhost/api/steward/chat"));
    expect(history.ok).toBe(true);
    const json = await history.text();
    expect(json).not.toContain(apiKey);
    expect(JSON.parse(json).messages[1].modelInfo.executionMode).toBe("online");
  });

  it("upgrades an existing journaled SQLite database in place and preserves old messages", async () => {
    const filename = join(directory, "legacy.db");
    database.openRepository(filename).close();
    const old = new Database(filename);
    old.exec(`
      ALTER TABLE steward_messages DROP COLUMN model_info_json;
      DROP TABLE steward_turns;
      INSERT INTO steward_messages (id, conversation_id, role, content, created_at)
        VALUES ('legacy-reply', 'local', 'assistant', '旧回复', '2026-01-01T00:00:00.000Z');
    `);
    old.close();
    const upgraded = database.openRepository(filename);
    try {
      const steward = createSteward(upgraded, { model: null });
      expect(steward.history().messages).toMatchObject([
        { id: "legacy-reply", content: "旧回复", modelInfo: null },
      ]);
      await steward.turn("你好", { turnId: "after-migration" });
    } finally {
      upgraded.close();
    }
    const reopened = database.openRepository(filename);
    try {
      expect(
        createSteward(reopened).history().messages.at(-1)?.modelInfo
          ?.executionMode,
      ).toBe("local_fallback");
    } finally {
      reopened.close();
    }
  });
});
