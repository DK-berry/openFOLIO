import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import { directions, newsItemsV6 } from "@/server/db/schema";
import { GET as getNewsRoute } from "@/app/api/news/route";

vi.mock("@/server/news/fetch", async (original) => {
  const transport = await original<typeof import("@/server/news/fetch")>();
  return { ...transport, createNewsFeedFetcher: transport.createFeedFetcher };
});
import {
  NEWS_SOURCES,
  buildDistillSystemPrompt,
  buildNewsSourcesForResearch,
  fetchNewsCandidates,
  parseCrossrefNews,
  parseOpenAlexNews,
  readNews,
  readNewsDates,
} from "@/server/news";
import type { ResearchContext } from "@/server/ai/research-context";
import { shouldAutoFetchTodayNews } from "@/components/pulse/pulse-view";

let repo: database.Repository;
const TODAY = "2026-09-10";

beforeEach(() => {
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(TODAY + "T09:00:00+08:00"));
});

afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const nonAiResearch: ResearchContext = {
  research_profile: {
    markdown: "关注肿瘤空间转录组学与拓扑量子材料。",
    details: {
      researchLines: ["肿瘤空间转录组学", "拓扑量子材料"],
      theories: ["空间微环境"],
      technologies: ["Visium", "单细胞测序"],
      preferences: [],
      exclusions: [],
    },
  },
  directions: [
    {
      name: "肿瘤空间转录组学",
      keywords: ["spatial transcriptomics", "tumor microenvironment"],
      exclude: [],
      rubricPrompt: "",
    },
    {
      name: "拓扑量子材料",
      keywords: ["topological superconductor", "quantum materials"],
      exclude: [],
      rubricPrompt: "",
    },
  ],
};

