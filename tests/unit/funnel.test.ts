import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST as upload } from "@/app/api/papers/[id]/download/route";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GET as getRadar } from "@/app/api/radar/route";
import { POST as sync } from "@/app/api/radar/sync/route";
import { POST as triage } from "@/app/api/radar/[id]/triage/route";
import { GET as jobs } from "@/app/api/jobs/route";
import { repository } from "@/server/db";
import { coarseFilter, scoreCandidates } from "@/server/ai/scorer";
import { getAiConfig } from "@/server/ai/provider";
import { runRadarSync } from "@/server/pipeline/radar-sync";
import { directionInput, paperInput, radarInput, venueInput } from "@/shared";

const dir = mkdtempSync(join(tmpdir(), "folio-funnel-"));
import { fixturePdf } from "../fixtures/polish-r2-pdf";

const pdf = fixturePdf("Radar download fixture").toString("utf8");
beforeAll(() => {
  process.env.FOLIO_DATA_DIR = dir;
  process.env.MINERU_API_URL = "";
  process.env.DOCLING_API_URL = "";
  process.env.FOLIO_DB_PATH = ":memory:";
  repository().addDirection(
    directionInput.parse({
      slug: "replication",
      name: direction.name,
      keywords: direction.keywords,
      exclude: direction.exclude,
    }),
  );
});
afterAll(() => {
  repository().close();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const direction = {
  id: "replication",
  ...directionInput.parse({
    slug: "replication",
    name: "文档索引",
    keywords: ["information retrieval", "assessment"],
    exclude: ["marketing"],
    rubricPrompt: "评估学习证据",
  }),
};
const paper = {
  publishedAt: new Date().toISOString().slice(0, 10),
  title: "Information Retrieval",
  abstract: "A operator assessment",
  authors: ["Liu"],
  uniqueKey: "doi:10.1000/tracing",
  doi: "10.1000/tracing",
  externalUrl: "https://example.org/one",
  oaPdfUrl: "https://example.org/article.pdf",
  rawSource: "manual",
};
const noise = { ...paper, uniqueKey: "title:noise", abstract: "MARKETING" };
function post(data: unknown) {
  return new Request("https://localhost", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}
function act(id: string, action: string, undoPaperId?: string) {
  return triage(post({ action, undoPaperId }), {
    params: Promise.resolve({ id }),
  });
}
it("filters excluded noise before inference and ignores disabled rubrics", async () => {
  expect(coarseFilter(noise, [direction])).toBeNull();
  expect(coarseFilter(paper, [{ ...direction, enabled: false }])).toBeNull();
  expect(
    coarseFilter(
      { ...paper, title: "JADE", abstract: "Spatial transcriptomics" },
      [direction],
    ),
  ).toBeNull();
  vi.stubEnv("AI_API_KEY", "test");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { items } = await scoreCandidates([noise], [direction], undefined);
  expect(items).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it("ranks matches deterministically offline without generated copy", async () => {
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  const papers = [paper, { ...paper, title: "Unrelated", abstract: "" }];
  const { items } = await scoreCandidates(papers, [direction], undefined);
  expect(items).toEqual(
    (await scoreCandidates(papers, [direction], undefined, false)).items,
  );
  expect(items).toHaveLength(1);
  expect(items[0].score.matchedDirectionIds).toEqual(["replication"]);
  expect(items[0].score.aiTldr).toBe("");
  expect(items[0].score.aiTransferNote).toBe("");

  const presetDirs = [direction, { ...direction, keywords: ["test-time compute"] }].map((d, i) => ({
    ...d,
    id: `preset-${i}`,
  }));
  const fallbackTerms = await scoreCandidates(
    [
      {
        ...paper,
        uniqueKey: "title:kt-test",
        title: "Information Retrieval for Research Teams",
        abstract: "We model operator knowledge state for research teams.",
      },
      {
        ...paper,
        uniqueKey: "title:ttc-test",
        title: "Scaling Test-Time Compute for Reasoning Models",
        abstract:
          "We investigate test-time compute allocation across benchmark tasks.",
      },
    ],
    presetDirs,
    undefined,
    false,
  );
  expect(fallbackTerms.items).toHaveLength(2);
  for (const item of fallbackTerms.items) {
    expect(item.score.aiTldr).toBe("");
    expect(item.score.aiTransferNote).toBe("");
  }
});

const score = {
  aiScore: 94,
  aiTldr: "追踪索引的更新状态。",
  aiTransferNote: "可用于诊断观测过程。",
  matchedDirectionIds: ["replication"],
};

function reply(results: unknown[]) {
  return Response.json({
    choices: [
      { message: { content: JSON.stringify({ results, extra: true }) } },
    ],
    usage: { total_tokens: 43 },
  });
}

it.each(["json", ""])(
  "reads a fenced completion with language '%s' and provider metadata",
  async (language) => {
    vi.stubEnv("AI_API_KEY", "mock");
    const json = JSON.stringify({ results: [{ ...score, index: 0 }] });
    const content = "  ```" + language + "\n" + json + "\n```  ";
    vi.stubGlobal("fetch", async () =>
      Response.json({
        id: "completion",
        choices: [
          { message: { role: "assistant", content }, finish_reason: "stop" },
        ],
      }),
    );
    const { items, stats } = await scoreCandidates(
      [paper],
      [direction],
      undefined,
    );
    expect(stats).toMatchObject({ llmScored: 1, failedBatches: 0 });
    expect(items[0].score).toEqual(score);
  },
);

it("keeps usable assessments in three-paper batches when one row is malformed", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  const summary = "索引的更新状态".repeat(10);
  const results = [
    {
      ...score,
      index: 0,
      aiTldr: "  " + summary + "  ",
      aiTransferNote: "长".repeat(140),
      matchedDirectionIds: ["unknown", "replication", "replication"],
      extra: true,
      dimensions: {
        taskFit: 45,
        methodEvidence: 31,
        verifiableTransfer: -1,
        evidence: "A operator‐assessment...",
        confidence: 0.8,
      },
    },
    { ...score, index: 1, aiTldr: null },
    { ...score, index: 2, matchedDirectionIds: ["unknown"] },
    {
      ...score,
      index: 3,
      aiTransferNote: "长".repeat(61),
    },
  ];
  vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const prompt = JSON.parse(body.messages[1].content) as {
      candidates: Array<{ title: string }>;
    };
    const batchResults = prompt.candidates.map((candidate, localIndex) => {
      const rowIndex = Number(candidate.title.split(" ").pop());
      return { ...results[rowIndex]!, index: localIndex };
    });
    return reply(batchResults);
  });
  const rows = Array.from({ length: 4 }, (_, index) => ({
    ...paper,
    title: `Information Retrieval ${index}`,
    abstract: index === 3 ? "" : "A operator-assessment",
  }));
  const { items, stats } = await scoreCandidates(rows, [direction], undefined);
  expect(stats).toMatchObject({ llmScored: 3, failedBatches: 0, tokens: 86 });
  expect(items[0].score).toEqual({
    aiScore: 71,
    aiTldr: summary,
    aiTransferNote: "长".repeat(100),
    matchedDirectionIds: ["replication"],
  });
  const offline = await scoreCandidates(
    [rows[1]],
    [direction],
    undefined,
    false,
  );
  expect(items[1].score).toEqual({ ...offline.items[0].score, aiScore: 60 });
  expect(items[2].score).toMatchObject({
    matchedDirectionIds: [],
    aiScore: 29,
  });
  expect(items[3].score).toMatchObject({
    aiScore: 49,
    aiTransferNote: "长".repeat(61),
    matchedDirectionIds: ["replication"],
  });
});

it.each(["network", "json"])(
  "retries a transient %s failure once for a three-paper batch",
  async (failure) => {
    vi.stubEnv("AI_API_KEY", "mock");
    const rows = Array.from({ length: 3 }, (_, index) => ({
      ...paper,
      title: `Information Retrieval ${index}`,
      abstract: "A operator assessment",
    }));
    let calls = 0;
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      calls++;
      if (calls === 1) {
        if (failure === "network") throw new Error("offline");
        return Response.json({ choices: [{ message: { content: "{" } }] });
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      const prompt = JSON.parse(body.messages[1].content) as {
        candidates: unknown[];
      };
      return reply(
        prompt.candidates.map((_candidate, index) => ({
          ...score,
          index,
          dimensions: {
            taskFit: 30,
            methodEvidence: 25,
            verifiableTransfer: 10,
          },
        })),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const { items, stats } = await scoreCandidates(
      rows,
      [direction],
      undefined,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(stats).toMatchObject({ llmScored: 3, failedBatches: 0 });
    expect(items.map((item) => item.score.aiScore)).toEqual([65, 65, 65]);
  },
);

it("rounds float and numeric-string dimension scores instead of rejecting them", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const prompt = JSON.parse(body.messages[1].content) as {
      candidates: unknown[];
    };
    return reply(
      prompt.candidates.map((_candidate, index) => ({
        ...score,
        index,
        matchedDirectionIds: ["replication"],
        dimensions: {
          taskFit: index === 0 ? 28.5 : "34.6",
          methodEvidence: index === 0 ? "31.6" : 35,
          verifiableTransfer: index === 0 ? "10" : 19.4,
        },
      })),
    );
  });
  const rows = [
    {
      ...paper,
      title: "Information Retrieval Float",
      abstract: "A operator assessment",
    },
    {
      ...paper,
      title: "Information Retrieval String",
      abstract: "A operator assessment",
    },
  ];
  const { items, stats } = await scoreCandidates(rows, [direction], undefined);
  expect(stats).toMatchObject({ llmScored: 2, failedBatches: 0 });
  expect(items.map((item) => item.score.aiScore)).toEqual([71, 89]);
});

it("caps un-scored heuristic fallbacks at 60 when the LLM model is active", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubGlobal("fetch", async () =>
    reply([
      {
        index: 0,
        aiScore: 95,
        aiTldr: "追踪索引更新状态。",
        aiTransferNote: "用查询记录检验预测准确率。",
        matchedDirectionIds: ["replication"],
      },
      { index: 1, aiScore: null },
    ]),
  );
  const rows = [
    { ...paper, title: "Information Retrieval Accepted" },
    { ...paper, title: "Information Retrieval Fallback" },
  ];
  const offline = await scoreCandidates(
    [rows[1]!],
    [direction],
    undefined,
    false,
  );
  expect(offline.items[0]!.score.aiScore).toBeGreaterThan(60);
  const { items, stats } = await scoreCandidates(rows, [direction], undefined);
  expect(stats).toMatchObject({ llmScored: 1, failedBatches: 0 });
  expect(items[0]!.score.aiScore).toBeGreaterThanOrEqual(65);
  expect(items[1]!.score).toEqual({ ...offline.items[0]!.score, aiScore: 60 });
});

it("counts only the first usable score per paper in an incomplete, unordered response", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubGlobal("fetch", async () =>
    reply([
      { ...score, index: 2 },
      { ...score, index: 1, aiScore: null },
      {
        ...score,
        index: "1",
        aiScore: undefined,
        dimensions: {
          taskFit: "30",
          methodEvidence: 31,
          verifiableTransfer: 15,
        },
      },
      { ...score, index: 1 },
    ]),
  );
  const { items, stats } = await scoreCandidates(
    [paper, paper],
    [direction],
    undefined,
  );
  expect(stats).toMatchObject({ llmScored: 1, failedBatches: 0 });
  expect(items[0].score.aiTldr).not.toBe(score.aiTldr);
  expect(items[1].score).toEqual({ ...score, aiScore: 76 });
});

