import { replacementToken } from "@/shared/pdf-access";
import * as reader from "@/server/ai/reader";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { getOrGeneratePaperBrief, readPaperBrief } from "@/server/ai/paper-brief";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import * as database from "@/server/db";
import { POST as chat } from "@/app/api/steward/chat/route";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSteward } from "@/server/ai/steward";
import { chatTurn } from "@/components/steward/chat-contract";
import { openRepository, shanghaiDay, type Repository } from "@/server/db";
import { listScholars } from "@/server/social";
import { radarInput, directionInput, paperInput } from "@/shared";
import { getPatrolStatus } from "@/server/pipeline/scheduler";
import { getNewsSchedule } from "@/server/news/scheduler";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModelsPayload } from "@/server/ai/models";
import { routing, saveRouting } from "@/server/ai/routing";
import { listMatrix } from "@/server/synthesis";
import { jobs, dailySerendipity, newsItemsV6 } from "@/server/db/schema";

import { getNewsPreferences } from "@/server/news/personalization";
import { writeCache } from "@/server/social/cache";

let repo: Repository;
beforeEach(() => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = openRepository(":memory:");
});
afterEach(() => {
  repo.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("returns ordered UI actions, one refresh and strict backwards-compatible chat data", async () => {
  const turn =
    await createSteward(repo).turn("切换到浅色主题，然后打开历史补档");
  expect(turn.uiActions).toEqual([
    { type: "set_theme", payload: { theme: "light" } },
    { type: "navigate", payload: { path: "/backfill", query: {} } },
    { type: "refresh_views", payload: { resources: ["theme"], scopes: ["theme"] } },
  ]);
  expect(turn.mutatedResources).toEqual(["theme"]);
  expect(turn.toolCalls.map((c) => c.toolName)).toEqual([
    "set_theme",
    "navigate_to_page",
  ]);
  expect(chatTurn.parse(turn)).toEqual(turn);
  expect(
    chatTurn.safeParse({
      ...turn,
      uiActions: undefined,
      mutatedResources: undefined,
    }).success,
  ).toBe(true);
  expect(
    chatTurn.safeParse({ ...turn, uiActions: [{ type: "eval", payload: {} }] })
      .success,
  ).toBe(false);
  expect(chatTurn.safeParse({ ...turn, extra: true }).success).toBe(false);
});

it("protects scholar edits, asks before deleting and scopes follow-ups to one conversation", async () => {
  const steward = createSteward(repo);
  expect(
    (await steward.turn("新增学者 Lin Q，单位 X University")).mutated,
  ).toBe(true);
  const edit = await steward.turn("把学者 Lin Q 的单位改成 Y University");
  expect(edit.mutatedResources).toEqual(["scholars"]);
  expect(listScholars(repo, { q: "Lin Q" })[0]).toMatchObject({
    affiliation: "Y University",
    manualFields: expect.arrayContaining(["institution"]),
  });
  const pending = await steward.turn("删除学者 Lin Q");
  expect(pending).toMatchObject({
    mutated: false,
    toolCalls: [{ toolResult: { requiresConfirmation: true } }],
    uiActions: [],
  });
  expect(
    (await createSteward(repo, { conversationId: "other" }).turn("确认删除"))
      .mutated,
  ).toBe(false);
  expect(listScholars(repo, { q: "Lin Q" })).toHaveLength(1);
  expect((await steward.turn("确认删除")).mutated).toBe(true);
  expect(listScholars(repo, { q: "Lin Q" })).toHaveLength(0);
});

function scripted(...steps: [string, Record<string, unknown>][]) {
  const request = vi.fn<typeof fetch>().mockImplementation(async () => {
    const step = steps.shift();
    const message = step
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: String(steps.length),
              type: "function",
              function: { name: step[0], arguments: JSON.stringify(step[1]) },
            },
          ],
        }
      : { role: "assistant", content: "已处理" };
    return Response.json({ choices: [{ message }] });
  });
  const steward = createSteward(repo, {
    model: { baseUrl: "https://example.org", apiKey: "unused", model: "test" },
    request,
  });
  return { request, steward };
}

