import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as newsDates } from "@/app/api/news/dates/route";
import { POST as refreshRoute } from "@/app/api/news/refresh/route";
import * as database from "@/server/db";
import { newsItemsV6 } from "@/server/db/schema";
import {
  distillNews,
  NEWS_SOURCES,
  readNews,
  refreshDailyNews,
  type NewsCandidate,
} from "@/server/news";
import { recordInteraction } from "@/server/news/personalization";
import { getNewsSchedule, runNewsTick } from "@/server/news/scheduler";
import { getPatrolStatus, runPatrolTick } from "@/server/pipeline/scheduler";
import { readCache } from "@/server/social/cache";

const TODAY = "2026-12-18";
const YESTERDAY = "2026-12-17";
const START = new Date(TODAY + "T06:00:00+08:00");
const facts = "公告公布了测试方法和可以复核的结果。";
let repo: database.Repository;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
});

afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function story(title: string, snippet: string, id: string): NewsCandidate {
  return {
    id,
    title,
    snippet,
    sourceKey: id,
    sourceName: id,
    sourceUrl: "https://example.org/" + id,
    publishedAt: new Date().toISOString(),
  };
}

it("keeps factual AI reporting and drops ads, placeholders and empty summaries", async () => {
  const { items } = await distillNews(
    [
      story(
        "蔚来 ET5T 正式发布并公布售价",
        "新车升级了 AI 芯片和智能座舱。",
        "car",
      ),
      story(
        "Mistral 新动态：AI 动态",
        "今日发布了新的开源模型权重。",
        "placeholder",
      ),
      story("OpenAI 公布实时语音模型", "", "empty"),
      story(
        "全新手机上市并公开售价",
        "发布会提到 AI 功能与算力升级。",
        "phone",
      ),
      story(
        "OpenAI 发布实时语音模型",
        "开发者可用 API 接入语音。新版本支持连续对话，并大幅改进多语言实时识别和文本转录，覆盖多个地区及开发平台。",
        "model",
      ),
    ],
    { useLlm: false },
  );

  expect(items.map(({ candidateId }) => candidateId)).toEqual(["model"]);
  expect(items[0]).toMatchObject({
    summaryZh: "开发者可用 API 接入语音。",
    commentaryZh: "",
  });
});

it("shortens headlines at full words and summaries at complete sentence boundaries", async () => {
  const { items } = await distillNews(
    [
      story(
        "DeepSeek 开源推理引擎，支持高性能计算和异构部署以及实时语音模型推理，并为研究团队提供完整的性能复现指南",
        "开发者终于推出实时 API，现已开放语音接口供外部开发者使用并公开测试结果。开发团队会在公开会议分享详细方法和后续实验计划。",
        "long",
      ),
      story(
        "NVIDIA 发布新的数据中心开发套件",
        "主打 GPU 编程、高性能计算和",
        "broken",
      ),
      story(
        "Qwen updates AI inference runtimes for accelerated heterogeneous hardware",
        "The runtime supports accelerated batch inference. The release also publishes reproducible results across several devices.",
        "english",
      ),
    ],
    { useLlm: false },
  );
  expect(items.map((item) => item.candidateId)).toEqual(["long"]);
  expect(items.find((item) => item.candidateId === "long")).toMatchObject({
    headlineZh:
      "DeepSeek 开源推理引擎，支持高性能计算和异构部署以及实时语音模型推理",
    summaryZh:
      "开发者终于推出实时 API，现已开放语音接口供外部开发者使用并公开测试结果。",
  });

});

function feed(url: string, titles: [string, string][] = []) {
  const source = NEWS_SOURCES.find((source) => source.url === url);
  if (source?.kind === "hn") return Response.json({ hits: [] });
  if (source?.kind === "papers") return Response.json([]);
  const items =
    source?.key === "qbitai"
      ? titles
          .map(
            ([title, key]) =>
              `<item><title>${title}</title><link>https://example.org/${key}</link><description>${facts}</description><pubDate>${new Date().toISOString()}</pubDate></item>`,
          )
          .join("")
      : "";
  return new Response(`<rss><channel>${items}</channel></rss>`);
}

