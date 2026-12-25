import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSteward } from "@/server/ai/steward";
import { executeStewardTool } from "@/server/ai/steward-tools";
import { chatInput } from "@/components/steward/chat-contract";
import { openRepository, type Repository } from "@/server/db";
import { jobs } from "@/server/db/schema";
import {
  directionInput,
  paperInput,
  radarInput,
  venueInput,
  type RadarInput,
} from "@/shared";

let repo: Repository;

beforeEach(() => {
  repo = openRepository(":memory:");
});

function addCandidate(
  title: string,
  score: number | null,
  extra: Partial<RadarInput> = {},
) {
  return repo.addRadar(
    radarInput.parse({
      uniqueKey: `title:${encodeURIComponent(title)}`,
      title,
      authors: [],
      aiScore: score,
      externalUrl: `https://example.org/${encodeURIComponent(title)}`,
      ...extra,
    }),
  );
}

describe("Steward conversations", () => {
  it("handles Chinese and English venue and direction commands and stores ordered audit entries", async () => {
    const steward = createSteward(repo.db, { model: null });
    const added = await steward.turn("添加会议 NeurIPS [CCF A]");
    expect(added).toMatchObject({
      userMessage: { content: "添加会议 NeurIPS [CCF A]" },
      assistantMessage: { content: expect.stringContaining("NeurIPS") },
      toolCalls: [
        {
          toolName: "upsert_venue",
          toolInput: { abbr: "NeurIPS", rankValue: "CCF-A" },
        },
      ],
      mutated: true,
    });
    expect((await steward.turn("给 NeurIPS 添加 2026 年份")).mutated).toBe(
      true,
    );
    expect((await steward.turn("暂停 NeurIPS")).mutated).toBe(true);
    expect(
      (await steward.turn("list disabled venues")).assistantMessage.content,
    ).toContain("NeurIPS（暂停）");
    expect(
      (await steward.turn("列出全部启用的学术源")).assistantMessage.content,
    ).toContain("没有符合条件");
    expect((await steward.turn("enable venue neurips")).mutated).toBe(true);
    expect((await steward.turn("确认删除 NeurIPS")).mutated).toBe(true);
    expect(repo.listVenues()).toEqual([]);
    expect(
      (await steward.turn("添加方向 气候推理 关键词 reasoning、LLM")).mutated,
    ).toBe(true);
    expect(repo.listDirections()).toMatchObject([
      { keywords: ["reasoning", "LLM"] },
    ]);
    expect((await steward.turn("pause direction 气候推理")).mutated).toBe(true);
    expect(
      (await steward.turn("列出暂停的方向")).assistantMessage.content,
    ).toContain("气候推理（暂停）");
    expect((await steward.turn("启用方向 气候推理")).mutated).toBe(true);
    expect((await steward.turn("confirm delete direction 气候推理")).mutated).toBe(
      true,
    );
    expect(repo.listDirections()).toEqual([]);
    expect(
      (await steward.turn("更新科研画像：图分析\n气候中的大语言模型"))
        .mutated,
    ).toBe(true);
    expect(
      (await steward.turn("show research profile")).assistantMessage.content,
    ).toContain("图分析\n气候中的大语言模型");
    expect(await steward.turn("安排每周巡检")).toMatchObject({
      toolCalls: [],
      mutated: false,
      assistantMessage: {
        content: expect.stringContaining("当前会话无法管理定时巡检"),
      },
    });
    expect(repo.db.select().from(jobs).all()).toEqual([]);
    expect(
      (await steward.turn("查看工作台概览")).assistantMessage.content,
    ).toContain("0 篇论文待看");
    expect(steward.history()).toMatchObject({ llmConfigured: false });
    expect(steward.history().messages.slice(0, 3)).toEqual([
      added.userMessage,
      ...added.toolCalls,
      added.assistantMessage,
    ]);
  });

  it("keeps conversation history after reopening SQLite and clears only the conversation", async () => {
    const folder = mkdtempSync(join(tmpdir(), "folio-steward-"));
    const path = join(folder, "folio.db");
    try {
      const writer = openRepository(path);
      let stored: Awaited<ReturnType<ReturnType<typeof createSteward>["turn"]>>;
      try {
        stored = await createSteward(writer.db, { model: null }).turn(
          "add conference CLIM",
        );
      } finally {
        writer.close();
      }
      const reader = openRepository(path);
      try {
        const steward = createSteward(reader.db, { model: null });
        expect(steward.history().messages).toEqual([
          stored.userMessage,
          ...stored.toolCalls,
          stored.assistantMessage,
        ]);
        await steward.clear();
        expect(steward.history().messages).toEqual([]);
        expect(reader.listVenues()).toMatchObject([{ abbr: "CLIM" }]);
      } finally {
        reader.close();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  const model = {
    apiKey: "steward-test",
    baseUrl: "https://model.example/v1/",
    model: "test-model",
  };
  const completion = (message: object) =>
    Response.json({
      choices: [{ message: { role: "assistant", ...message } }],
    });
  const call = (id: string, name: string, args: string) => ({
    id,
    type: "function",
    function: { name, arguments: args },
  });

  it("advertises tools, passes results back to the model, and audits every call", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        completion({
          content: null,
          tool_calls: [
            call(
              "first",
              "upsert_venue",
              '{"abbr":"CLIM","kind":"conference"}',
            ),
          ],
        }),
      )
      .mockResolvedValueOnce(
        completion({
          content: null,
          tool_calls: [
            call("second", "add_venue_edition", '{"abbr":"CLIM","year":2025}'),
          ],
        }),
      )
      .mockResolvedValueOnce(
        completion({ content: "已添加 CLIM 及其 2025 年份。" }),
      );
    const steward = createSteward(repo.db, { model, request });
    const result = await steward.turn("追踪 CLIM 2025");
    expect(steward.history().llmConfigured).toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
    const [endpoint, initial] = request.mock.calls[0];
    expect(endpoint).toBe("https://model.example/v1/chat/completions");
    expect(initial?.headers).toMatchObject({
      Authorization: "Bearer steward-test",
    });
    expect(JSON.parse(String(initial?.body))).toMatchObject({
      model: "test-model",
      tools: expect.arrayContaining([
        expect.objectContaining({
          function: expect.objectContaining({
            name: "upsert_venue",
            parameters: expect.objectContaining({
              additionalProperties: false,
            }),
          }),
        }),
      ]),
    });
    const final = JSON.parse(String(request.mock.calls[2][1]?.body));
    expect(final.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "tool", tool_call_id: "first" }),
        expect.objectContaining({
          role: "tool",
          tool_call_id: "second",
          content: expect.stringContaining("2025"),
        }),
      ]),
    );
    expect(result).toMatchObject({
      mutated: true,
      assistantMessage: { content: "已添加 CLIM 及其 2025 年份。" },
      toolCalls: [
        { toolName: "upsert_venue" },
        { toolName: "add_venue_edition" },
      ],
    });
    expect(steward.history().messages).toMatchObject([
      { role: "user" },
      { role: "tool", toolInput: { abbr: "CLIM" }, toolResult: { ok: true } },
      {
        role: "tool",
        toolInput: { abbr: "CLIM", year: 2025 },
        toolResult: { ok: true },
      },
      { role: "assistant" },
    ]);
  });

  it("caps batched calls at six and audits rejected arguments without a write", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      completion({
        tool_calls: [
          call("invalid", "upsert_venue", "{"),
          ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) =>
            call(
              String(i),
              "upsert_venue",
              JSON.stringify({ abbr: `Test-${i}` }),
            ),
          ),
        ],
      }),
    );
    const result = await createSteward(repo.db, { model, request }).turn(
      "添加来源",
    );
    expect(result.toolCalls).toHaveLength(6);
    expect(result.toolCalls[0]).toMatchObject({
      toolInput: { rawArguments: "{" },
      toolResult: { ok: false, mutated: false },
    });
    expect(repo.listVenues().map(({ abbr }) => abbr)).toEqual([
      "Test-1",
      "Test-2",
      "Test-3",
      "Test-4",
      "Test-5",
    ]);
    expect(result.assistantMessage.content).toContain("已添加学术源 Test-5");
    expect(result.assistantMessage.content).not.toMatch(
      /工具调用|JSON|upsert_venue/,
    );
  });

  it("replies with real paper data when the provider claims scores are unavailable", async () => {
    addCandidate("A well-scored paper", 90);
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(completion({ content: "这套库没有分数。" }));
    const result = await createSteward(repo.db, { model, request }).turn(
      "推荐新论文",
    );
    expect(result.assistantMessage.content).toContain(
      "A well-scored paper（90 分）",
    );
    expect(result.assistantMessage.content).not.toContain("没有分数");
  });

  it("keeps only the operation result when the provider exposes internal names", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        completion({ tool_calls: [call("first", "list_venues", "{}")] }),
      )
      .mockResolvedValueOnce(
        completion({ content: "list_venues 返回了 JSON 和 0 个年份。" }),
      );
    const result = await createSteward(repo.db, { model, request }).turn(
      "查看来源",
    );
    expect(result.assistantMessage.content).toBe("没有符合条件的学术源。");
  });

  it("reports persisted changes when a provider call fails after a write", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        completion({
          tool_calls: [call("first", "upsert_venue", '{"abbr":"CLIM"}')],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const steward = createSteward(repo.db, { model, request });
    const result = await steward.turn("添加 CLIM");
    expect(result.mutated).toBe(true);
    expect(result.assistantMessage.content).toContain("已添加学术源 CLIM");
    expect(steward.history().messages).toHaveLength(3);
  });

  it("answers paper-context questions accurately in both offline and mocked LLM modes", async () => {
    const focusedPaper = {
      id: "radar-ask-paper-1",
      title: "LLM-Guided Index Construction for Adaptive Feedback",
      venue: "CLIM",
      year: 2026,
      abstract:
        "We propose a dual-state index construction framework that separates index construction time from retrieval latency across repeated trials.",
      aiTldr: "提出双状态文档索引框架，区分召回效果与排序表现。",
      aiTransferNote: "可直接对照示例任务场景中的跨域评测设计。",
      externalUrl: "https://arxiv.org/abs/2604.01234",
    };

    expect(
      chatInput.parse({
        message: "这篇的核心方法和最大局限是什么？",
        paperContext: focusedPaper,
      }),
    ).toMatchObject({
      paperContext: { id: focusedPaper.id, title: focusedPaper.title },
    });

    // Offline mode grounded in focusedPaper
    const offlineSteward = createSteward(repo.db, { model: null });
    const methodTurn = await offlineSteward.turn(
      "这篇的核心方法和最大局限是什么？",
      { paperContext: focusedPaper },
    );
    expect(methodTurn.mutated).toBe(false);
    expect(methodTurn.assistantMessage.content).toContain(focusedPaper.title);
    expect(methodTurn.assistantMessage.content).toContain("CLIM · 2026");
    expect(methodTurn.assistantMessage.content).toContain(focusedPaper.aiTldr);
    expect(methodTurn.assistantMessage.content).toContain(
      focusedPaper.externalUrl,
    );

    const transferTurn = await offlineSteward.turn("它能怎么用到我的研究里？", {
      paperContext: focusedPaper,
    });
    expect(transferTurn.assistantMessage.content).toContain(
      focusedPaper.aiTransferNote,
    );

    const critiqueTurn = await offlineSteward.turn("挑一挑这篇的实验漏洞", {
      paperContext: focusedPaper,
    });
    expect(critiqueTurn.assistantMessage.content).toContain("实验风险点");
    expect(critiqueTurn.assistantMessage.content).toContain(
      "dual-state index construction",
    );

    // Mocked LLM mode injects focused paper context into system prompt and preserves LLM-topic reply
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      completion({
        content:
          "这篇发表在 CLIM 2026 的论文用 LLM 脚手架与潜在能力双状态分离机制解决质量评估问题，局限在于摘要未给出跨学科长周期样本规模。",
      }),
    );
    const llmSteward = createSteward(repo.db, { model, request });
    const llmTurn = await llmSteward.turn("这篇的核心方法和最大局限是什么？", {
      paperContext: focusedPaper,
    });
    expect(request).toHaveBeenCalledTimes(1);
    const sentPayload = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
    const systemMessage = sentPayload.messages[0];
    expect(systemMessage.role).toBe("system");
    expect(systemMessage.content).toContain(focusedPaper.title);
    expect(systemMessage.content).toContain("CLIM · 2026");
    expect(systemMessage.content).toContain(focusedPaper.abstract);
    expect(systemMessage.content).toContain(focusedPaper.aiTldr);
    expect(systemMessage.content).toContain(focusedPaper.aiTransferNote);
    expect(llmTurn.assistantMessage.content).toContain("CLIM 2026");
    expect(llmTurn.assistantMessage.content).toContain("双状态分离机制");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  repo.close();
});