it("allows only a user-authorized local choice to change the recipient and keeps a separate fast assignment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "folio-switch-"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
  vi.stubEnv("OPENAI_API_KEY", "synthetic");
  try {
    const initial = saveRouting({
      version: 2, unified: false,
      fast: { channel: "ollama", model: "local" },
      deep: { channel: "openai_api", model: "gpt-4o" },
    });
    const { request, steward } = scripted(["switch_ai_model", { provider: "openai", model: "gpt-4.1" }]);
    const denied = await steward.turn("切换模型到 openai gpt-4.1", { authorize: async () => false });
    expect(denied.mutated).toBe(false);
    expect(routing()).toEqual(initial);
    const allowed = await steward.turn("switch model to openai gpt-4.1", { authorize: async () => true });
    expect(allowed.modelInfo.executionMode).toBe("local_fallback");
    expect(routing()).toEqual({ ...initial, deep: { channel: "openai_api", model: "gpt-4.1" } });
    expect(request).not.toHaveBeenCalled();
    saveRouting(initial);
    const unsolicited = await steward.turn("Summarize the source.");
    expect(request).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(JSON.stringify(payload.tools)).not.toContain("switch_ai_model");
    expect(unsolicited.toolCalls).toHaveLength(0);
    expect(routing()).toEqual(initial);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("reports rate limits without disclosing provider output or silently retrying", async () => {
  const { request, steward } = scripted();
  request.mockResolvedValueOnce(new Response("private marker", { status: 429 }));
  const result = await steward.turn("Compare two methods.");
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.modelInfo).toMatchObject({ executionMode: "error", errorReason: expect.stringContaining("429") });
  expect(result.viewLink?.path).toBe("/settings#models");
  expect(JSON.stringify(result)).not.toContain("private marker");
});

it("executes dependent LLM calls sequentially and delivers the literal citation", async () => {
  const item = repo.addRadar(
    radarInput.parse({
      uniqueKey: "title:feedback",
      title: "Feedback in field studies",
      authors: ["Lin Q"],
      publishedAt: "2025-01-01",
      externalUrl: "https://example.org/feedback",
    }),
  );
  repo.addDirection(directionInput.parse({ slug: "climate", name: "实验" }));
  const { steward, request } = scripted(
    ["triage_paper", { radarItemId: item.id, action: "save" }],
    [
      "update_library_paper",
      { titleQuery: "Feedback", status: "read" },
    ],
    ["export_paper_citation", { titleQuery: "Feedback", format: "bibtex" }],
  );
  const turn = await steward.turn("收藏、标记读完并导出引用");
  expect(turn.toolTrace.map((t) => t.ok)).toEqual([true, true, true]);
  expect(repo.listPapers()).toMatchObject([
    { radarItemId: item.id, readStatus: "read", directionIds: [] },
  ]);
  expect(turn.assistantMessage.content).toContain("@article{");
  expect(turn.assistantMessage.content).toContain("Feedback in field studies");
  expect(turn.mutatedResources).toEqual(["radar", "papers"]);
  expect(
    turn.toolTrace.every(
      (t) => t.summary.length <= 60 && !t.summary.includes("\n"),
    ),
  ).toBe(true);
  expect(
    JSON.parse(String(request.mock.calls[1][1]?.body)).messages.at(-1),
  ).toMatchObject({ role: "tool", content: expect.stringContaining(item.id) });
  const mixed = scripted(["update_library_paper", {
    titleQuery: "Feedback", status: "archived", directionNames: ["实验"],
  }]);
  expect((await mixed.steward.turn("更改分类和阅读状态")).mutated).toBe(false);
  expect(repo.listPapers()).toMatchObject([{ readStatus: "read", directionIds: [] }]);
  expect(mixed.request).toHaveBeenCalledTimes(1);
  const undo = await createSteward(repo).turn(
    "撤销收藏《Feedback in field studies》",
  );
  expect(undo.mutated).toBe(false);
  expect(repo.listPapers()).toHaveLength(1);
});

it("changes Shanghai schedules, recalibrates the feed and queues a real exhaustive sweep", async () => {
  const assistant = createSteward(repo);
  expect((await assistant.turn("关闭定时巡检")).mutated).toBe(true);
  expect(getPatrolStatus(repo).enabled).toBe(false);
  await assistant.turn("开启定时巡检，然后设置巡检时间 08:15、19:30");
  expect(getPatrolStatus(repo)).toMatchObject({
    enabled: true,
    times: ["08:15", "19:30"],
  });
  await assistant.turn("设置新闻时间 08:30、20:30");
  expect(getNewsSchedule(repo).slots).toEqual(["08:30", "20:30"]);
  repo.addRadar(
    radarInput.parse({
      uniqueKey: "title:irrelevant",
      title: "Marine biology",
      authors: [],
      aiScore: 95,
      externalUrl: "https://example.org/noise",
    }),
  );
  const turn = await assistant.turn("重校相关性，然后启动 2026 补档");
  expect(turn.toolCalls).toMatchObject([
    { toolResult: { data: { highBefore: 1, highAfter: 0, updated: 1 } } },
    {
      toolResult: {
        data: {
          jobId: expect.any(String),
          resultsUrl: "/backfill?year=2026",
        },
      },
    },
  ]);
  expect(repo.db.select().from(jobs).get()?.payload.input).toMatchObject({
    mode: "exhaustive_venue_sweep",
    yearFrom: 2026,
    yearTo: 2026,
  });
});
it("requires a configured key, switches the active model and never echoes credentials", async () => {
  const dir = mkdtempSync(join(tmpdir(), "folio-assistant-"));
  try {
    vi.stubEnv("FOLIO_DATA_DIR", dir);
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("AI_API_KEY", "");
    const steward = createSteward(repo);
    const missing = await steward.turn("切换模型到 OpenAI");
    expect(missing.assistantMessage.content).toContain("密钥");
    expect(missing.mutated).toBe(false);
    vi.stubEnv("OPENAI_API_KEY", "private-test-value");
    const turn = await steward.turn("切换模型到 OpenAI gpt-4.1");
    expect(turn.uiActions[0]).toMatchObject({
      type: "switch_model",
      payload: { provider: "openai", model: "gpt-4.1" },
    });
    expect(getModelsPayload().activeChat.model).toBe("gpt-4.1");
    expect(JSON.stringify(turn)).not.toContain("private-test-value");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reuses the matrix store and delivers synthesis in the conversation", async () => {
  const assistant = createSteward(repo);
  const imported = await assistant.turn("导入论文 2401.12345");
  expect(imported.mutated).toBe(true);
  expect(
    (await assistant.turn("导入论文 https://arxiv.org/abs/2401.12345v3"))
      .mutated,
  ).toBe(false);
  const paper = repo.listPapers()[0];
  const { steward } = scripted(
    ["extract_research_matrix", { paperIds: [paper.id] }],
    [
      "run_evidence_synthesis",
      { mode: "nsfc_critique", topic: "研究方法", paperIds: [paper.id], navigate: true },
    ],
  );
  const turn = await steward.turn("提取与综述");
  expect(turn.toolTrace.map((t) => t.ok)).toEqual([true, true]);
  expect(turn.toolCalls[1].toolResult).toMatchObject({
    data: {
      citations: expect.arrayContaining([
        expect.objectContaining({ paperId: paper.id }),
      ]),
    },
  });
  expect(listMatrix(repo).rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ paperId: paper.id }),
  ]));
  expect(turn.uiActions.some((action) => action.type === "navigate")).toBe(false);
  expect(turn.assistantMessage.content).toContain(paper.title);
});

