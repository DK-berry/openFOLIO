import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import {
  refreshDailyNews,
  NEWS_SOURCES,
  fetchNewsCandidates,
  finalizeNewsCandidates,
  distillNews,
  newsResponseV6,
} from "@/server/news";
import { POST as interact } from "@/app/api/news/[id]/interact/route";
import {
  GET as preferences,
  DELETE as reset,
} from "@/app/api/news/preferences/route";
import { GET as getNews } from "@/app/api/news/route";
import { GET as dates } from "@/app/api/news/dates/route";
import { newsPreferenceProfile } from "@/shared/v5";
import {
  GET as schedule,
  PUT as setSchedule,
} from "@/app/api/news/schedule/route";
import { runNewsTick } from "@/server/news/scheduler";
import { POST as translate } from "@/app/api/radar/[id]/translate/route";
import { POST as chat } from "@/app/api/steward/chat/route";
import {
  newsItems,
  newsInteractions,
  radarItems,
  papers,
  notes,
  highlights,
  paperMatrixRows,
  venueCoverage,
  jobs,
} from "@/server/db/schema";
import { venueInput, directionInput } from "@/shared";

let repo: database.Repository;
beforeEach(() => {
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-08-01T06:00:00+08:00"));
});
afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const rss = (
  titles: string[],
  host = "example.org",
  date = new Date().toISOString(),
) =>
  "<rss><channel>" +
  titles
    .map(
      (title) =>
        `<item><title>${title}</title><link>https://${host}/${encodeURIComponent(title)}</link><description>公告列出了测试环境，并公开了可复现的示例代码。</description><pubDate>${date}</pubDate></item>`,
    )
    .join("") +
  "</channel></rss>";

it("checks all configured feeds, keeping fresh, relevant news from both regions even with sparse results", async () => {
  const fetcher = vi.fn(async (url: string) => {
    const source = NEWS_SOURCES.find((s) => s.url === url)!;
    if (source.kind === "hn") return Response.json({ hits: [] });
    if (source.kind === "papers") return Response.json([]);
    if (source.kind === "reddit")
      return new Response(rss([]));
    if (source.name === "HuggingFace Blog")
      return new Response(rss(["发布多模态模型架构"], "huggingface.co/blog"));
    if (
      ["IT之家 AI", "InfoQ 中文", "Carbon Brief", "Ars Technica AI"].includes(
        source.name,
      )
    )
      return new Response(
        rss(["旅行指南" + source.key, "AI 芯片" + source.key]),
      );
    if (source.key === "qbitai")
      return new Response(
        rss(["AI 实验助理发布试用", "DeepSeek 更新模型权重", "GPU 运行框架移植完成", "OpenAI 发布语音工具", "机器学习会议公布会议议程"]),
      );
    return new Response(rss(["AI stale"], "old.org", "2026-07-01"));
  });
  vi.stubGlobal("fetch", fetcher);
  const { candidates, sourcesChecked, failedSources } =
    await fetchNewsCandidates();
  expect(new Set(sourcesChecked).size).toBe(NEWS_SOURCES.length);
  expect(fetcher).toHaveBeenCalledTimes(NEWS_SOURCES.length + 2);
  expect(failedSources).toEqual([]);
  const { items } = await distillNews(candidates);
  expect(items).toHaveLength(8);
  expect(items.some((i) => i.sourceName === "HuggingFace Blog")).toBe(true);
  expect(items.filter((i) => i.sourceName === "量子位")).toHaveLength(3);
  expect(items.every((i) => !i.headlineZh.match(/旅行|stale/))).toBe(true);
});

