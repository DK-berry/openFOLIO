import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { GET as getRadarList } from "@/app/api/radar/route";
import { GET as getRadarDetail } from "@/app/api/radar/[id]/route";
import * as database from "@/server/db";
import { scholars } from "@/server/db/schema";
import { radarInput, type AuthorProfile } from "@/shared";
import { createFeedFetcher } from "@/server/news/fetch";
import {
  fetchNewsCandidates,
  NEWS_SOURCES,
  parseDailyPapers,
  parseRssOrAtom,
  REDDIT_FALLBACK_URL,
} from "@/server/news/sources";
import { distillNews } from "@/server/news";
import {
  hasBriefingQuality,
  isRelevantNews,
  shortenNewsText,
} from "@/server/news/quality";

describe("Pulse summary endings", () => {
  it.each([
    [
      "Thinking Machines 发布了模型，在首次展示约七个月后",
      "Thinking Machines 发布了模型。",
    ],
    [
      "Thinking Machines 发布了模型在首次展示约七个月后。",
      "Thinking Machines 发布了模型。",
    ],
    ["新模型已面向研究团队开放", "新模型已面向研究团队开放。"],
    ["该模型目前处于公开测试中。", "该模型目前处于公开测试中。"],
    ["这项新功能是面向教师开放的", "这项新功能是面向教师开放的。"],
    ["团队已公开训练代码。报告随后开始讨论新的模型和", "团队已公开训练代码。"],
    [
      "The lab released its model, following the launch of",
      "The lab released its model.",
    ],
  ])("repairs %s", (input, expected) => {
    expect(shortenNewsText(input, 60, true)).toBe(expected);
  });

  it("rejects truncated prepositional fragments instead of appending a period", () => {
    expect(
      shortenNewsText("HuggingFace 博客称，在 SADA 测试集上。", 60, true),
    ).toBe("");
    expect(shortenNewsText("研究团队在 SADA 测试集上", 60, true)).toBe("");
    expect(shortenNewsText("报告关于模型架构", 60, true)).toBe("");
    expect(shortenNewsText("团队发布了新模型，在 SADA 测试集上。", 60, true)).toBe(
      "团队发布了新模型。",
    );
  });
});

describe("Pulse product launch and degenerate title guards", () => {
  it("blocks automotive launch ads even when they mention AI models", async () => {
    const title =
      "新一代梅赛德斯-奔驰 S 级上市：Momenta R7 世界模型，101.60 万元起";
    const summary = "依托豆包 AI 大模型，奔驰虚拟助手升级为专属 AI 管家。";
    expect(isRelevantNews(title, summary)).toBe(false);
    expect(hasBriefingQuality(title, summary)).toBe(false);
    expect(
      isRelevantNews("宝马 iX 新车上市：搭载世界模型", "官方指导价公布。"),
    ).toBe(false);
    expect(
      isRelevantNews("理想 L9 上市：VLA 大模型上车，45.98 万元起", "AI 管家。"),
    ).toBe(false);
    const { items } = await distillNews(
      [
        {
          id: "mercedes-ad",
          title,
          snippet: summary,
          sourceKey: "ithome",
          sourceName: "IT之家 AI",
          sourceUrl: "https://example.org/mercedes",
          publishedAt: publishedAt,
        },
      ],
      { useLlm: false },
    );
    expect(items).toEqual([]);
  });

  it("rejects degenerate titles and incomplete summary fragments without harming complete briefs", () => {
    expect(shortenNewsText("NVIDIA 研究", 48)).toBe("");
    expect(
      hasBriefingQuality("NVIDIA 研究", "HuggingFace 博客称，在 SADA 测试集上。"),
    ).toBe(false);
    expect(
      hasBriefingQuality(
        "NVIDIA 研究",
        "研究团队发布了新的机器学习实验基准。",
      ),
    ).toBe(false);
    expect(
      hasBriefingQuality(
        "英伟达发布新一代 GPU 推理框架",
        "新框架在 SADA 测试集上评估了多模态模型。",
      ),
    ).toBe(true);
    expect(
      hasBriefingQuality(
        "NeurIPS 2026 最佳论文公布",
        "研究团队提出可复现的智能体评测基准。",
      ),
    ).toBe(true);
    expect(
      shortenNewsText("NVIDIA unveils H300 GPU for AI data centers", 48),
    ).toBe("NVIDIA unveils H300 GPU for AI data centers");
  });
});