it("batches profile and rubric with the fast model and falls back for unusable assessments", async () => {
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "mock-key");
  vi.stubEnv("AI_BASE_URL", "https://model.example.org/v1/");
  vi.stubEnv("AI_MODEL_FAST", "fast");
  vi.stubEnv("AI_MODEL_STRONG", "strong");
  expect(getAiConfig()).toMatchObject({
    apiKey: "mock-key",
    fastModel: "fast",
    strongModel: "strong",
  });
  const mock = vi.fn();
  vi.stubGlobal("fetch", mock);
  mock.mockResolvedValueOnce(
    reply([
      { index: 1, ...score, aiScore: 80 },
      { index: 0, ...score },
    ]),
  );
  const profile = { ...repository().profile()!, markdown: "长期观测过程" };
  const result = await scoreCandidates(
    [paper, noise, { ...paper, title: "Second" }],
    [direction],
    profile,
  );
  expect(result.items.map((i) => i.score.aiScore)).toEqual([94, 80]);
  expect(result.stats.tokens).toBe(43);
  const [url, options] = mock.mock.calls[0];
  expect(url).toBe("https://model.example.org/v1/chat/completions");
  expect(JSON.parse(options.body).model).toBe("fast");
  expect(options.body).toContain(profile.markdown);
  expect(options.body).toContain(direction.rubricPrompt);
  expect(options.body).not.toContain("MARKETING");
  for (const invalid of [
    { aiScore: null },
    {
      dimensions: {
        taskFit: 20,
        methodEvidence: null,
        verifiableTransfer: 10,
      },
    },
    { aiTldr: "论文关注信息检索。" },
    { aiTransferNote: "长".repeat(141) },
    { aiScore: 88.11 },
    { matchedDirectionIds: null },
    { aiTldr: "结果 2.333 和 1.32。" },
  ]) {
    mock.mockResolvedValueOnce(reply([{ ...score, index: 0, ...invalid }]));
    const fallback = await scoreCandidates([paper], [direction], profile);
    expect(fallback.stats.failedBatches).toBe(1);
    expect(fallback.items[0].score.aiScore).not.toBe(94);
  }
});