const request = (data: unknown, method = "POST") =>
  new Request("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const newsAt = async (day = database.shanghaiDay()) =>
  newsResponseV6.parse(
    await (
      await getNews(new Request("http://localhost/api/news?day=" + day))
    ).json(),
  );
const seedStory = (day = database.shanghaiDay()) =>
  repo.db
    .insert(newsItems)
    .values({
      day,
      category: "算力与芯片",
      headlineZh: "英伟达发布 GPU 芯片",
      summaryZh: "公开了面向数据中心的推理性能基准。",
      sourceName: "量子位",
      sourceUrl: "https://example.org/chip",
    })
    .returning()
    .get();

it("records all three actions, decays old signals, ranks preferences and resets cleanly", async () => {
  const item = seedStory();
  const candidate = (title: string) => ({
    id: title,
    sourceKey: title,
    title,
    snippet: "公告列出了测试环境，并公开了可复现的示例代码。",
    sourceName: "Hacker News",
    sourceUrl: "https://example.org/" + title,
    publishedAt: new Date().toISOString(),
  });
  const candidates = [candidate("A OpenAI 发布新一代推理模型"), candidate("B GPU 推理基准公布结果")];
  expect((await distillNews(candidates)).items[0].candidateId).toBe(
    "A OpenAI 发布新一代推理模型",
  );
  for (const [action, weight, keywordWeight] of [
    ["click", 1, 0.8],
    ["like", 3.5, 2.8],
    ["dismiss", 1.5, 1.3],
  ] as const) {
    const res = await interact(request({ action }), ctx(item.id));
    const { profile } = await res.json();
    expect(profile.topCategories[0].weight).toBeCloseTo(weight);
    expect(
      profile.topKeywords.find((k: { keyword: string }) => k.keyword === "GPU")
        .weight,
    ).toBeCloseTo(keywordWeight);
    expect((await newsAt()).items[0].userAction).toBe(action);
    expect(
      (await distillNews(candidates, { profile })).items[0].candidateId,
    ).toBe("B GPU 推理基准公布结果");
  }
  expect((await newsAt()).items[0].personalizedReason).toContain("算力与芯片");
  expect(
    (await interact(request({ action: "star" }), ctx(item.id))).status,
  ).toBe(400);
  expect(
    (await interact(request({ action: "like" }), ctx("missing"))).status,
  ).toBe(404);
  vi.setSystemTime(Date.now() + 31 * 86400000);
  const profile = newsPreferenceProfile.parse(
    await (await preferences()).json(),
  );
  expect(profile.totalInteractions).toBe(3);
  expect(profile.topCategories[0]).toMatchObject({
    clicks: 1,
    likes: 1,
    dismisses: 1,
  });
  expect(profile.topCategories[0].weight).toBeLessThan(1);
  expect((await (await reset()).json()).totalInteractions).toBe(0);
  expect(repo.db.select().from(newsInteractions).all()).toHaveLength(0);
});

it("merges batches by URL, keeping identity, interactions, NEW timing and read-only archive dates", async () => {
  seedStory("2026-07-30");
  let titles = ["OpenAI 公布语音模型", "DeepSeek 开放权重"];
  const fetcher = vi.fn(
    async (url: string) =>
      new Response(rss(url === NEWS_SOURCES[0].url ? titles : [])),
  );
  vi.stubGlobal("fetch", fetcher);
  const first = await refreshDailyNews(repo, { batchSlot: "06:00" });
  const original = first.items.find((i) => i.headlineZh === "OpenAI 公布语音模型")!;
  expect(original).toMatchObject({
    isNew: true,
    batchSlot: "06:00",
    firstSeenAt: new Date().toISOString(),
  });
  await interact(request({ action: "like" }), ctx(original.id));
  vi.setSystemTime(Date.now() + 6 * 3600000);
  titles = ["OpenAI 公布语音模型", "NeurIPS 公布会议议程", "算力中心安装新一代 GPU"];
  await refreshDailyNews(repo, { batchSlot: "12:00" });
  const current = await newsAt();
  expect(current.items).toHaveLength(3);
  expect(current.items.find((i) => i.id === original.id)).toMatchObject({
    firstSeenAt: original.firstSeenAt,
    batchSlot: "06:00",
    userAction: "like",
    isNew: false,
  });
  expect(current.items.find((i) => i.headlineZh === "NeurIPS 公布会议议程")).toMatchObject({
    isNew: true,
    batchSlot: "12:00",
  });
  expect(await (await dates()).json()).toEqual([
    { day: "2026-08-01", count: 3 },
    { day: "2026-07-30", count: 1 },
  ]);
  fetcher.mockClear();
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  expect((await newsAt("2026-07-30")).items).toHaveLength(1);
  expect((await newsAt("2026-07-31")).items).toHaveLength(0);
  expect(fetcher).not.toHaveBeenCalled();
});

it("persists Shanghai slots, enforces valid times and atomically claims each batch", async () => {
  const fetcher = vi.fn(async (url: string) =>
    NEWS_SOURCES.some((source) => source.kind === "papers" && source.url === url)
      ? Response.json([])
      : new Response(rss(["Gemini 发布推理基准结果"])),
  );
  vi.stubGlobal("fetch", fetcher);
  expect(await (await schedule()).json()).toMatchObject({
    enabled: true,
    slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
    timezone: "Asia/Shanghai",
    lastSlotRunAt: null,
    nextSlotAt: "2026-08-01T04:00:00.000Z",
  });
  await Promise.all([runNewsTick(repo), runNewsTick(repo)]);
  expect(fetcher).toHaveBeenCalledTimes(NEWS_SOURCES.length + 1);
  expect((await newsAt()).items[0].batchSlot).toBe("06:00");
  for (const slots of [[], ["24:00"], Array(9).fill("09:00")])
    expect((await setSchedule(request({ slots }, "PUT"))).status).toBe(400);
  await setSchedule(request({ slots: ["08:00", "06:00", "08:00"] }, "PUT"));
  expect(await (await schedule()).json()).toMatchObject({
    slots: ["06:00", "08:00"],
    lastSlotRunAt: new Date().toISOString(),
  });
  vi.setSystemTime(Date.now() + 2 * 3600000);
  await runNewsTick(repo);
  expect(fetcher).toHaveBeenCalledTimes(2 * (NEWS_SOURCES.length + 1));
  await setSchedule(request({ enabled: false }, "PUT"));
  vi.setSystemTime(Date.now() + 24 * 3600000);
  await runNewsTick(repo);
  expect(fetcher).toHaveBeenCalledTimes(2 * (NEWS_SOURCES.length + 1));
  expect((await (await schedule()).json()).nextSlotAt).toBeNull();
});

it("uses the reader for structured translation, never caching an offline placeholder", async () => {
  const row = repo.db
    .insert(radarItems)
    .values({
      uniqueKey: "item",
      title: "Paper",
      externalUrl: "https://example.org",
      abstract: "Background: A\nMethods: B",
    })
    .returning()
    .get();
  const run = async () => (await translate(request({}), ctx(row.id))).json();
  const translationZh = "背景：甲\n方法：乙";
  const fetcher = vi.fn(async () =>
    Response.json({ choices: [{ message: { content: translationZh } }] }),
  );
  vi.stubGlobal("fetch", fetcher);
  expect(await run()).toMatchObject({ mode: "offline", cached: false });
  expect(fetcher).not.toHaveBeenCalled();
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
  expect(await run()).toEqual({ translationZh, cached: false, mode: "llm" });
  vi.setSystemTime(Date.now() + 365 * 86400000);
  expect(await run()).toEqual({ translationZh, cached: true });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await translate(request({}), ctx("missing"))).status).toBe(404);
});