it("retries a failed Shanghai slot after backoff and completes an explicit empty fetch", async () => {
  let recovering = false;
  const fetcher = vi.fn(async (url: string) => {
    if (!recovering) throw new Error("fixture offline");
    return feed(url);
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(runNewsTick(repo)).rejects.toThrow(/未响应来源/);
  expect(getNewsSchedule(repo).lastSlotRunAt).toBeNull();
  expect(readCache(repo, `news:slot:${TODAY}:06:00`)).toMatchObject({
    lastError: expect.stringContaining("量子位"),
    retryAt: +START + 60_000,
  });
  expect(readNews(repo).failedSources).toHaveLength(NEWS_SOURCES.length);
  fetcher.mockClear();
  recovering = true;
  await runNewsTick(repo);
  expect(fetcher).not.toHaveBeenCalled();
  vi.setSystemTime(+START + 60_000);
  await Promise.all([runNewsTick(repo), runNewsTick(repo)]);
  expect(fetcher).toHaveBeenCalledTimes(NEWS_SOURCES.length + 2);
  expect(getNewsSchedule(repo).lastSlotRunAt).toBe(new Date().toISOString());
  expect(readNews(repo)).toMatchObject({ items: [], failedSources: [] });
});

it("returns a retryable refresh response when the remaining sources have no stories", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === NEWS_SOURCES.find((source) => source.key === "qbitai")!.url
        ? new Response("", { status: 503 })
        : feed(url),
    ),
  );
  const response = await refreshRoute(
    new Request("http://localhost/api/news/refresh", { method: "POST" }),
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    day: TODAY,
    failedSources: ["量子位"],
    items: [],
  });
});

it("coalesces refreshes and ignores an earlier batch arriving from another connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "folio-pulse-fence-"));
  const firstRepo = database.openRepository(join(dir, "isolated.sqlite"));
  const secondRepo = database.openRepository(join(dir, "isolated.sqlite"));
  try {
    const old = Promise.withResolvers<void>();
    let releaseOld = false;
    const fetcher = vi.fn(async (url: string) => {
      if (!releaseOld) {
        await old.promise;
        return feed(url, [["Anthropic 公布 Claude 评测", "old"]]);
      }
      return feed(url, [["DeepSeek 发布开源模型权重", "new"]]);
    });
    vi.stubGlobal("fetch", fetcher);
    const earlier = refreshDailyNews(firstRepo);
    const joined = refreshDailyNews(firstRepo);
    expect(fetcher).toHaveBeenCalledTimes(NEWS_SOURCES.length);
    releaseOld = true;
    const latest = await refreshDailyNews(secondRepo);
    old.resolve();
    expect(await earlier).toEqual(latest);
    expect(await joined).toEqual(latest);
    expect(readNews(secondRepo).items.map((item) => item.sourceUrl)).toEqual([
      "https://example.org/new",
    ]);
  } finally {
    firstRepo.close();
    secondRepo.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves interactions and first-seen time while leaving old days read-only", async () => {
  let titles: [string, string][] = [
    ["DeepSeek 发布模型测试结果", "keep"],
    ["Gemini 更新推理工具", "remove"],
  ];
  const fetcher = vi.fn(async (url: string) => feed(url, titles));
  vi.stubGlobal("fetch", fetcher);
  const initial = await refreshDailyNews(repo);
  const saved = initial.items.find((item) => item.sourceUrl.endsWith("/keep"))!;
  recordInteraction(repo, saved.id, { action: "like" });
  const next = await refreshDailyNews(repo);
  expect(next.items.find((item) => item.id === saved.id)).toMatchObject({
    firstSeenAt: saved.firstSeenAt,
    userAction: "like",
  });
  vi.setSystemTime(+START + 3_600_000);
  titles = [["NVIDIA 公开算力调度方案", "add"]];
  const replacement = await refreshDailyNews(repo);
  expect(replacement.items.map((item) => item.sourceUrl)).toEqual([
    "https://example.org/add",
    "https://example.org/keep",
  ]);
  expect(replacement.items[1]).toMatchObject({
    id: saved.id,
    firstSeenAt: saved.firstSeenAt,
    userAction: "like",
  });
  vi.setSystemTime(+START + 86400_000);
  fetcher.mockClear();
  const historic = await refreshDailyNews(repo, { day: TODAY });
  expect(historic.items.map((item) => item.id)).toEqual(
    replacement.items.map((item) => item.id),
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("leaves the archive untouched if a fetch crosses Shanghai midnight", async () => {
  vi.setSystemTime(new Date(TODAY + "T23:59:59+08:00"));
  const pending = Promise.withResolvers<void>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      await pending.promise;
      return feed(url, [["DeepSeek 发布新的推理模型", "late"]]);
    }),
  );
  const refresh = refreshDailyNews(repo);
  vi.setSystemTime(Date.now() + 1000);
  pending.resolve();
  expect(await refresh).toMatchObject({ day: TODAY, items: [] });
  expect(readNews(repo, TODAY).items).toEqual([]);
});