it("scores sequential three-paper batches and encodes punchy story cards", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  const pending: Array<{
    prompt: { candidates: Array<{ title: string }> };
  }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetch = vi.fn(
    async (_input: string | URL | Request, init?: RequestInit) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const body = JSON.parse(String(init?.body ?? "{}"));
      const prompt = JSON.parse(body.messages[1].content) as {
        candidates: Array<{ title: string }>;
      };
      pending.push({ prompt });
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight--;
      const batchIndex = pending.length - 1;
      const story = {
        headlineZh: `信息检索揭示索引状态变化规律${"甲乙丙"[batchIndex]}`,
        methodZh: "用查询序列建模文档索引状态并校正猜测",
        findingZh: "实验显示索引状态可预测后续检索表现",
        transferZh:
          batchIndex === 0
            ? "可用于诊断观测过程并验证预测准确率"
            : "与当前研究无直接关联",
      };
      return reply(
        prompt.candidates.map((_candidate, index) => ({
          index,
          headlineZh: story.headlineZh,
          methodZh: story.methodZh,
          findingZh: story.findingZh,
          transferZh: story.transferZh,
          matchedDirectionIds: ["replication"],
          dimensions: {
            taskFit: 30,
            methodEvidence: 25,
            verifiableTransfer: 10,
            evidence: "A operator assessment",
          },
          aiScore: 65,
        })),
      );
    },
  );
  vi.stubGlobal("fetch", fetch);
  const rows = Array.from({ length: 8 }, (_, index) => ({
    ...paper,
    title: `Information Retrieval ${index}`,
    abstract: "A operator assessment with evidence",
  }));
  const { items, stats } = await scoreCandidates(rows, [direction], undefined);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(maxInFlight).toBe(1);
  expect(pending.map((batch) => batch.prompt.candidates.length)).toEqual([
    3, 3, 2,
  ]);
  expect(stats).toMatchObject({ llmScored: 8, failedBatches: 0, tokens: 129 });
  expect(pending[0]!.prompt.candidates[0]!.title).toBe("Information Retrieval 0");
  expect(pending[1]!.prompt.candidates[0]!.title).toBe("Information Retrieval 3");
  expect(pending[2]!.prompt.candidates[0]!.title).toBe("Information Retrieval 6");
  for (let index = 0; index < 8; index++) {
    const batchIndex = Math.floor(index / 3);
    const story = {
      headlineZh: `信息检索揭示索引状态变化规律${"甲乙丙"[batchIndex]}`,
      methodZh: "用查询序列建模文档索引状态并校正猜测",
      findingZh: "实验显示索引状态可预测后续检索表现",
      transferZh:
        batchIndex === 0
          ? "可用于诊断观测过程并验证预测准确率"
          : "与当前研究无直接关联",
    };
    expect(items[index]!.score).toEqual({
      aiScore: 65,
      aiTldr: `${story.headlineZh}\n做法：${story.methodZh}\n发现：${story.findingZh}`,
      aiTransferNote: batchIndex === 0 ? story.transferZh : "",
      matchedDirectionIds: ["replication"],
    });
  }
  const body = JSON.parse(String(fetch.mock.calls[0]![1]?.body));
  expect(body.messages[0].content).toContain("headlineZh");
  expect(body.messages[0].content).toContain("14–36");
  expect(body.messages[0].content).toContain("与当前研究无直接关联");
});