it("reports per-turn model overrides, scopes history and keeps the API key private", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("OPENAI_API_KEY", "mock-secret");
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [{ message: { role: "assistant", content: "这是本轮回答" } }],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const item = repo.db
    .insert(radarItems)
    .values({
      title: "Focused paper",
      uniqueKey: "focused",
      externalUrl: "https://example.org",
    })
    .returning()
    .get();
  const res = await chat(
    request({
      message: "说明这篇论文",
      provider: "openai",
      model: "gpt-4.1",
      focusedPaperId: item.id,
      conversationId: "paper-chat",
    }),
  );
  expect(res.status).toBe(200);
  const turn = await res.json();
  expect(turn).toMatchObject({
    modelInfo: {
      provider: "openai",
      model: "gpt-4.1",
      mode: "llm",
      label: "GPT-4.1",
    },
    toolTrace: [],
    assistantMessage: { conversationId: "paper-chat", content: "这是本轮回答" },
  });
  expect(JSON.stringify(turn)).not.toContain("mock-secret");
  const payload = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
  expect(payload.model).toBe("gpt-4.1");
  expect(payload.messages[0].content).toContain(item.title);
  expect(
    payload.tools.map((t: { function: { name: string } }) => t.function.name),
  ).toEqual(
    expect.arrayContaining([
      "search_library_deep",
      "compare_papers",
      "summarize_news_today",
      "check_venue_coverage",
      "backfill_venue",
    ]),
  );
  expect(
    (await chat(request({ message: "test", provider: "unknown" }))).status,
  ).toBe(400);
});