it("shows editorial commentary, records feedback and only resets preferences after confirmation", async () => {
  repo.db
    .insert(newsItemsV6)
    .values({
      day: shanghaiDay(),
      headlineZh: "大模型推理取得新进展",
      summaryZh: "研究团队开源了推理引擎和基准评测代码。",
      commentaryZh: "值得复核的是推理引擎在混合批次下的吞吐量。",
      category: "AI",
      sourceName: "日报",
      sourceUrl: "https://example.org/news",
    })
    .run();
  const steward = createSteward(repo);
  expect((await steward.turn("今日新闻")).assistantMessage.content).toContain(
    "值得复核",
  );
  await steward.turn("喜欢新闻 大模型推理取得新进展");
  expect(getNewsPreferences(repo).totalInteractions).toBe(1);
  expect((await steward.turn("重置新闻偏好")).mutated).toBe(false);
  expect(getNewsPreferences(repo).totalInteractions).toBe(1);
  expect((await steward.turn("确认重置")).mutated).toBe(true);
  expect(getNewsPreferences(repo).totalInteractions).toBe(0);
  expect((await steward.turn("查看每日奇遇")).mutated).toBe(false);
  repo.db
    .insert(dailySerendipity)
    .values({
      day: shanghaiDay(),
      title: "Outside the field",
      discipline: "History",
      externalUrl: "https://example.org/history",
      whyReadZh: "跨界",
      crossDomainInsightZh: "比较",
      sharpTakeZh: "启发",
    })
    .run();
  expect((await steward.turn("收藏每日奇遇")).mutated).toBe(true);
  expect((await steward.turn("收藏每日奇遇")).mutated).toBe(false);
  expect(repo.listPapers()).toMatchObject([{ title: "Outside the field" }]);
});