it("accepts practical DeepSeek story cards and keeps direction and abstract score caps", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  const evidence = "摘要指出实验比较了两种检索顺序";
  const results = [
    {
      index: 0,
      headlineZh: "AI 检索先做还是后做？顺序影响排序效果",
      methodZh: "比较 GPT-4.5 辅助下两种检索顺序的查询召回率与排序精度",
      findingZh: "实验组查询召回率提升 0.05 且排序精度差异有限",
      transferZh: "比较不同设置下的误差，区分即时增益与长期效果",
      matchedDirectionIds: ["replication"],
      dimensions: {
        taskFit: 35,
        methodEvidence: 32,
        verifiableTransfer: 18,
        evidence,
      },
    },
    {
      index: 1,
      headlineZh: "GPT-4.5 检索提升查询召回率 0.05",
      methodZh: "随机对照实验比较不同检索顺序下的检索效果",
      findingZh: "实验组查询召回率提升 0.05。排序精度无显著差异。",
      transferZh: "与当前研究无直接关联",
      matchedDirectionIds: ["replication"],
      dimensions: {
        taskFit: 35,
        methodEvidence: 32,
        verifiableTransfer: 18,
        evidence: "作者在摘要中报告了即时表现提升",
      },
    },
    {
      index: 2,
      headlineZh: "缺少摘要的方法类比",
      methodZh: "基于已有方法开展分析",
      findingZh: "题摘缺少摘要证据",
      transferZh: "与当前研究无直接关联",
      matchedDirectionIds: ["replication"],
      dimensions: {
        taskFit: 35,
        methodEvidence: 32,
        verifiableTransfer: 18,
        evidence,
      },
    },
    {
      index: 3,
      headlineZh: "空方向仍受低分上限约束",
      methodZh: "基于已有方法开展分析",
      findingZh: "题摘缺少可匹配方向",
      transferZh: "与当前研究无直接关联",
      matchedDirectionIds: [],
      dimensions: {
        taskFit: 40,
        methodEvidence: 35,
        verifiableTransfer: 20,
        evidence,
      },
    },
  ];
  let call = 0;
  vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const prompt = JSON.parse(body.messages[1].content) as {
      candidates: unknown[];
    };
    const start = call === 0 ? 0 : 3;
    call++;
    return reply(
      prompt.candidates.map((_candidate, localIndex) => ({
        ...results[start + localIndex]!,
        index: localIndex,
      })),
    );
  });
  const rows = [
    {
      ...paper,
      title: "Information Retrieval A",
      abstract: "A operator assessment",
    },
    {
      ...paper,
      title: "Information Retrieval B",
      abstract: "A operator assessment",
    },
    { ...paper, title: "Information Retrieval C", abstract: "" },
    {
      ...paper,
      title: "Information Retrieval D",
      abstract: "A operator assessment",
    },
  ];
  const { items, stats } = await scoreCandidates(rows, [direction], undefined);
  expect(stats).toMatchObject({ llmScored: 4, failedBatches: 0 });
  expect(items.map((item) => item.score.aiScore)).toEqual([85, 85, 49, 29]);
  expect(items[0]!.score.aiTldr).toContain(
    "AI 检索先做还是后做？顺序影响排序效果",
  );
  expect(items[1]!.score.aiTldr).toContain(
    "实验组查询召回率提升 0.05。排序精度无显著差异。",
  );
  expect(items[2]!.score.aiScore).toBeLessThanOrEqual(49);
  expect(items[3]!.score.matchedDirectionIds).toEqual([]);
  expect(items[3]!.score.aiScore).toBeLessThanOrEqual(29);
});

it("keeps legacy aiTldr and aiTransferNote responses compatible", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubGlobal("fetch", async () =>
    reply([
      {
        ...score,
        index: 0,
        aiScore: 91,
        dimensions: undefined,
      },
    ]),
  );
  const { items, stats } = await scoreCandidates(
    [paper],
    [direction],
    undefined,
  );
  expect(stats).toMatchObject({ llmScored: 1, failedBatches: 0 });
  expect(items[0].score).toEqual({
    aiScore: 91,
    aiTldr: score.aiTldr,
    aiTransferNote: score.aiTransferNote,
    matchedDirectionIds: ["replication"],
  });
});

it("rejects boilerplate story rows without failing valid siblings", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubGlobal("fetch", async () =>
    reply([
      {
        index: 0,
        headlineZh: "信息检索揭示索引状态变化规律",
        methodZh: "用查询序列建模文档索引状态",
        findingZh: "实验显示索引状态可预测后续检索",
        transferZh: "与当前研究无直接关联",
        matchedDirectionIds: ["replication"],
        dimensions: {
          taskFit: 30,
          methodEvidence: 25,
          verifiableTransfer: 10,
          evidence: "Information Retrieval",
        },
      },
      {
        index: 1,
        headlineZh: "论文关注信息检索。",
        methodZh: "用查询序列建模文档索引状态",
        findingZh: "实验显示索引状态可预测后续检索",
        transferZh: "与当前研究无直接关联",
        matchedDirectionIds: ["replication"],
        dimensions: {
          taskFit: 30,
          methodEvidence: 25,
          verifiableTransfer: 10,
          evidence: "Information Retrieval",
        },
      },
    ]),
  );
  const rows = [
    { ...paper, title: "Information Retrieval A" },
    { ...paper, title: "Information Retrieval B" },
  ];
  const { items, stats } = await scoreCandidates(
    rows,
    [direction],
    undefined,
  );
  expect(stats).toMatchObject({ llmScored: 1, failedBatches: 0 });
  expect(items[0].score.aiTldr).toBe(
    "信息检索揭示索引状态变化规律\n做法：用查询序列建模文档索引状态\n发现：实验显示索引状态可预测后续检索",
  );
  expect(items[1].score).toEqual({
    ...(await scoreCandidates([rows[1]!], [direction], undefined, false))
      .items[0]!.score,
    aiScore: 60,
  });
});