it("searches annotations and matrix text, compares papers, briefs news and enqueues only the named venue", async () => {
  const direction = repo.addDirection(
    directionInput.parse({ name: "Test", slug: "test" }),
  );
  const [a, b] = repo.db
    .insert(papers)
    .values(
      ["First", "Second"].map((title) => ({
        title,
        uniqueKey: title,
        externalUrl: "https://example.org",
        abstract: title + " abstract",
        directionIds: [direction.id],
      })),
    )
    .returning()
    .all();
  repo.db
    .insert(notes)
    .values({ paperId: a.id, title: "分析", markdown: "数据集甲" })
    .run();
  repo.db
    .insert(highlights)
    .values({
      paperId: a.id,
      page: 1,
      rects: [],
      color: "yellow",
      text: "数据集乙",
    })
    .run();
  repo.db
    .insert(paperMatrixRows)
    .values({ paperId: b.id, methodZh: "数据集丙", mode: "manual" })
    .run();
  const venues = ["M&D", "KDD"].map((abbr) =>
    repo.addVenue(
      venueInput.parse({
        abbr,
        fullName: abbr === "M&D" ? "Open Research Series 8" : "KDD",
        kind: "journal",
        connectorType: "openalex",
      }),
    ),
  );
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venues[1].id,
      status: "complete",
      yearsCovered: "2015-2026",
      totalScanned: 1,
    })
    .run();
  const item = seedStory();
  await interact(request({ action: "like" }), ctx(item.id));
  const ask = async (message: string, tool: string) => {
    const res = await chat(
      request({ message, provider: "gemini", model: "gemini-2.5-pro" }),
    );
    const turn = await res.json();
    expect(turn).toMatchObject({
      modelInfo: { provider: "gemini", mode: "offline" },
      toolTrace: [
        {
          tool,
          ok: true,
          labelZh: expect.any(String),
          summary: expect.any(String),
        },
      ],
    });
    if(tool==="check_venue_coverage"){
      expect(turn.toolTrace[0].summary).toBe("已覆盖 1/2 启用的刊会 · 部分 0 · 异常 0 · 待查 1");
      expect(turn.toolTrace[0].summary.length).toBeLessThanOrEqual(60);
    }
    if(tool==="compare_papers"){
      for(const label of ["① 原文证据","摘要","② 跨篇结合假说","【研究推测】","③ 最小可验证实验设计","对照组","指标"])
        expect(turn.assistantMessage.content).toContain(label);
    }
    return turn.toolCalls[0].toolResult.data;
  };
  const matches = await ask("深度搜索文献库 数据集", "search_library_deep");
  // The highlight has neither an attachment nor a verifiable page.
  expect(JSON.stringify(matches.items)).not.toContain("数据集乙");
  for (const term of ["数据集甲", "数据集丙"])
    expect(JSON.stringify(matches.items)).toContain(term);
  expect(
    (await ask("对比论文 " + a.id + "、" + b.id, "compare_papers")).items,
  ).toMatchObject([
    { title: "First", abstract: "First abstract" },
    { title: "Second", matrix: { methodZh: "数据集丙" } },
  ]);
  expect(
    (await ask("对比方向 " + direction.id, "compare_papers")).items,
  ).toHaveLength(2);
  expect(await ask("总结今天的 AI 新闻", "summarize_news_today")).toMatchObject(
    { items: [{ id: item.id }], profile: { totalInteractions: 1 } },
  );
  const coverage = await ask("查看来源覆盖情况", "check_venue_coverage");
  expect(coverage.summary).toMatchObject({
    totalVenues: 2,
    coveredVenues: 1,
    missingVenues: 1,
  });
  expect(coverage.items).toEqual(expect.arrayContaining([expect.objectContaining({status:"pending"}),expect.objectContaining({status:"complete",yearsCovered:"2015-2026"})]));
  await ask("回填 M&D", "backfill_venue");
  expect(
    repo.db
      .select()
      .from(jobs)
      .all()
      .map((row) => row.payload.input),
  ).toEqual([
    expect.objectContaining({ mode: "single_venue", venueIds: [venues[0].id] }),
  ]);
});