it("limits both offline and repeated model calls to six steps without duplicated refreshes", async () => {
  const steps = Array.from(
    { length: 7 },
    () => ["set_theme", { theme: "dark" }] as [string, Record<string, unknown>],
  );
  const { steward } = scripted(...steps);
  for (const turn of [
    await steward.turn("多次换肤"),
    await createSteward(repo).turn(Array(7).fill("切换到深色主题").join("，")),
  ]) {
    expect(turn.toolCalls).toHaveLength(6);
    expect(turn.toolTrace).toHaveLength(6);
    expect(turn.mutatedResources).toEqual(["theme"]);
    expect(
      turn.uiActions.filter((a) => a.type === "refresh_views"),
    ).toHaveLength(1);
  }
});

it("does not let model arguments manufacture user consent", async () => {
  const assistant = createSteward(repo);
  await assistant.turn("添加会议 TestConf");
  const { steward } = scripted([
    "delete_venue",
    { abbr: "TestConf", confirmed: true },
  ]);
  const pending = await steward.turn("删除会议 TestConf");
  expect(pending.mutated).toBe(false);
  expect(pending.assistantMessage.content).toContain("确认删除");
  expect(repo.listVenues()).toHaveLength(1);
  expect((await assistant.turn("确认删除")).mutated).toBe(true);
  expect(repo.listVenues()).toHaveLength(0);
  await assistant.turn("新增方向 阅读");
  expect((await assistant.turn("删除方向 阅读")).mutated).toBe(false);
  expect((await assistant.turn("确认删除方向 阅读")).mutated).toBe(true);
  expect(repo.listDirections()).toHaveLength(0);
});

it("retains completed actions and reports failure when the upstream stops", async () => {
  const { steward, request } = scripted(["set_theme", { theme: "dark" }]);
  request
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              tool_calls: [
                {
                  type: "function",
                  id: "1",
                  function: {
                    name: "set_theme",
                    arguments: '{"theme":"dark"}',
                  },
                },
              ],
            },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const turn = await steward.turn("切换到深色主题并打开学者图谱");
  expect(turn.toolCalls.map((c) => c.toolName)).toEqual(["set_theme"]);
  expect(turn.uiActions.map((a) => a.type)).toEqual([
    "set_theme",
    "refresh_views",
  ]);
  expect(turn.modelInfo).toMatchObject({
    executionMode: "error",
    errorReason: "上游请求失败 (503)",
  });
});