it("sanitizes story text and rejects empty, boilerplate or non-Chinese cards", async () => {
  vi.stubEnv("AI_API_KEY", "mock");
  const headlineLead = "信息检索揭示索引状态变化规律";
  const longHeadline = headlineLead + "，" + "后续验证需要比较不同语种和不同长度的检索查询".repeat(3);
  const valid = {
    headlineZh: `${longHeadline}\n续行？`,
    methodZh: "第一行\n第二行？",
    findingZh: "GPT-4.5 组提升 0.05。排序精度无显著差异。",
    transferZh: "可用于诊断观测过程。",
    matchedDirectionIds: ["replication"],
    dimensions: {
      taskFit: 30,
      methodEvidence: 25,
      verifiableTransfer: 10,
    },
  };
  const results = [
    { ...valid, index: 0 },
    { ...valid, index: 1, headlineZh: "   " },
    { ...valid, index: 2, headlineZh: "English only headline" },
    { ...valid, index: 3, methodZh: "论文关注信息检索。" },
  ];
  let call = 0;
  vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const prompt = JSON.parse(body.messages[1].content) as {
      candidates: unknown[];
    };
    const start = call === 0 ? 0 : 3;
    call++;
    return reply(
      prompt.candidates.map((_candidate, localIndex) => ({
        ...results[start + localIndex]!,
        index: localIndex,
      })),
    );
  });
  const rows = Array.from({ length: 4 }, (_, index) => ({
    ...paper,
    title: `Information Retrieval ${index}`,
    abstract: "A operator assessment",
  }));
  const { items, stats } = await scoreCandidates(rows, [direction], undefined);
  expect(stats).toMatchObject({ llmScored: 1, failedBatches: 1 });
  const [headline, method, finding] = items[0]!.score.aiTldr.split("\n");
  expect(headline).toBe(headlineLead + "…");
  expect(method).toBe("做法：第一行 第二行？");
  expect(finding).toBe("发现：GPT-4.5 组提升 0.05。排序精度无显著差异。");
  expect(items[0]!.score.aiTransferNote).toBe("可用于诊断观测过程。");
  for (const index of [1, 2, 3]) {
    expect(items[index]!.score).toEqual({
      ...(
        await scoreCandidates([rows[index]!], [direction], undefined, false)
      ).items[0]!.score,
      aiScore: 60,
    });
  }
});

it("audits dedupe and coarse drops, preserves triage on refresh, saves and downloads only once", async () => {
  const repo = repository();
  const result = await sync(
    post({ candidates: [paper, noise, paper], useLlm: false }),
  );
  expect(await result.json()).toMatchObject({
    fetched: 3,
    scanned: 3,
    keptMedium: 1,
    filtered: 1,
    inserted: 1,
    updated: 0,
    job: { status: "succeeded", payload: { duplicates: 1 } },
  });
  expect(repo.listPapers()).toHaveLength(0);
  const [{ id }] = repo.listRadar();
  expect((await act(id, "unknown")).status).toBe(400);
  expect((await act("missing", "dismiss")).status).toBe(404);
  await act(id, "snooze");
  const update = await sync(
    post({ candidates: [{ ...paper, citationCount: 25 }], useLlm: false }),
  );
  expect(await update.json()).toMatchObject({ inserted: 0, updated: 1 });
  expect(repo.listRadar()).toMatchObject([
    { id, triageStatus: "snoozed", citationCount: 25 },
  ]);
  await act(id, "restore");
  const saved = await (await act(id, "save")).json();
  expect(saved).toMatchObject({
    ok: true,
    paper: { id: saved.undoPaperId, pdfStatus: "none" },
  });
  expect(await (await act(id, "save")).json()).toMatchObject({
    paper: { id: saved.paper.id },
  });
  const fetch = vi.fn(async () => new Response(new Uint8Array(fixturePdf(paper.title + "\nLiu"))));
  vi.stubGlobal("fetch", fetch);
  const concurrent = await Promise.all([
    act(id, "save_and_queue_pdf"),
    act(id, "save_and_queue_pdf"),
  ]);
  for (const response of [...concurrent, await act(id, "save_and_queue_pdf")]) {
    expect(await response.json()).toMatchObject({
      ok: true,
      item: { id },
      paper: { id: saved.paper.id, pdfStatus: "ready" },
    });
  }
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    paper.oaPdfUrl,
    expect.any(Object),
  );
  expect(repo.getRadar(id)?.triageStatus).toBe("saved");
  expect(repo.listPapers()).toMatchObject([
    {
      radarItemId: id,
      oaPdfUrl: paper.oaPdfUrl,
      authors: paper.authors,
      pdfStatus: "ready",
      metadata: { aiScore: expect.any(Number) },
    },
  ]);
  const logs = await (await jobs()).json();
  expect(logs).toHaveLength(3);
  expect(logs).toContainEqual(
    expect.objectContaining({ kind: "download", status: "succeeded" }),
  );
});

it("undo never removes a pre-existing or edited paper", async () => {
  const repo = repository();
  const prior = { ...paper, uniqueKey: "title:prior" };
  const added = { ...paper, uniqueKey: "title:added" };
  repo.addPaper(
    paperInput.parse({
      uniqueKey: prior.uniqueKey,
      title: prior.title,
      authors: [],
      externalUrl: prior.externalUrl,
      metadata: { custom: true },
    }),
  );
  await sync(post({ candidates: [prior, added], useLlm: false }));
  const find = (key: string) =>
    repo.listRadar().find((r) => r.uniqueKey === key)!.id;
  expect(
    await (await act(find(prior.uniqueKey), "save")).json(),
  ).not.toHaveProperty("undoPaperId");
  expect(
    repo.listPapers().find((p) => p.uniqueKey === prior.uniqueKey),
  ).toMatchObject({ metadata: { custom: true, radarPdfCandidate: true }, oaPdfUrl: null });
  const id = find(added.uniqueKey);
  const { undoPaperId } = await (await act(id, "save")).json();
  repo.updatePaper(undoPaperId, { readStatus: "reading" });
  expect((await act(id, "restore", undoPaperId)).status).toBe(404);
  expect(repo.getPaper(undoPaperId)?.readStatus).toBe("reading");
});

it("rejects invalid manual input and rolls back an entire batch on a broken reference", async () => {
  const broken = { ...paper, uniqueKey: "title:orphan" };
  expect(
    (await sync(post({ candidates: [{ ...broken, aiScore: 100 }] }))).status,
  ).toBe(400);
  expect(
    (
      await sync(
        post({
          candidates: [
            broken,
            { ...paper, uniqueKey: "title:bad", venueId: "missing" },
          ],
          useLlm: false,
        }),
      )
    ).status,
  ).toBe(409);
  expect(
    repository()
      .listRadar()
      .some((p) => p.uniqueKey === broken.uniqueKey),
  ).toBe(false);
  expect(await (await jobs()).json()).toContainEqual(
    expect.objectContaining({ status: "failed" }),
  );
});