it("balances a one-sided model selection, passes preferences, and drops invented IDs", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("DEEPSEEK_API_KEY", "fixture");
  const profile = {
    totalInteractions: 1,
    topCategories: [
      {
        category: "模型与架构",
        weight: 2.5,
        likes: 1,
        clicks: 0,
        dismisses: 0,
      },
    ],
    topKeywords: [{ keyword: "GPT", weight: 2 }],
  };
  const candidates = NEWS_SOURCES.flatMap((source) =>
    [1, 2, 3].map((index) => {
      const id = source.key + "-" + index;
      return {
        id,
        title: "GPT 模型 " + id,
        snippet: "公告列出了测试环境，并公开了可复现的示例代码。",
        sourceKey: source.key,
        sourceName: source.name,
        sourceUrl: "https://example.org/" + id,
        publishedAt: new Date().toISOString(),
      };
    }),
  );
  const picks = candidates.filter((c) =>
    ["openai", "hacker-news", "techcrunch", "mit-tr"].includes(c.sourceKey),
  );
  const items = ["fake", ...picks.map((p) => p.id)].map((candidateId) => ({
    candidateId,
    headlineZh: "GPT 模型公布试用计划",
    category: "模型与架构",
  }));
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify({ items }) } }],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const result = await distillNews(candidates, { profile });
  expect(
    JSON.parse(
      JSON.parse(String(fetcher.mock.calls[0][1]?.body)).messages[1].content,
    ).profile,
  ).toEqual(profile);
  expect(result.mode).toBe("llm");
  expect(result.items).toHaveLength(10);
  expect(result.items.every((i) => i.candidateId !== "fake")).toBe(true);
  expect(
    result.items.filter((i) => /中文|之家|量子位|开源/.test(i.sourceName))
      .length,
  ).toBeGreaterThanOrEqual(2);
  for (const source of NEWS_SOURCES)
    expect(
      result.items.filter((i) => i.sourceName === source.name).length,
    ).toBeLessThanOrEqual(3);
});

it("keeps an older liked item visible when the next batch has ten other picks", async () => {
  const old = seedStory();
  await interact(request({ action: "like" }), ctx(old.id));
  let batch = "首批";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const source = NEWS_SOURCES.find((s) => s.url === url)!;
      if (source.kind === "hn") return Response.json({ hits: [] });
    if (source.kind === "papers") return Response.json([]);
      if (source.kind === "reddit")
        return new Response(rss([]));
      return new Response(rss(["AI " + batch + source.name]));
    }),
  );
  await refreshDailyNews(repo, { batchSlot: "06:00" });
  batch = "次批";
  vi.setSystemTime(Date.now() + 6 * 3600000);
  const { items } = await refreshDailyNews(repo, { batchSlot: "12:00" });
  expect(items).toHaveLength(10);
  expect(items.some((i) => i.id === old.id && i.userAction === "like")).toBe(
    true,
  );
  expect(items.some((i) => i.batchSlot === "12:00" && i.isNew)).toBe(true);
});

it("audits model-requested tools including an invalid comparison without enqueueing a job", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("GEMINI_API_KEY", "mock-secret");
  const calls = [
    ["check_venue_coverage", {}],
    ["compare_papers", { paperIds: ["one"] }],
    ["backfill_venue", { venue: "unknown" }],
  ].map(([name, args], index) => ({
    id: String(index),
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  }));
  const response = (content: string | null, tool_calls?: unknown[]) =>
    Response.json({
      choices: [{ message: { role: "assistant", content, tool_calls } }],
    });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response(null, calls))
    .mockResolvedValueOnce(response("请提供有效的论文和来源。"));
  vi.stubGlobal("fetch", fetcher);
  const turn = await (
    await chat(
      request({
        message: "检查来源和论文",
        provider: "gemini",
        model: "gemini-2.5-flash",
      }),
    )
  ).json();
  expect(turn.modelInfo.mode).toBe("llm");
  expect(turn.toolTrace).toMatchObject([
    { tool: "check_venue_coverage", ok: true },
    { tool: "compare_papers", ok: false },
    { tool: "backfill_venue", ok: false },
  ]);
  expect(turn.mutated).toBe(false);
  expect(repo.db.select().from(jobs).all()).toHaveLength(0);
  expect(
    JSON.parse(String(fetcher.mock.calls[1][1]?.body)).messages.filter(
      (m: { role: string }) => m.role === "tool",
    ),
  ).toHaveLength(3);
});

it("shows concrete DeepSeek labels and distinguishes failed and partial venue scans",async()=>{
 for(const status of ["complete","partial","failed"] as const){
 const venue=repo.addVenue(venueInput.parse({abbr:status,fullName:status,kind:"conference",connectorType:"openalex",connectorConfig:{sourceId:"S123"}}));
 repo.db.insert(venueCoverage).values({venueId:venue.id,status,totalScanned:1}).run();
 }
 const result=await(await chat(request({message:"查看来源覆盖情况",provider:"deepseek",model:"deepseek-chat"}))).json();
 expect(result.modelInfo.label).toBe("DeepSeek Chat");
 expect(result.toolTrace[0].summary).toBe("已覆盖 1/3 启用的刊会 · 部分 1 · 异常 1");
 expect(result.toolCalls[0].toolResult.data.counts).toMatchObject({complete:1,partial:1,failed:1});
});