describe("P1-4 news cold-start instant open and non-AI discipline decoupling", () => {
  it("never triggers blocking auto-fetch on cold start or disabled schedule", async () => {
    expect(shouldAutoFetchTodayNews({ hasCachedItems: false, scheduleActive: true })).toBe(false);
    expect(shouldAutoFetchTodayNews({ hasCachedItems: false, scheduleActive: false })).toBe(false);
    expect(shouldAutoFetchTodayNews({ hasCachedItems: true, scheduleActive: false })).toBe(false);
    expect(shouldAutoFetchTodayNews({ hasCachedItems: true, scheduleActive: true })).toBe(true);

    const fetcher = vi.fn(() => {
      throw new Error("should not call external network on cachedOnly cold start");
    });
    vi.stubGlobal("fetch", fetcher);
    const res = await getNewsRoute(
      new Request(`http://localhost/api/news?day=${TODAY}&cachedOnly=1`),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.day).toBe(TODAY);
    expect(body.items).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("replaces AI-only sources with dynamic discipline sources for pure non-AI profiles and caps timeouts <= 8s", async () => {
    for (const src of NEWS_SOURCES) {
      if ("timeoutMs" in src) {
        expect(src.timeoutMs).toBeLessThanOrEqual(8000);
      }
    }
    const sources = buildNewsSourcesForResearch(nonAiResearch, Date.now());
    const keys = sources.map((s) => s.key);
    expect(keys).not.toContain("qbitai");
    expect(keys).not.toContain("ithome");
    expect(keys).not.toContain("reddit-ml");
    expect(keys).not.toContain("conference-radar");
    expect(keys).toContain("nature");
    expect(keys).toContain("science-daily");
    expect(sources.some((s) => s.kind === "openalex" && s.name.includes("肿瘤空间转录组学"))).toBe(true);
    expect(sources.some((s) => s.kind === "crossref" && s.name.includes("拓扑量子材料"))).toBe(true);
    expect(sources.every((s) => (s.timeoutMs ?? 7000) <= 8000)).toBe(true);

    // Fetch with dynamic OpenAlex & Crossref responses succeeds end-to-end
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith("https://api.openalex.org/works")) {
        return Response.json({
          results: [
            {
              display_name: "Spatial Transcriptomics Atlas of Tumor Immune Microenvironment",
              publication_date: TODAY,
              doi: "https://doi.org/10.1038/s41591-026-0001",
              primary_location: {
                landing_page_url: "https://www.nature.com/articles/s41591-026-0001",
                source: { display_name: "Nature Medicine" },
              },
              abstract_inverted_index: {
                Spatial: [0],
                transcriptomics: [1],
                reveals: [2],
                immune: [3],
                exclusion: [4],
                niches: [5],
                across: [6],
                "multi-center": [7],
                "cohorts.": [8],
              },
            },
          ],
        });
      }
      if (url.startsWith("https://api.crossref.org/works")) {
        return Response.json({
          message: {
            items: [
              {
                title: ["Observation of Topological Superconductivity in Layered Quantum Materials"],
                DOI: "10.1126/science.2026.0002",
                URL: "https://www.science.org/doi/10.1126/science.2026.0002",
                "container-title": ["Science"],
                created: { "date-time": new Date().toISOString() },
              },
            ],
          },
        });
      }
      return new Response("<rss><channel></channel></rss>");
    });
    vi.stubGlobal("fetch", fetcher);
    const fetched = await fetchNewsCandidates(Date.now(), { research: nonAiResearch });
    expect(fetched.failedSources).toEqual([]);
    expect(
      fetched.candidates.some((c) => c.title.includes("Spatial Transcriptomics Atlas")),
    ).toBe(true);
    expect(
      fetched.candidates.some((c) => c.title.includes("Topological Superconductivity")),
    ).toBe(true);
  });

  it("adapts distillation system prompt to user disciplines instead of hardcoding AI-only framing", () => {
    const prompt = buildDistillSystemPrompt(nonAiResearch);
    expect(prompt).toContain("肿瘤空间转录组学");
    expect(prompt).toContain("拓扑量子材料");
    expect(prompt).not.toContain("你是 AI 科技与学术圈新闻主编");
  });

  it("retains non-AI and custom-category items in readNews without silent filtering while still blocking ads", () => {
    repo.db
      .insert(directions)
      .values({
        id: "dir-ocean",
        slug: "ocean-geochemistry",
        name: "海洋地球化学",
        color: "#0ea5e9",
        keywords: ["深海热液", "碳循环"],
        exclude: [],
        weight: 10,
        enabled: true,
        rubricPrompt: "",
      })
      .run();
    repo.db
      .insert(newsItemsV6)
      .values([
        {
          id: "bio-1",
          day: TODAY,
          category: "跨学科研究",
          headlineZh: "Nature 发布空间转录组可复现性基准测试报告",
          summaryZh: "研究对比三大商业平台在多中心肿瘤切片中的批次效应。",
          commentaryZh: "跨平台批次差异仍是临床转化前的最大瓶颈。",
          newsKind: "official",
          sourceName: "Nature",
          sourceUrl: "https://www.nature.com/articles/spatial-bench-1",
          publishedAt: new Date().toISOString(),
          rank: 1,
        },
        {
          id: "custom-1",
          day: TODAY,
          category: "海洋与地球",
          headlineZh: "深海热液羽流观测揭示新型海底碳循环路径",
          summaryZh: "国际科考队通过长期海底原位监测发现未知通量机制。",
          commentaryZh: "原位长期监测数据补齐了以往深海模型的关键缺口。",
          newsKind: "official",
          sourceName: "Science News",
          sourceUrl: "https://www.sciencenews.org/deep-sea-carbon-2",
          publishedAt: new Date().toISOString(),
          rank: 2,
        },
        {
          id: "ad-1",
          day: TODAY,
          category: "大厂与产业",
          headlineZh: "蔚来 ET5T 新车上市官方指导价 29.8 万元起",
          summaryZh: "新款电动车型公布配置与预售优惠信息。",
          commentaryZh: "",
          newsKind: "industry",
          sourceName: "商业推广",
          sourceUrl: "https://example.org/car-ad-3",
          publishedAt: new Date().toISOString(),
          rank: 3,
        },
      ])
      .run();

    const response = readNews(repo, TODAY);
    expect(response.items.map((item) => item.id)).toEqual(["bio-1", "custom-1"]);
    expect(response.items.map((item) => item.category)).toEqual(["跨学科研究", "海洋与地球"]);
    expect(readNewsDates(repo)).toEqual([{ day: TODAY, count: 2 }]);
  });

  it("parses OpenAlex and Crossref scholarly payloads into normalized candidates", () => {
    const oa = parseOpenAlexNews(
      {
        results: [
          {
            display_name: "Single-Cell Proteomics in Clinical Oncology",
            publication_date: TODAY,
            doi: "https://doi.org/10.1016/j.cell.2026.01",
            primary_location: {
              landing_page_url: "https://www.cell.com/cell/fulltext/2026-01",
              source: { display_name: "Cell" },
            },
          },
        ],
      },
      {
        key: "discipline-openalex-1",
        name: "OpenAlex · 肿瘤学",
        kind: "openalex",
        newsKind: "official",
        url: "https://api.openalex.org/works?search=oncology",
        dynamicDiscipline: true,
      },
    );
    expect(oa).toHaveLength(1);
    expect(oa[0].newsKind).toBe("official");
    expect(oa[0].snippet).toContain("Cell");

    const cr = parseCrossrefNews(
      {
        message: {
          items: [
            {
              title: ["Monetary Transmission Under Climate Shocks"],
              DOI: "10.1257/aer.20260001",
              "container-title": ["American Economic Review"],
              created: { "date-time": new Date().toISOString() },
            },
          ],
        },
      },
      {
        key: "discipline-crossref-1",
        name: "Crossref · 宏观经济",
        kind: "crossref",
        newsKind: "official",
        url: "https://api.crossref.org/works?query=monetary",
        dynamicDiscipline: true,
      },
    );
    expect(cr).toHaveLength(1);
    expect(cr[0].sourceUrl).toBe("https://doi.org/10.1257/aer.20260001");
  });
});