describe("Steward tools", () => {
  it("lists exact papers and filters by status, minimum score, interest, and literal search", async () => {
    const venue = repo.addVenue(
      venueInput.parse({
        abbr: "ARCH",
        fullName: "Open Archive",
        kind: "conference",
        connectorType: "dblp",
      }),
    );
    const subject = repo.addDirection(
      directionInput.parse({
        name: "数据分析",
        slug: "data-analysis",
        keywords: ["assessment"],
      }),
    );
    const match = addCandidate("Assessment 100% Revisited", 90, {
      venueId: venue.id,
      publishedAt: "2025-03-21",
      matchedDirectionIds: [subject.id],
      aiTldr: "一项实验研究。\n有两组。",
      aiTransferNote: "对照实验可借鉴。",
    });
    addCandidate("Assessment 100% Background", 98);
    addCandidate("Assessment 100% Below", 64, {
      matchedDirectionIds: [subject.id],
    });
    const second = addCandidate("Assessment 100% Follow-up", 88, {
      matchedDirectionIds: [subject.id],
    });
    const hidden = addCandidate("Assessment 100% Dismissed", 95, {
      matchedDirectionIds: [subject.id],
    });
    await executeStewardTool(repo.db, "triage_radar_items", {
      action: "dismiss",
      ids: [hidden.id],
    });

    expect(
      await executeStewardTool(repo.db, "list_radar_items", {
        directionId: subject.id,
        minScore: 65,
        search: "100%",
        limit: 1,
      }),
    ).toMatchObject({
      data: {
        total: 2,
        items: [
          {
            id: match.id,
            title: match.title,
            venueAbbr: "ARCH",
            year: 2025,
            score: 90,
            summary: "一项实验研究。 有两组。",
            transferNote: "对照实验可借鉴。",
            externalUrl: match.externalUrl,
          },
        ],
      },
    });
    expect(
      await executeStewardTool(repo.db, "list_radar_items", {
        directionQuery: "数据",
        minScore: 65,
      }),
    ).toMatchObject({
      data: { total: 2, items: [{ id: match.id }, { id: second.id }] },
    });
    expect(
      await executeStewardTool(repo.db, "list_radar_items", {
        directionQuery: "不存在",
      }),
    ).toMatchObject({ data: { total: 0, items: [] } });
    expect(
      await executeStewardTool(repo.db, "list_radar_items", {
        status: "dismissed",
        directionQuery: "assessment",
      }),
    ).toMatchObject({ data: { total: 1, items: [{ id: hidden.id }] } });
    expect(
      await executeStewardTool(repo.db, "list_radar_items", {
        status: "all",
        minScore: 65,
      }),
    ).toMatchObject({ data: { total: 4 } });
  });

  it("searches saved papers by title, metadata, and reading status", async () => {
    const relevant = addCandidate("Operator Assessment", 94);
    expect(
      await executeStewardTool(repo.db, "triage_radar_items", {
        action: "save",
        ids: [relevant.id],
      }),
    ).toMatchObject({ ok: true });
    const archived = repo.addPaper(
      paperInput.parse({
        title: "Laboratory Practice",
        uniqueKey: "doi:10.1234/archived",
        abstract: "Examples for operator assessment",
        authors: ["Li"],
        externalUrl: "https://example.org/field study",
      }),
    );
    repo.updatePaper(archived.id, { readStatus: "archived" });
    expect(
      await executeStewardTool(repo.db, "search_library_papers", {
        query: "ASSESSMENT",
        readStatus: "unread",
      }),
    ).toMatchObject({
      data: {
        total: 1,
        items: [{ title: relevant.title, externalUrl: relevant.externalUrl }],
      },
    });
    expect(
      await executeStewardTool(repo.db, "search_library_papers", {
        query: "operator",
        readStatus: "archived",
      }),
    ).toMatchObject({
      data: {
        total: 1,
        items: [{ title: archived.title, readStatus: "archived" }],
      },
    });
  });

  it("uses a strict score cutoff on unread radar papers and saves explicit selections idempotently", () => {
    const low = addCandidate("低分论文", 59.5);
    const anotherLow = addCandidate("另一篇低分论文", 20);
    const boundary = addCandidate("正好达到门槛", 60);
    const unscored = addCandidate("待评分论文", null);
    const saved = addCandidate("已选论文", 40);
    const save = () =>
      executeStewardTool(repo.db, "triage_radar_items", {
        action: "save",
        ids: [saved.id, saved.id],
      });
    expect(save()).toMatchObject({ mutated: true, data: { affected: 1 } });
    expect(save()).toMatchObject({ mutated: false, data: { affected: 0 } });
    expect(
      executeStewardTool(repo.db, "triage_radar_items", {
        action: "dismiss",
        maxScore: 60,
      }),
    ).toMatchObject({
      summary: "已略过 2 篇论文",
      data: { affected: 2 },
    });
    expect(repo.getRadar(low.id)?.triageStatus).toBe("dismissed");
    expect(repo.getRadar(anotherLow.id)?.triageStatus).toBe("dismissed");
    expect(repo.getRadar(boundary.id)?.triageStatus).toBe("new");
    expect(repo.getRadar(unscored.id)?.triageStatus).toBe("new");
    expect(repo.getRadar(saved.id)?.triageStatus).toBe("saved");
    expect(repo.listPapers()).toMatchObject([
      { radarItemId: saved.id, title: saved.title },
    ]);
    expect(
      executeStewardTool(repo.db, "triage_radar_items", {
        action: "restore",
        ids: [low.id],
      }),
    ).toMatchObject({ data: { affected: 1 } });
    expect(repo.getRadar(low.id)?.triageStatus).toBe("new");
  });

  it("adds a venue visible to the workspace and preserves fields on update", () => {
    expect(
      executeStewardTool(repo.db, "upsert_venue", {
        abbr: "NeurIPS",
        fullName: "Conference on Neural Information Processing Systems",
        kind: "conference",
        rankSystem: "other",
        rankValue: null,
        connectorType: "openreview",
        connectorConfig: { groupId: "NeurIPS.cc" },
      }),
    ).toMatchObject({ ok: true, mutated: true });
    expect(
      executeStewardTool(repo.db, "upsert_venue", {
        abbr: "neurips",
        rankSystem: "ccf",
        rankValue: "CCF-A",
      }),
    ).toMatchObject({ ok: true, mutated: true });
    expect(repo.listVenues()).toMatchObject([
      {
        abbr: "NeurIPS",
        fullName: "Conference on Neural Information Processing Systems",
        rankSystem: "ccf",
        rankValue: "A",
        connectorConfig: { groupId: "NeurIPS.cc" },
        managedBy: "agent",
      },
    ]);
  });

  it("filters venues and validates target references before changing state", () => {
    const apply = (name: string, input: unknown) =>
      executeStewardTool(repo.db, name, input);
    const first = repo.addVenue({
      abbr: "EIA",
      fullName: "Climate and Intelligence",
      kind: "journal",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S123" },
      rankSystem: "other",
      rankValue: null,
      homeUrl: null,
      enabled: true,
    });
    expect(
      apply("toggle_venue", { id: first.id, abbr: "EIA", enabled: false }),
    ).toMatchObject({ ok: false, mutated: false });
    expect(
      apply("toggle_venue", { id: first.id, enabled: false }),
    ).toMatchObject({ ok: true, mutated: true });
    expect(
      apply("toggle_venue", { abbr: "eia", enabled: false }),
    ).toMatchObject({ ok: true, mutated: false });
    expect(
      apply("list_venues", {
        kind: "journal",
        enabled: false,
        search: "elligence",
      }),
    ).toMatchObject({
      ok: true,
      mutated: false,
      data: [{ abbr: "EIA" }],
    });
    expect(apply("list_venues", { enabled: true })).toMatchObject({ data: [] });
    expect(apply("list_venues", { extra: true })).toMatchObject({ ok: false });
    expect(
      apply("add_venue_edition", {
        id: first.id,
        year: 2026,
        sourceUri: "https://example.org/2026",
      }),
    ).toMatchObject({
      ok: true,
      mutated: true,
      data: { year: 2026, sourceUri: "https://example.org/2026" },
    });
    expect(
      apply("add_venue_edition", { abbr: "EIA", year: 2026 }),
    ).toMatchObject({
      ok: true,
      mutated: false,
      data: { sourceUri: "https://example.org/2026" },
    });
    expect(apply("get_workspace_summary", {})).toMatchObject({
      data: { venues: 1, journals: 1 },
    });
    expect(apply("delete_venue", { abbr: "eia" })).toMatchObject({
      ok: true,
      mutated: true,
    });
    expect(apply("get_workspace_summary", {})).toMatchObject({
      data: { venues: 0, journals: 0 },
    });
  });

  it("updates directions without overwriting omitted fields", () => {
    const apply = (name: string, input: unknown) =>
      executeStewardTool(repo.db, name, input);
    expect(
      apply("upsert_direction", {
        name: "气候推理",
        keywords: ["reasoning"],
        exclude: ["finance"],
      }),
    ).toMatchObject({
      ok: true,
      mutated: true,
      data: { slug: "气候推理" },
    });
    expect(
      apply("upsert_direction", {
        name: "认知推理",
        slug: "气候推理",
        weight: 2,
      }),
    ).toMatchObject({
      ok: true,
      mutated: true,
      data: { keywords: ["reasoning"], exclude: ["finance"], weight: 2 },
    });
    expect(
      apply("toggle_direction", { name: "认知推理", enabled: false }),
    ).toMatchObject({ ok: true, mutated: true });
    expect(
      apply("list_directions", { enabled: false, search: "reason" }),
    ).toMatchObject({
      ok: true,
      data: [{ name: "认知推理" }],
    });
    expect(apply("delete_direction", { slug: "气候推理" })).toMatchObject({
      ok: true,
      mutated: true,
    });
    expect(apply("list_directions", {})).toMatchObject({ data: [] });
  });

  it("merges profile details and does not offer unexecuted schedules", () => {
    const apply = (name: string, input: unknown) =>
      executeStewardTool(repo.db, name, input);
    expect(
      apply("update_research_profile", {
        markdown: "信息检索",
        details: { theories: ["排序理论"] },
      }),
    ).toMatchObject({ ok: true, mutated: true });
    expect(
      apply("update_research_profile", { details: { technologies: ["LLM"] } }),
    ).toMatchObject({ ok: true, mutated: true });
    expect(apply("get_research_profile", {})).toMatchObject({
      data: {
        markdown: "信息检索",
        details: { theories: ["排序理论"], technologies: ["LLM"] },
      },
    });
    expect(apply("schedule_patrol", { cadence: "daily" })).toMatchObject({
      ok: false,
      mutated: false,
    });
    expect(repo.db.select().from(jobs).all()).toEqual([]);
  });
});