describe("Pulse feed transport", () => {
  it.each(["FOLIO_PROXY_URL", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"])(
    "uses %s for HTTPS feeds",
    async (variable) => {
      const proxy = createServer();
      const targets: string[] = [];
      proxy.on("connect", (request, socket) => {
        targets.push(request.url!);
        socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
      });
      await listen(proxy);
      const address = proxy.address() as AddressInfo;
      const fetcher = createFeedFetcher({
        NODE_ENV: "test",
        [variable]: `http://127.0.0.1:${address.port}`,
      });
      try {
        await expect(
          fetcher.text(
            "https://news.example.test/feed",
            {},
            AbortSignal.timeout(1500),
          ),
        ).rejects.toThrow();
        expect(targets).toEqual(["news.example.test:443"]);
      } finally {
        fetcher.close();
        proxy.close();
      }
    },
  );

  it("uses the explicit proxy before system settings and honors NO_PROXY", async () => {
    const origin = createServer((_request, response) => response.end("origin"));
    const proxy = createServer((_request, response) => response.end("proxy"));
    await Promise.all([listen(origin), listen(proxy)]);
    const endpoint = `http://127.0.0.1:${(origin.address() as AddressInfo).port}/rss`;
    const env = {
      NODE_ENV: "test" as const,
      FOLIO_PROXY_URL: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      HTTP_PROXY: "http://127.0.0.1:1",
    };
    const proxied = createFeedFetcher(env);
    const bypass = createFeedFetcher({ ...env, NO_PROXY: "127.0.0.1" });
    const direct = createFeedFetcher({ NODE_ENV: "test" });
    try {
      const signal = AbortSignal.timeout(1500);
      await expect(proxied.text(endpoint, {}, signal)).resolves.toBe("proxy");
      await expect(bypass.text(endpoint, {}, signal)).resolves.toBe("origin");
      await expect(direct.text(endpoint, {}, signal)).resolves.toBe("origin");
    } finally {
      proxied.close();
      bypass.close();
      direct.close();
      proxy.close();
      origin.closeAllConnections();
      origin.close();
    }
  });
});

function listen(server: Server) {
  return new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}

const feed = (key: string) =>
  NEWS_SOURCES.find((source) => source.key === key)!;
const publishedAt = "2026-12-17T10:00:00Z";

function rss(title: string, url: string) {
  return `<rss><channel><item><title>${title}</title><link>${url}</link><description>研究团队发布了完整的机器学习实验基准。</description><pubDate>${publishedAt}</pubDate></item></channel></rss>`;
}

describe("Pulse source recovery", () => {
  it("isolates HTTP, timeout and parse errors, and uses a single scoped fallback", async () => {
    const reddit = NEWS_SOURCES.find(({ key }) => key === "reddit-ml")!;
    const mockFetch = vi.fn(async (url: string) => {
      if (url === reddit.url) return new Response("blocked", { status: 429 });
      if (url === REDDIT_FALLBACK_URL)
        return new Response(
          rss(
            "AI 模型复现实验",
            "https://news.google.com/rss/articles/example",
          ),
        );
      if (url === feed("qbitai").url)
        throw new DOMException("expired", "TimeoutError");
      if (url === feed("infoq").url)
        return new Response("<html>Not an RSS feed</html>");
      if (url === feed("icml").url)
        return new Response(
          rss(
            "Announcing the ICML 2026 Awards",
            "https://blog.icml.cc/2026/awards",
          ),
        );
      if (url === feed("google-education").url)
        return new Response(
          rss("Google 为学校推出 AI 控件", "https://blog.google/education/ai"),
        );
      if (url === feed("hf-papers").url) return Response.json([]);
      if (
        NEWS_SOURCES.some(
          (source) => source.url === url && source.kind === "hn",
        )
      )
        return Response.json({ hits: [] });
      return new Response("<rss><channel></channel></rss>");
    });
    for (const key of [
      "FOLIO_PROXY_URL",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "http_proxy",
      "https_proxy",
      "all_proxy",
    ])
      vi.stubEnv(key, undefined);
    vi.stubGlobal("fetch", mockFetch);
    try {
      const result = await fetchNewsCandidates(Date.parse("2026-12-18"));
      expect(result.failedSources).toEqual(["量子位", "InfoQ 中文"]);
      expect(result.sourceIssues).toEqual(
        expect.arrayContaining([
          {
            sourceKey: "reddit-ml",
            attempt: "primary",
            reason: "http",
            status: 429,
          },
          { sourceKey: "qbitai", attempt: "primary", reason: "timeout" },
          { sourceKey: "infoq", attempt: "primary", reason: "parse" },
        ]),
      );
      expect(result.candidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceKey: "reddit-ml",
            newsKind: "community",
          }),
          expect.objectContaining({
            sourceKey: "icml",
            newsKind: "conference",
          }),
          expect.objectContaining({
            sourceKey: "google-education",
            newsKind: "official",
          }),
        ]),
      );
      expect(
        mockFetch.mock.calls.filter(([url]) => url === REDDIT_FALLBACK_URL),
      ).toHaveLength(1);
      expect(new URL(REDDIT_FALLBACK_URL).searchParams.get("q")).toContain(
        "site:reddit.com/r/MachineLearning/comments",
      );
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("reads a grounded excerpt for fresh Hugging Face RSS items with title only", async () => {
    const articleUrl = "https://huggingface.co/blog/new-ai-model";
    const mockFetch = vi.fn(async (url: string) => {
      if (url === feed("huggingface").url)
        return new Response(
          rss("Hugging Face releases an AI model", articleUrl).replace(
            /<description>.*?<\/description>/u,
            "",
          ),
        );
      if (url === articleUrl)
        return new Response(
          '<div class="blog-content"><p>The team released open model weights.</p></div>',
        );
      if (url === feed("hf-papers").url) return Response.json([]);
      if (
        NEWS_SOURCES.some(
          (source) => source.url === url && source.kind === "hn",
        )
      )
        return Response.json({ hits: [] });
      return new Response("<rss><channel></channel></rss>");
    });
    for (const key of [
      "FOLIO_PROXY_URL",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "http_proxy",
      "https_proxy",
      "all_proxy",
    ])
      vi.stubEnv(key, undefined);
    vi.stubGlobal("fetch", mockFetch);
    try {
      const result = await fetchNewsCandidates(Date.parse("2026-12-18"));
      expect(result.candidates).toContainEqual(
        expect.objectContaining({
          sourceUrl: articleUrl,
          snippet: "The team released open model weights.",
          newsKind: "official",
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("keeps actual conference announcements and curated papers without promoting misc posts or paper dumps", () => {
    const neurips = feed("conference-radar");
    expect(
      parseRssOrAtom(
        rss(
          "NeurIPS 2026 Best Paper Awards",
          "https://blog.neurips.cc/2026/awards",
        ),
        neurips,
      )[0],
    ).toMatchObject({ conferenceTag: "NeurIPS 2026 Best Paper" });
    expect(
      parseRssOrAtom(
        rss("Upcoming travel dates", "https://blog.neurips.cc/2026/travel"),
        neurips,
      ),
    ).toEqual([]);
    const paper = {
      id: "2612.10001",
      title: "AI models learn reproducible scientific procedures",
      summary: "The paper evaluates language models on scientific tasks.",
      submittedOnDailyAt: publishedAt,
      upvotes: 30,
    };
    const candidates = parseDailyPapers(
      [
        { paper },
        { paper: { ...paper, id: "2612.10002", upvotes: 1 } },
        {
          paper: {
            ...paper,
            id: "2612.10003",
            title: "Daily Papers: AI roundup",
          },
        },
      ],
      feed("hf-papers"),
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      newsKind: "community",
      conferenceTag: null,
      sourceUrl: "https://huggingface.co/papers/2612.10001",
    });
    expect(
      isRelevantNews("大众ID.ERA 5S 搭载 AI 大模型 - 汽车之家", "AI 汽车"),
    ).toBe(false);
  });
});

describe("Radar's followed scholar affiliations", () => {
  it("projects local affiliations for list and detail reads and keeps stored values untouched", async () => {
    const repo = database.openRepository(":memory:");
    vi.spyOn(database, "repository").mockReturnValue(repo);
    try {
      repo.db
        .insert(scholars)
        .values([
          {
            openAlexId: "A1",
            displayName: "Kenneth R. Koedinger",
            affiliation: "Carnegie Mellon University",
            followedAt: publishedAt,
          },
          {
            openAlexId: "A2",
            displayName: "Dragan Gašević",
            affiliation: "Monash University",
            followedAt: publishedAt,
          },
          {
            openAlexId: "A3",
            displayName: "Alex Chen",
            affiliation: "University One",
            followedAt: publishedAt,
          },
          {
            openAlexId: "A4",
            displayName: "Alex Chen",
            affiliation: "University Two",
            followedAt: publishedAt,
          },
        ])
        .run();
      const profiles = [
        {
          name: "K. Koedinger",
          openAlexId: "https://openalex.org/a1",
          position: "first",
        },
        { name: "  DRAGAN GAšević ", isCorresponding: true, affiliation: "  " },
        {
          name: "Dragan Gašević",
          position: "last",
          affiliation: "Existing affiliation",
        },
        { name: "Alex Chen", position: "last" },
        { name: "Alex Chen", openAlexId: "A4", position: "last" },
        { name: "Dragan Gašević", position: "middle" },
        { name: "Kenneth Koedinger", position: "first" },
      ];
      const row = repo.addRadar(
        radarInput.parse({
          title: "A research paper with local scholars",
          uniqueKey: "title:polish-affiliation-fixture",
          externalUrl: "https://example.org/paper",
          authors: profiles.map(({ name }) => name),
          authorProfiles: profiles,
        }),
      );
      const response = await getRadarList(
        new Request("http://localhost/api/radar?limit=10"),
      );
      expect(response.status).toBe(200);
      const [item] = await response.json();
      expect(
        item.authorProfiles.map(
          (profile: AuthorProfile) => profile.affiliation,
        ),
      ).toEqual([
        "Carnegie Mellon University",
        "Monash University",
        "Existing affiliation",
        null,
        "University Two",
        "Monash University",
        null,
      ]);
      const detail = await getRadarDetail(
        new Request(`http://localhost/api/radar/${row.id}`),
        { params: Promise.resolve({ id: row.id }) },
      );
      expect(detail.status).toBe(200);
      expect((await detail.json()).authorProfiles).toEqual(item.authorProfiles);
      expect(repo.getRadar(row.id)?.authorProfiles).toEqual(row.authorProfiles);
    } finally {
      vi.restoreAllMocks();
      repo.close();
    }
  });

  it("projects affiliation-only authors when authorProfiles is empty and keeps unmatched items empty", async () => {
    const repo = database.openRepository(":memory:");
    vi.spyOn(database, "repository").mockReturnValue(repo);
    try {
      repo.db
        .insert(scholars)
        .values([
          {
            openAlexId: "A100",
            displayName: "Chris Piech",
            affiliation: "Stanford University",
            followedAt: publishedAt,
          },
          {
            openAlexId: "A101",
            displayName: "Ryan S. Baker",
            affiliation: "University of Pennsylvania",
            followedAt: publishedAt,
          },
        ])
        .run();
      const lastAuthor = repo.addRadar(
        radarInput.parse({
          title: "Paper with empty profiles and followed last author",
          uniqueKey: "title:polish-empty-profiles-last",
          externalUrl: "https://example.org/paper-last",
          authors: ["Alice", "Chris Piech"],
          authorProfiles: [],
        }),
      );
      const firstAuthor = repo.addRadar(
        radarInput.parse({
          title: "Paper with empty profiles and followed first author",
          uniqueKey: "title:polish-empty-profiles-first",
          externalUrl: "https://example.org/paper-first",
          authors: ["Ryan S. Baker", "Bob"],
          authorProfiles: [],
        }),
      );
      const singleAuthor = repo.addRadar(
        radarInput.parse({
          title: "Single author paper with empty profiles",
          uniqueKey: "title:polish-empty-profiles-single",
          externalUrl: "https://example.org/paper-single",
          authors: ["Chris Piech"],
          authorProfiles: [],
        }),
      );
      const unmatched = repo.addRadar(
        radarInput.parse({
          title: "Paper without followed authors or profiles",
          uniqueKey: "title:polish-empty-profiles-unmatched",
          externalUrl: "https://example.org/paper-unmatched",
          authors: ["Alice", "Bob"],
          authorProfiles: [],
        }),
      );
      const response = await getRadarList(
        new Request("http://localhost/api/radar?limit=10"),
      );
      expect(response.status).toBe(200);
      const items = (await response.json()) as Array<{
        id: string;
        authorProfiles: AuthorProfile[];
      }>;
      const byId = new Map(items.map((item) => [item.id, item.authorProfiles]));
      expect(byId.get(lastAuthor.id)).toEqual([
        {
          name: "Chris Piech",
          openAlexId: "A100",
          orcid: null,
          affiliation: "Stanford University",
          position: "last",
          isCorresponding: false,
        },
      ]);
      expect(byId.get(firstAuthor.id)).toEqual([
        {
          name: "Ryan S. Baker",
          openAlexId: "A101",
          orcid: null,
          affiliation: "University of Pennsylvania",
          position: "first",
          isCorresponding: false,
        },
      ]);
      expect(byId.get(singleAuthor.id)).toMatchObject([
        {
          name: "Chris Piech",
          affiliation: "Stanford University",
          position: "first",
        },
      ]);
      expect(byId.get(unmatched.id)).toEqual([]);
      for (const row of [lastAuthor, firstAuthor, singleAuthor, unmatched]) {
        const detail = await getRadarDetail(
          new Request(`http://localhost/api/radar/${row.id}`),
          { params: Promise.resolve({ id: row.id }) },
        );
        expect(detail.status).toBe(200);
        expect((await detail.json()).authorProfiles).toEqual(byId.get(row.id));
        expect(repo.getRadar(row.id)?.authorProfiles).toEqual([]);
      }
    } finally {
      vi.restoreAllMocks();
      repo.close();
    }
  });
});

// These fixtures test parsing and publication with no wall-clock delays.
// The hostname queue is exercised separately with a virtual clock.
vi.mock("@/server/news/fetch", async (original) => {
  const transport = await original<typeof import("@/server/news/fetch")>();
  return { ...transport, createNewsFeedFetcher: transport.createFeedFetcher };
});