it("handles explicit scholar deletion and refuses ambiguous edits", async () => {
  const steward = createSteward(repo);
  await steward.turn("创建学者 陈一，单位 甲校");
  await steward.turn("创建学者 陈一，单位 乙校");
  expect((await steward.turn("把学者 陈一 的单位改成 丙校")).mutated).toBe(
    false,
  );
  expect((await steward.turn("确认删除学者 陈一")).mutated).toBe(false);
  await steward.turn("创建学者 陈二，单位 丁校");
  expect((await steward.turn("确认删除学者 陈二")).mutated).toBe(true);
  expect(listScholars(repo, { q: "陈二" })).toHaveLength(0);
});

it("keeps query data separate, opens only a registered publisher and supports all pages", async () => {
  const { steward } = scripted(
    [
      "navigate_to_page",
      { page: "backfill", query: { year: "2026", venue: "ICML" } },
    ],
    ["open_publisher_login", { publisherId: "ieee", mode: "default_browser" }],
  );
  const turn = await steward.turn("前往并登录");
  expect(turn.uiActions).toEqual([
    {
      type: "navigate",
      payload: { path: "/backfill", query: { year: "2026", venue: "ICML" } },
    },
    {
      type: "open_url",
      payload: { url: expect.stringMatching(/^https:\/\//) },
    },
  ]);
  const offline = createSteward(repo);
  for (const [label, page] of Object.entries({
    学术热点: "pulse",
    我的文献: "library",
    会议与期刊: "venues",
    设置: "settings",
    研究方向: "directions",
    论文雷达: "triage",
  })) {
    expect((await offline.turn("打开" + label)).uiActions[0]).toMatchObject({
      payload: { path: "/" + page },
    });
  }
});

it("matches titles exactly before substrings, validates every direction, reuses cached translations and safely undoes a new save", async () => {
  const steward = createSteward(repo);
  const add = (title: string) =>
    repo.addRadar(
      radarInput.parse({
        title,
        authors: [],
        uniqueKey: "title:" + encodeURIComponent(title),
        externalUrl: "https://example.org/" + encodeURIComponent(title),
        abstract: "A reliable test.",
      }),
    );
  const first = add("Lesson");
  add("Lesson Plans");
  expect((await steward.turn("收藏《Less》")).mutated).toBe(false);
  const save = await steward.turn("收藏《Lesson》");
  expect(save.mutatedResources).toEqual(["radar", "papers"]);
  expect(repo.listPapers()).toMatchObject([{ radarItemId: first.id }]);
  expect((await steward.turn("把《Lesson》的方向改为不存在")).mutated).toBe(
    false,
  );
  expect((await steward.turn("撤销收藏《Lesson》")).mutated).toBe(true);
  expect(repo.listPapers()).toHaveLength(0);
  writeCache(repo, "abstract_zh:" + first.id, "可靠的测试", 100000);
  expect(
    (await steward.turn("翻译《Lesson》的摘要")).assistantMessage.content,
  ).toBe("可靠的测试");
  await steward.turn(
    "收藏《Lesson》，将《Lesson》标记为在读，然后生成《Lesson》的简报",
  );
  expect(repo.listPapers()).toMatchObject([
    { readStatus: "reading", briefMd: expect.any(String) },
  ]);
  expect(
    (await steward.turn("导出《Lesson》的 Markdown 引用")).assistantMessage
      .content,
  ).toContain("[Lesson](");
});

it("exposes legacy-compatible venue, profile and direction updates to model callers", async () => {
  const { steward } = scripted(
    ["add_venue", { abbr: "XYZ" }],
    ["add_direction", { name: "Learning" }],
    ["update_direction", { name: "Learning", weight: 2 }],
    [
      "update_profile",
      {
        bio: "气候",
        researchTracks: ["学习"],
        frameworks: ["认知"],
        preferences: ["实证"],
      },
    ],
  );
  const turn = await steward.turn("更新我的工作台");
  expect(turn.toolTrace.map((t) => t.ok)).toEqual([true, true, true, true]);
  expect(turn.mutatedResources).toEqual(["venues", "directions", "profile"]);
  expect(repo.listDirections()).toMatchObject([
    { name: "Learning", weight: 2 },
  ]);
  expect(repo.profile()).toMatchObject({
    markdown: "气候",
    details: {
      researchLines: ["学习"],
      theories: ["认知"],
      preferences: ["实证"],
    },
  });
});

it("returns the extended contract through POST without exposing a different conversation", async () => {
  vi.spyOn(database, "repository").mockReturnValue(repo);
  const response = await chat(
    new Request("http://localhost/api/steward/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "跟随系统并打开设置",
        conversationId: "settings-chat",
      }),
    }),
  );
  expect(response.status).toBe(200);
  const turn = chatTurn.parse(await response.json());
  expect(turn).toMatchObject({
    assistantMessage: { conversationId: "settings-chat" },
    mutatedResources: ["theme"],
    uiActions: [
      { type: "set_theme", payload: { theme: "system" } },
      { type: "navigate", payload: { path: "/settings" } },
      { type: "refresh_views" },
    ],
  });
  expect(createSteward(repo).history().messages).toHaveLength(0);
});