it("prefers original event URLs, skips yesterday's CANN and permits real follow-ups",async()=>{
 repo.db.insert(newsItems).values({day:"2026-07-31",category:"算力与芯片",headlineZh:"华为 CANN 吸引两万名开发者",summaryZh:"开发者参加了华为的芯片开发培训计划。",sourceName:"量子位",sourceUrl:"https://example.org/old"}).run();
 const first=["OpenAI 发布 Skydive 智能体","DeepSeek V4.1 最新发布","2 万开发者参与 CANN 高校计划"];
 const second=["OpenAI 推出 Skydive 智能体","DeepSeek 1214 模型上线","DeepSeek V4.2 正式发布"];
  vi.stubGlobal("fetch",async(url:string)=>{
 const source=NEWS_SOURCES.find(s=>s.url===url)!;
 if(source.key==="qbitai")return new Response(rss(first));
 if(source.key==="openai")return new Response(rss(second.slice(0,1),"openai.com"));
 if(source.key==="techcrunch")return new Response(rss(second.slice(1),"deepseek.com"));
 if(source.kind==="reddit")return Response.json({data:{children:[]}});
 return new Response(rss([]));
 });
 const {candidates}=await fetchNewsCandidates();
 expect(candidates).toHaveLength(4);
 const result=await refreshDailyNews(repo);
 expect(result.items).toHaveLength(3);
 expect(result.items.filter(i=>i.headlineZh.includes("Skydive")).map(i=>new URL(i.sourceUrl).hostname)).toEqual(["openai.com"]);
 expect(result.items.every(i=>!i.headlineZh.includes("CANN"))).toBe(true);
 expect(result.items.filter(i=>i.headlineZh.includes("DeepSeek"))).toHaveLength(2);
 first.splice(0,3,"OpenAI Skydive 服务中断");
 expect((await refreshDailyNews(repo)).items).toHaveLength(4);
});
it("deduplicates distinct candidate headlines after LLM rewriting",async()=>{
 vi.stubEnv("FOLIO_DISABLE_LLM","0");
 vi.stubEnv("AI_API_KEY","mock");
 const candidates=["A new tool by OpenAI","Skydive AI early preview"].map((title,i)=>({title,id:String(i),sourceKey:String(i),sourceName:"News",snippet:"公告列出了测试环境，并公开了可复现的示例代码。",publishedAt:new Date().toISOString(),sourceUrl:i?"https://openai.com/skydive":"https://example.org/story"}));
 const items=candidates.map(c=>({candidateId:c.id,headlineZh:c.id==="0"?"OpenAI 推出 Skydive":"Skydive 由 OpenAI 发布"}));
 vi.stubGlobal("fetch",async()=>Response.json({choices:[{message:{content:JSON.stringify({items})}}]}));
 const result=await distillNews(candidates);
 expect(result.mode).toBe("llm");
 expect(result.items.map(i=>i.candidateId)).toEqual(["1"]);
});

it("links versionless DeepSeek reporting only to an unambiguous release",()=>{
 const stories=["DeepSeek 重磅更新，华为加速器参与训练，许愿式编程再进化","DeepSeek V4.1-Flash-1214 发布，强化长程复杂任务 CUA 能力","DeepSeek V4.2 发布"].map((title,i)=>({title,id:String(i),sourceKey:"source",snippet:"公告列出了测试环境，并公开了可复现的示例代码。",sourceName:i?"Carbon Brief":"Google News 中文 AI",sourceUrl:"https://example.org/"+i,publishedAt:new Date().toISOString()}));
 expect(finalizeNewsCandidates(stories.slice(0,2)).map(r=>r.id)).toEqual(["1"]);
 expect(finalizeNewsCandidates(stories.slice(1))).toHaveLength(2);
});

// These fixtures test parsing and publication with no wall-clock delays.
// The hostname queue is exercised separately with a virtual clock.
vi.mock("@/server/news/fetch", async (original) => {
  const transport = await original<typeof import("@/server/news/fetch")>();
  return { ...transport, createNewsFeedFetcher: transport.createFeedFetcher };
});