it("fetches enabled sources with a per-source limit and audits partial failures", async () => {
  const repo = repository();
  const makeVenue = (abbr: string, enabled = true) =>
    repo.addVenue(
      venueInput.parse({
        abbr,
        fullName: abbr,
        kind: "conference",
        connectorType: "dblp",
        connectorConfig: { abbr },
        enabled,
      }),
    );
  vi.stubGlobal("fetch",async()=>{throw new Error("offline")});
  const good = makeVenue("A");
  const bad = makeVenue("B");
  makeVenue("C", false);
  const fetchCandidates = vi
    .fn()
    .mockResolvedValueOnce([{ ...paper, uniqueKey: "title:connector" }])
    .mockRejectedValueOnce(new Error("unavailable"));
  const result = await runRadarSync(
    { year: 2026, limit: 1, useLlm: false },
    {
      getConnector: () => ({
        type: "dblp",
        validate: vi.fn(),
        fetchCandidates,
      }),
    },
  );
  expect(fetchCandidates).toHaveBeenCalledTimes(2);
  expect(fetchCandidates).toHaveBeenCalledWith({
    year: 2026,
    limit: 1,
    config: { abbr: "A" },
    signal: expect.any(AbortSignal),
  });
  expect(result.job.payload.failedVenueIds).toEqual([bad.id]);
  expect(result.failedVenues).toEqual([
    { id: bad.id, abbr: "B", reason: "unavailable" },
  ]);
  expect(result.job.payload.failedVenues).toEqual(result.failedVenues);
  expect(
    repo.listRadar().find((row) => row.uniqueKey === "title:connector")
      ?.venueId,
  ).toBe(good.id);
});

it.each([
  "Editorial Board",
  "Front Matter",
  "Table of Contents",
  "Erratum",
  "Corrigendum",
  "Author Index",
  "Call for Papers",
  "Reviewer List",
])("rejects %s even with a matching abstract", (title) => {
  expect(coarseFilter({ ...paper, title }, [direction])).toBeNull();
});

it.each(["network", "json", "empty"])(
  "isolates a middle batch %s failure and scores later candidates",
  async (failure) => {
    vi.stubEnv("AI_API_KEY", "mock");
    const rows = Array.from({ length: 12 }, (_, index) => ({
      ...paper,
      title: `Information Retrieval ${index}`,
      abstract: "operator assessment " + "a".repeat(2500),
    }));
    const fetch = vi.fn(
      async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const prompt = JSON.parse(body.messages[1].content) as {
          candidates: Array<{ title: string }>;
        };
        const first = Number(prompt.candidates[0]!.title.split(" ").pop());
        const batch = Math.floor(first / 3);
        if (batch === 1 && failure === "network") {
          throw new Error("offline");
        }
        if (batch === 1 && failure === "json") {
          return Response.json({ choices: [{ message: { content: "{" } }] });
        }
        if (batch === 1 && failure === "empty") {
          return Response.json({
            choices: [
              { message: { content: JSON.stringify({ results: [] }) } },
            ],
          });
        }
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  results: prompt.candidates.map((_candidate, index) => ({
                    index,
                    aiScore: 95,
                    aiTldr: "追踪索引更新状态。",
                    aiTransferNote: "用查询记录检验预测准确率。",
                    matchedDirectionIds: ["replication"],
                    dimensions: {
                      taskFit: 40,
                      methodEvidence: 33,
                      verifiableTransfer: 19,
                      evidence: "operator assessment",
                    },
                  })),
                }),
              },
            },
          ],
        });
      },
    );
    vi.stubGlobal("fetch", fetch);
    const { items, stats } = await scoreCandidates(
      rows,
      [direction],
      undefined,
    );
    expect(fetch).toHaveBeenCalledTimes(failure === "empty" ? 4 : 5);
    for (const call of fetch.mock.calls) {
      const body = JSON.parse(String(call[1]?.body ?? "{}"));
      const prompt = JSON.parse(body.messages[1].content);
      expect(prompt.candidates.length).toBeLessThanOrEqual(3);
    }
    const prompt = JSON.parse(
      JSON.parse(String(fetch.mock.calls[0]![1]?.body)).messages[1].content,
    );
    expect(prompt.candidates[0].abstract).toHaveLength(2400);
    expect(stats).toMatchObject({ failedBatches: 1, llmScored: 9 });
    expect(items[3]!.score).toEqual({
      ...(await scoreCandidates([rows[3]!], [direction], undefined, false))
        .items[0]!.score,
      aiScore: 60,
    });
    expect(items[0]!.score.aiScore).toBe(92);
    expect(items[11]!.score.aiScore).toBe(92);
  },
);