it("rejects a steward brief if its attachment changes before generation completes", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "brief-handoff-"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const paper = repo.addPaper(
    paperInput.parse({
      title: "Sample comparison",
      uniqueKey: "title:comparison",
      externalUrl: "https://example.test/comparison",
      authors: [],
    }),
  );
  const first = await storeAndParsePaperPdf(
    repo,
    paper.id,
    buildFixturePdf(
      Array.from({ length: 15 }, (_, i) => "First document page " + (i + 1) + "."),
    ),
  );
  const started = Promise.withResolvers<reader.BriefResult>();
  const release = Promise.withResolvers<void>();
  const generate = reader.generatePaperBrief;
  vi.spyOn(reader, "generatePaperBrief").mockImplementationOnce(async (input) => {
    const old = await generate(input);
    started.resolve(old);
    await release.promise;
    return old;
  });
  vi.spyOn(database, "repository").mockReturnValue(repo);
  const response = chat(
    new Request("http://localhost/api/steward/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: `生成《${paper.title}》的简报` }),
    }),
  );
  const original = await started.promise;
  expect(original.source).toMatchObject({
    pdfSha256: first.paper.metadata.pdfSha256,
    pages: expect.arrayContaining([15]),
  });
  const next = await storeAndParsePaperPdf(
    repo,
    paper.id,
    buildFixturePdf(["Current summary.", "Current notes."]),
    { replacePdf: replacementToken(first.paper) },
  );
  const current = await getOrGeneratePaperBrief(repo, next.paper, { useLlm: false });
  expect(current?.source).toEqual({
    paperId: paper.id,
    pdfSha256: next.paper.metadata.pdfSha256,
    pages: [1, 2],
  });
  release.resolve();
  const result = await response;
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    mutated: false,
    toolCalls: [
      {
        toolName: "generate_paper_brief",
        toolResult: {
          ok: false,
          summary: expect.stringContaining("附件已变更"),
          data: null,
        },
      },
    ],
    assistantMessage: { content: expect.stringContaining("附件已变更") },
  });
  const latest = repo.getPaper(paper.id)!;
  expect(readPaperBrief(latest)).toMatchObject({
    briefMd: current!.briefMd,
    transferMd: current!.transferMd,
    generatedAt: current!.generatedAt,
    source: current!.source,
  });
  expect(latest.briefMd).not.toContain("First document");
});