it("audits scholar choices, real pulse reads and queued V3 jobs", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const { setFollow } = await import("@/server/social");
  for (const id of ["A1", "A2"]) {
    await setFollow(repo, id, true, {
      displayName: "Lin",
      affiliation: "Lab " + id,
    });
    await setFollow(repo, id, false);
  }
  const steward = createSteward(repo, { model: null });
  const ambiguous = await steward.turn("关注学者 Lin");
  expect(ambiguous.mutated).toBe(false);
  expect(ambiguous.assistantMessage.content).toMatch(/Lab A1[\s\S]*Lab A2/);
  expect((await steward.turn("关注学者 A2")).mutated).toBe(true);
  expect(
    (await steward.turn("列出关注的学者")).assistantMessage.content,
  ).toContain("Lin");
  expect((await steward.turn("取消关注学者 A2")).mutated).toBe(true);
  expect((await steward.turn("今天的学术早报")).toolCalls[0].toolName).toBe(
    "get_academic_pulse",
  );
  for (const [question, tool] of [
    ["刷新一次最新论文", "run_radar_sync"],
    ["回填 2024、2025 年经典论文", "start_backfill"],
  ]) {
    const result = await steward.turn(question);
    expect(result.toolCalls[0]).toMatchObject({
      toolName: tool,
      toolResult: { ok: true, data: { jobId: expect.any(String) } },
    });
    expect(result.assistantMessage.content).toContain("队列");
  }
  expect(repo.db.select().from(jobs).all()[1].payload.input).toMatchObject({
    years: [2024, 2025],
    includeClassics: true,
  });
  expect(
    steward
      .history()
      .messages.filter((m) => m.role === "tool")
      .map((m) => m.toolName),
  ).toEqual([
    "follow_scholar",
    "follow_scholar",
    "list_scholars",
    "unfollow_scholar",
    "get_academic_pulse",
    "run_radar_sync",
    "start_backfill",
  ]);
});