it("returns a failed download or a closed paper ready for manual upload without creating fake jobs", async () => {
  const repo = repository();
  const closed = { ...paper, uniqueKey: "title:closed", oaPdfUrl: undefined };
  const unavailable = { ...paper, uniqueKey: "title:unavailable" };
  await runRadarSync({ candidates: [closed, unavailable], useLlm: false });
  const fetch = vi.fn(async () => new Response("Paywall", { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const find = (key: string) =>
    repo.listRadar().find((r) => r.uniqueKey === key)!.id;
  const failed = await (
    await act(find(unavailable.uniqueKey), "save_and_queue_pdf")
  ).json();
  expect(failed).toMatchObject({ ok: true, paper: { pdfStatus: "failed" } });
  expect(repo.getPaper(failed.paper.id)?.pdfStatus).toBe("failed");
  const id = find(closed.uniqueKey);
  const saved = await (await act(id, "save")).json();
  expect(saved).toMatchObject({
    ok: true,
    item: { id },
    paper: { pdfStatus: "none", id: expect.any(String) },
  });
  expect(await (await act(id, "save_and_queue_pdf")).json()).toMatchObject({
    paper: { id: saved.paper.id, pdfStatus: "none" },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const form = new FormData();
  form.set("file", new File([pdf], "article.pdf", { type: "application/pdf" }));
  const response = await upload(
    new Request("http://localhost", { method: "POST", body: form }),
    { params: Promise.resolve({ id: saved.paper.id }) },
  );
  expect(await response.json()).toMatchObject({
    paper: { id: saved.paper.id, pdfStatus: "ready" },
  });
});

it("personalizes new feed ranking from saved and dismissed direction and venue history", async () => {
  const repo = repository();
  const positiveVenue = repo.addVenue(
    venueInput.parse({
      abbr: "PVEN",
      fullName: "Positive Venue",
      kind: "conference",
      connectorType: "custom_url",
      connectorConfig: { url: "https://example.org/pven" },
    }),
  );
  const negativeVenue = repo.addVenue(
    venueInput.parse({
      abbr: "NVEN",
      fullName: "Negative Venue",
      kind: "conference",
      connectorType: "custom_url",
      connectorConfig: { url: "https://example.org/nven" },
    }),
  );
  const addItem = (
    key: string,
    title: string,
    aiScore: number,
    matchedDirectionIds: string[],
    venueId: string | null = null,
  ) =>
    repo.addRadar(
      radarInput.parse({
        uniqueKey: `title:${key}`,
        title: `Personalization ${title}`,
        authors: [],
        externalUrl: `https://example.org/${key}`,
        abstract: "A operator assessment",
        publishedAt: "2026-01-01",
        aiScore,
        aiTldr: "追踪文档的索引状态。",
        aiTransferNote: "与当前研究无直接关联",
        matchedDirectionIds,
        venueId,
      }),
    );
  const savedSource = addItem(
    "ps-saved-source",
    "saved source",
    60,
    ["dir-liked"],
    positiveVenue.id,
  );
  const dismissedSource = addItem(
    "ps-dismissed-source",
    "dismissed source",
    60,
    ["dir-disliked"],
    negativeVenue.id,
  );
  expect((await act(savedSource.id, "save")).status).toBe(200);
  expect((await act(dismissedSource.id, "dismiss")).status).toBe(200);

  const liked = addItem(
    "ps-new-liked",
    "new liked",
    72,
    ["dir-liked"],
    positiveVenue.id,
  );
  const neutral = addItem(
    "ps-new-neutral",
    "new neutral",
    74,
    ["dir-neutral"],
  );
  const disliked = addItem(
    "ps-new-disliked",
    "new disliked",
    75,
    ["dir-disliked"],
  );
  const venueGood = addItem(
    "ps-new-venue-good",
    "new venue good",
    60,
    [],
    positiveVenue.id,
  );
  const venueBad = addItem(
    "ps-new-venue-bad",
    "new venue bad",
    60,
    [],
    negativeVenue.id,
  );

  const response = await getRadar(
    new Request("http://localhost/api/radar?q=Personalization"),
  );
  expect(response.status).toBe(200);
  const meta = JSON.parse(
    response.headers.get("x-folio-feed-meta") ?? "{}",
  ) as {
    savedCount?: number;
    dismissedCount?: number;
    personalized?: boolean;
  };
  expect(meta).toMatchObject({ personalized: true });
  expect(meta.savedCount).toBeGreaterThanOrEqual(2);
  expect(meta.dismissedCount).toBeGreaterThanOrEqual(1);

  const items = (await response.json()) as Array<{
    id: string;
    triageStatus: string;
  }>;
  const newIds = items
    .filter((item) => item.triageStatus === "new")
    .map((item) => item.id);
  expect(newIds).toEqual([
    liked.id,
    neutral.id,
    disliked.id,
    venueGood.id,
    venueBad.id,
  ]);
});

it("saves the linked arXiv PDF on a DOI-only match and downloads on that same paper", async () => {
  const repo = repository();
  const doi = "10.5555/doi-link-only";
  const fields = { title: "Radar download fixture", uniqueKey: "doi:" + doi, authors: [], doi };
  const paper = repo.addPaper(paperInput.parse({ ...fields, externalUrl: "https://doi.org/" + doi }));
  const item = repo.addRadar(radarInput.parse({ ...fields, externalUrl: "https://arxiv.org/abs/1706.03762v7" }));
  const saved = await (await act(item.id, "save")).json();
  expect(saved.paper.id).toBe(paper.id);
  const fetched = vi.fn(async () => new Response(new Uint8Array(fixturePdf(fields.title + "\narXiv:1706.03762v7 [cs.CL] 2 Aug 2023"))));
  vi.stubGlobal("fetch", fetched);
  const downloaded = await upload(post({}), { params: Promise.resolve({ id: paper.id }) });
  expect(downloaded.status).toBe(200);
  expect(fetched).toHaveBeenCalledExactlyOnceWith("https://arxiv.org/pdf/1706.03762v7.pdf", expect.any(Object));
  expect(repo.getPaper(paper.id)).toMatchObject({
    externalUrl: paper.externalUrl, oaPdfUrl: "https://arxiv.org/pdf/1706.03762v7.pdf",
    pdfStatus: "ready", radarItemId: item.id,
  });
});

it.each([
  ["address", "Alice Chen\nDepartment of Computing\nDOI: 10.5555/other", "PDF_DOI_MISMATCH"],
  ["numbered", "Alice Chen [1]\n[1] Northbridge Research, Boston, USA\nArticle DOI: 10.5555/other-work", "PDF_DOI_MISMATCH"],
  ["many", "Chen, A. [1,2] and R. Lee [3]\n[1] Arbor\nBoston, USA\n[2] Waveline\n[3] Quay\nArticle DOI:\n10.5555/other", "PDF_DOI_MISMATCH"],
  ["no-label", "Alice Chen\n[1] Northbridge, Boston, USA\nDOI: 10.5555/other", "PDF_DOI_MISMATCH"],
  ["unresolved", "Alice Chen [1]\n[2] Northbridge (2021)\nArticle DOI: 10.5555/other", "PDF_DOI_MISMATCH"],
  ["history", "Alice Chen [1]\n[1] Northbridge\nThis article was accepted in May 2025.\nArticle DOI: 10.5555/other", "PDF_DOI_MISMATCH"],
  ["history-doi", "Alice Chen [1]\n[1] Northbridge University, Boston, USA\nThis article was accepted on May 12, 2025.\nDOI: 10.5555/other-work", "PDF_DOI_MISMATCH"],
  ["cite-this", "Alice Chen [1]\n[1] Northbridge University, Boston, USA\nCite this article: https://doi.org/10.5555/other-work", "PDF_DOI_MISMATCH"],
  ["ambiguous", "Alice Chen\n[1] Northbridge, Boston (2021)\nArticle DOI: 10.5555/other", "PDF_DOI_MISMATCH"],
  ["address-name", "Bob Chen [1]\n[1] Northbridge\nAlice Chen, Boston, USA", "PDF_UNVERIFIED"],
  ["institution", "Bob Chen\nApplied Informatics Group", "PDF_UNVERIFIED"],
  ["other-name", "Angela Chen", "PDF_UNVERIFIED"],
] as const)("keeps the radar link provisional after a same-title rejection (%s)", async (tag, header, reason) => {
  const repo = repository();
  const doi = "10.5555/radar-byline-" + tag;
  const fields = { title: "Language Transfer and Neural Retrieval", doi, authors: ["Alice Chen"], uniqueKey: "doi:" + doi };
  const original = repo.addPaper(paperInput.parse({ ...fields, externalUrl: "https://doi.org/" + doi }));
  const item = repo.addRadar(radarInput.parse({ ...fields, externalUrl: "https://arxiv.org/abs/2401.32003" }));
  expect((await (await act(item.id, "save")).json()).paper.id).toBe(original.id);
  const bytes = fixturePdf([fields.title, header, "Abstract"].join("\n"));
  const fetched = vi.fn(async () => new Response(new Uint8Array(bytes)));
  vi.stubGlobal("fetch", fetched);
  const response = await upload(post({}), { params: Promise.resolve({ id: original.id }) });
  expect(response.status).toBe(400);
  expect(response.headers.get("X-OpenFOLIO-Reason")).toBe(reason);
  expect(fetched).toHaveBeenCalledOnce();
  expect(repo.getPaper(original.id)).toMatchObject({
    oaPdfUrl: null, externalUrl: original.externalUrl, pdfPath: null, parsedMdPath: null,
    pdfStatus: "failed", metadata: { pdfFailure: reason, radarPdfCandidate: true },
  });
});

it("does not attach a linked preprint to a paper with a conflicting arXiv ID", async () => {
  const repo = repository();
  const doi = "10.5555/doi-link-conflict";
  const fields = { title: "Conflicting identities", uniqueKey: "doi:" + doi, authors: [], doi };
  const paper = repo.addPaper(paperInput.parse({
    ...fields, arxivId: "2005.14165", externalUrl: "https://doi.org/" + doi,
  }));
  const item = repo.addRadar(radarInput.parse({ ...fields, externalUrl: "https://arxiv.org/abs/1706.03762v7" }));
  expect((await act(item.id, "save")).status).toBe(409);
  expect(repo.getPaper(paper.id)).toEqual(paper);
  expect(repo.getRadar(item.id)?.triageStatus).toBe("new");
});

it.each([
  ["self", { arxivId: "1706.03762", oaPdfUrl: "https://arxiv.org/pdf/1810.04805" }],
  ["doi", { externalUrl: "https://doi.org/10.5555/unrelated" }],
  ["key", { uniqueKey: "arxiv:1810.04805" }],
])("rejects conflicting identifiers on a new radar record (%s)", async (tag, extra) => {
  const repo = repository();
  const doi = "10.5555/radar-new-" + tag;
  const item = repo.addRadar(radarInput.parse({
    title: "Radar download fixture", uniqueKey: "doi:" + doi, authors: [], doi,
    externalUrl: "https://arxiv.org/abs/1706.03762", ...extra,
  }));
  expect((await act(item.id, "save")).status).toBe(409);
  expect(repo.getRadar(item.id)?.triageStatus).toBe("new");
  expect(repo.listPapers().some(p => p.doi === doi)).toBe(false);
});

it.each(["wrong-link", "wrong-title", "wrong-response", "has-pdf"])(
  "does not promote an unverified link to a DOI record (%s)", async tag => {
    const repo = repository();
    const doi = "10.5555/radar-" + tag;
    const title = "Attention Is All You Need";
    const fields = { title, doi, authors: [], uniqueKey: "doi:" + doi };
    const original = repo.addPaper(paperInput.parse({ ...fields, externalUrl: "https://doi.org/" + doi }));
    const ctx = { params: Promise.resolve({ id: original.id }) };
    if (tag === "has-pdf") {
      const form = new FormData();
      form.set("file", new File([new Uint8Array(fixturePdf(title))], "a.pdf"));
      expect((await upload(new Request("https://localhost", { method: "POST", body: form }), ctx)).status).toBe(200);
    }
    const before = repo.getPaper(original.id)!;
    const item = repo.addRadar(radarInput.parse({
      ...fields, title: tag === "wrong-title" ? "Other article about BERT" : title,
      externalUrl: tag === "wrong-response" ? "https://arxiv.org/abs/1706.03762" : "https://arxiv.org/abs/1810.04805",
      ...(tag === "has-pdf" && { oaPdfUrl: "https://arxiv.org/pdf/1810.04805" }),
    }));
    const saved = await act(item.id, "save");
    expect(saved.status).toBe(tag === "wrong-title" ? 409 : 200);
    if (tag === "wrong-title") expect(repo.getPaper(original.id)).toEqual(before);
    if (tag.startsWith("wrong") && tag !== "wrong-title") {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(fixturePdf("Other article about BERT")))));
      const rejected = await upload(post({}), ctx);
      expect(rejected.status).toBe(400);
      expect(rejected.headers.get("X-OpenFOLIO-Reason")).toBe("PDF_UNVERIFIED");
    }
    expect(repo.getPaper(original.id)).toMatchObject({
      oaPdfUrl: null, externalUrl: before.externalUrl, pdfPath: before.pdfPath, parsedMdPath: before.parsedMdPath,
    });
  },
);