it("records an interrupted Patrol slot and retries it without advancing the schedule early", () => {
  const now = new Date(TODAY + "T08:00:00+08:00").getTime();
  vi.setSystemTime(now);
  vi.spyOn(repo, "enqueueTransaction").mockImplementationOnce(() => {
    throw new Error("temporary write failure");
  });
  expect(() => runPatrolTick(repo, now)).toThrow("temporary write failure");
  expect(readCache(repo, "patrol:lastTickError")).toMatchObject({
    reason: "temporary write failure",
  });
  expect(getPatrolStatus(repo, now)).toMatchObject({
    lastPatrolAt: null,
    lastSummary: expect.stringContaining("系统会自动重试"),
  });
  vi.setSystemTime(now + 60_000);
  expect(runPatrolTick(repo)).toMatchObject({ stream: "latest" });
  expect(runPatrolTick(repo)).toBeNull();
});

it("counts the same capped, deduplicated briefing that archive readers see", async () => {
  const insert = (
    day: string,
    id: string,
    headlineZh: string,
    summaryZh: string | null = facts,
    commentaryZh = "",
  ) =>
    repo.db
      .insert(newsItemsV6)
      .values({
        id: day + id,
        day,
        headlineZh,
        summaryZh,
        commentaryZh,
        category: "模型与架构",
        sourceName: id,
        sourceUrl: "https://example.org/" + id,
      })
      .run();
  insert(YESTERDAY, "duplicate", "OpenAI 发布工具调用模型权重");
  insert(TODAY, "duplicate", "OpenAI 发布工具调用模型权重");
  insert(YESTERDAY, "invalid", "AI 圈 新动态：AI 动态");
  insert(
    TODAY,
    "car",
    "广汽埃安发布 Ray7 售价",
    "发布会介绍 AI 芯片与智能座舱。",
  );
  insert(TODAY, "empty", "DeepSeek 公布最新推理模型", null);
  insert(TODAY, "broken", "DeepSeek 展示语音模型", "终于推出实时 A");
  for (const [i, headline] of [
    "ICML 年会公开优秀论文名单",
    "英伟达 GPU 数据中心开始试点",
    "深度学习框架加入实时推理支持",
    "算力中心披露用电统计",
    "DeepMind 升级图像生成技术",
    "Mistral 公开训练数据卡",
    "智能助教完成课堂测评",
    "推理模型支持离线调用",
    "Anthropic 发布内容审核接口",
    "Qwen 增加上下文缓存",
    "智能体编排框架完成移植",
  ].entries()) {
    insert(
      TODAY,
      "valid-" + i,
      headline,
      facts,
      "别急着为「模型」鼓掌，通稿讲愿景，落地还要看成本、复现与真实留存。",
    );
  }
  const dates = await (await newsDates()).json();
  expect(dates).toEqual([
    { day: TODAY, count: 10 },
    { day: YESTERDAY, count: 1 },
  ]);
  const current = readNews(repo, TODAY).items;
  expect(current).toHaveLength(10);
  expect(
    current.every(
      (item) =>
        item.commentaryZh === "" && item.sourceName.startsWith("valid-"),
    ),
  ).toBe(true);
});

it("places the daily breakthrough card above academic news without keyboard shortcuts", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/components/pulse/pulse-view.tsx"),
    "utf8",
  );
  const archiveIdx = source.indexOf("{archiveBar}");
  const serendipityIdx = source.indexOf('data-serendipity-card="true"');
  const newsSectionIdx = source.indexOf('data-news-section="true"');
  const mastheadIdx = source.indexOf('data-news-masthead="true"');
  const newsListIdx = source.indexOf('data-news-list="true"');

  expect(archiveIdx).toBeGreaterThan(-1);
  expect(serendipityIdx).toBeGreaterThan(archiveIdx);
  expect(newsSectionIdx).toBeGreaterThan(serendipityIdx);
  expect(mastheadIdx).toBeGreaterThan(newsSectionIdx);
  expect(newsListIdx).toBeGreaterThan(mastheadIdx);
  expect(source).not.toMatch(/<kbd\b/i);
});

// These fixtures test parsing and publication with no wall-clock delays.
// The hostname queue is exercised separately with a virtual clock.
vi.mock("@/server/news/fetch", async (original) => {
  const transport = await original<typeof import("@/server/news/fetch")>();
  return { ...transport, createNewsFeedFetcher: transport.createFeedFetcher };
});
