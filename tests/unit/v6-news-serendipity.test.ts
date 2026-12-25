import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as provider from "@/server/ai/provider";
import * as database from "@/server/db";
import {
  NEWS_SOURCES,
  REDDIT_FALLBACK_URL,
  SERENDIPITY_DISCIPLINES,
  SERENDIPITY_FALLBACK_CATALOG,
  distillNews,
  fetchNewsCandidates,
  matchesSerendipityDiscipline,
  newsResponseV6,
  parseHackerNews,
  parseCrossrefSerendipity,
  parseOpenAlexSerendipity,
  parseReddit,
  parseRedditRss,
  parseRssOrAtom,
  pickSerendipityCandidate,
  refreshDailyNews,
} from "@/server/news";
import { GET as getNewsRoute } from "@/app/api/news/route";
import { POST as refreshNewsRoute } from "@/app/api/news/refresh/route";
import { GET as getNewsDates } from "@/app/api/news/dates/route";
import { GET as getSerendipity } from "@/app/api/news/serendipity/route";
import { POST as refreshSerendipity } from "@/app/api/news/serendipity/route";
import { POST as saveSerendipity } from "@/app/api/news/serendipity/save/route";
import { serendipityPaper } from "@/shared/v6";
import { dailySerendipity, newsItemsV6, papers } from "@/server/db/schema";
import type { NewsCandidate } from "@/server/news";

let repo: database.Repository;
const TODAY = "2026-08-01";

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

const source = (key: string) =>
  NEWS_SOURCES.find((item) => item.key === key)!;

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

const redditAtom = (
  items: Array<{title: string; permalink: string; date?: string; snippet?: string}>,
) =>
  '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">' +
  items
    .map(
      (item) =>
        `<entry><title>${item.title}</title><link href="https://www.reddit.com${item.permalink}"/><published>${item.date ?? new Date().toISOString()}</published><content type="html">&lt;p&gt;${item.snippet ?? "Participants shared their benchmark setup for replication."}&lt;/p&gt;</content></entry>`,
    )
    .join("") +
  "</feed>";

const jsonRequest = (data: unknown) =>
  new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });

const candidate = (
  input: Partial<NewsCandidate> & { id: string; title: string },
): NewsCandidate => ({
  snippet: "报告公布了复现实验方案，并提供了用于验证的开源工具。",
  sourceKey: "techcrunch",
  sourceName: "TechCrunch AI",
  sourceUrl: "https://example.org/" + input.id,
  publishedAt: new Date().toISOString(),
  ...input,
});

it("adds community, social and conference radar feeds and classifies every source and story", () => {
  expect(NEWS_SOURCES).toHaveLength(NEWS_SOURCES.length);
  expect(source("openai").newsKind).toBe("official");
  expect(source("huggingface").newsKind).toBe("official");
  expect(source("techcrunch").newsKind).toBe("industry");
  expect(source("qbitai").newsKind).toBe("industry");
  for (const key of [
    "reddit-ml",
    "hn-discussions",
    "cn-social",
    "x-buzz",
  ])
    expect(source(key).newsKind).toBe("community");
  expect(source("conference-radar").newsKind).toBe("conference");
  expect(source("reddit-ml").url).toContain(
    "reddit.com/r/MachineLearning/hot/.rss",
  );
  expect(NEWS_SOURCES.filter((s) => s.kind === "reddit")).toHaveLength(1);
  expect(new URL(REDDIT_FALLBACK_URL).searchParams.get("q")).toContain("site:reddit.com/r/MachineLearning/comments");
  expect("fallbackUrl" in source("reddit-ml")).toBe(true);
  expect(source("hn-discussions").url).toContain("num_comments");
  expect(source("conference-radar").url).toBe("https://blog.neurips.cc/feed/");

  const nowSeconds = Math.floor(Date.now() / 1000);
  const reddit = parseReddit(
    {
      data: {
        children: [
          {
            data: {
              title: "[D] Weekly mod thread",
              stickied: true,
              permalink: "/r/MachineLearning/comments/1/mod",
              created_utc: nowSeconds,
              score: 10,
              num_comments: 20,
              subreddit: "MachineLearning",
              author: "mod",
            },
          },
          {
            data: {
              title: "World models are overhyped — a skeptical thread",
              selftext: "Long discussion about benchmarks and reproducibility.",
              permalink: "/r/MachineLearning/comments/2/skeptic",
              created_utc: nowSeconds,
              score: 420,
              num_comments: 88,
              subreddit: "MachineLearning",
              author: "researcher",
            },
          },
        ],
      },
    },
    source("reddit-ml"),
  );
  expect(reddit).toHaveLength(1);
  expect(reddit[0]).toMatchObject({
    newsKind: "community",
    sourceName: "Reddit r/MachineLearning 热议",
  });
  expect(reddit[0]!.snippet).toContain("88 comments");
  expect(reddit[0]!.sourceUrl).toContain(
    "reddit.com/r/MachineLearning/comments/2/skeptic",
  );

  const conference = parseRssOrAtom(
    rss(["ICML 2026 Best Paper announced for world model reasoning"]),
    source("conference-radar"),
  );
  expect(conference[0]).toMatchObject({
    newsKind: "conference",
    conferenceTag: "ICML 2026 Best Paper",
  });

  const promoted = parseRssOrAtom(
    rss(["NeurIPS 2026 Best Paper winners revealed"]),
    source("techcrunch"),
  );
  expect(promoted[0]).toMatchObject({
    newsKind: "conference",
    conferenceTag: "NeurIPS 2026 Best Paper",
  });
  const plain = parseRssOrAtom(
    rss(["OpenAI launches a new agent platform"]),
    source("techcrunch"),
  );
  expect(plain[0]).toMatchObject({newsKind: "industry", conferenceTag: null});

  const official = parseRssOrAtom(
    rss(["New model family release"]),
    source("openai"),
  );
  expect(official[0]!.newsKind).toBe("official");

  const hn = parseHackerNews(
    {
      hits: [
        {
          objectID: "7",
          title: "LLM reasoning benchmark debate",
          url: "https://example.org/hn",
          created_at: new Date().toISOString(),
          points: 300,
          num_comments: 142,
          author: "researcher",
        },
      ],
    },
    source("hn-discussions"),
  );
  expect(hn[0]!.newsKind).toBe("community");
  expect(hn[0]!.snippet).toContain("142 comments");
});

it("parses Reddit Atom RSS and falls back to Google News RSS on 429", async () => {
  const atom = redditAtom([
    {
      title: "World models are overhyped — a skeptical thread",
      permalink: "/r/MachineLearning/comments/2/skeptic",
    },
  ]);
  const parsed = parseRedditRss(atom, source("reddit-ml"));
  expect(parsed).toHaveLength(1);
  expect(parsed[0]).toMatchObject({
    newsKind: "community",
    sourceName: "Reddit r/MachineLearning 热议",
    title: "World models are overhyped — a skeptical thread",
  });
  expect(parsed[0]!.sourceUrl).toContain(
    "reddit.com/r/MachineLearning/comments/2/skeptic",
  );

  const fallbackTitle =
    "Reddit community thread: open weights licensing benchmark debate";
  const fetcher = vi.fn(async (url: string) => {
    if (url === source("reddit-ml").url)
      return new Response("too many requests", { status: 429 });
    if (url === REDDIT_FALLBACK_URL)
      return new Response(rss([fallbackTitle], "news.google.com"));
    if (
      NEWS_SOURCES.some(
        (item) => "fallbackUrl" in item && item.fallbackUrl === url,
      )
    )
      return new Response(rss([]));
    const feed = NEWS_SOURCES.find((item) => item.url === url);
    if (!feed) throw new Error("unexpected " + url);
    if (feed.kind === "hn") return Response.json({ hits: [] });
    if (feed.kind === "papers") return Response.json([]);
    return new Response(rss([]));
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await fetchNewsCandidates();
  expect(result.sourcesChecked).toHaveLength(NEWS_SOURCES.length);
  expect(result.failedSources).toEqual([]);
  expect(
    result.candidates.some(
      (candidate) =>
        candidate.title === fallbackTitle &&
        candidate.newsKind === "community" &&
        candidate.sourceName === "Reddit r/MachineLearning 热议",
    ),
  ).toBe(true);
  const redditCall = fetcher.mock.calls.find(
    ([url]) => url === source("reddit-ml").url,
  ) as [string, RequestInit] | undefined;
  expect(redditCall?.[1]).toMatchObject({
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; FolioFeedReader/1.0)",
    },
  });
  expect(
    String((redditCall?.[1]?.headers as Record<string, string>).Accept),
  ).toContain("atom+xml");
  expect(fetcher.mock.calls.some(([url]) => url === REDDIT_FALLBACK_URL)).toBe(
    true,
  );
});

it("tolerates partial feed failures and sends proper headers for community feeds", async () => {
  const fetcher = vi.fn(async (url: string) => {
    const feed = NEWS_SOURCES.find((item) => item.url === url)!;
    if (feed.key === "mit-tr") throw new Error("timeout");
    if (feed.kind === "reddit")
      return new Response(redditAtom([]));
    if (feed.kind === "hn") return Response.json({ hits: [] });
    if (feed.kind === "papers") return Response.json([]);
    return new Response(rss([]));
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await fetchNewsCandidates();
  expect(result.sourcesChecked).toHaveLength(NEWS_SOURCES.length);
  expect(result.failedSources).toEqual(["MIT Technology Review AI"]);
  expect(fetcher).toHaveBeenCalledTimes(NEWS_SOURCES.length + 2);
  const redditCall = fetcher.mock.calls.find(([url]) =>
    String(url).includes("reddit.com"),
  ) as [string, RequestInit] | undefined;
  expect(redditCall?.[1]).toMatchObject({
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; FolioFeedReader/1.0)",
    },
  });
  expect(String((redditCall?.[1]?.headers as Record<string, string>).Accept)).toContain(
    "atom+xml",
  );
});

it("balances community and conference picks without synthetic commentary and keeps event dedupe", async () => {
  const communityCandidates = [
    candidate({
      id: "reddit-1",
      title: "Reddit 热议智能体评测数据泄漏",
      sourceKey: "reddit-ml",
      sourceName: "Reddit r/MachineLearning 热议",
    }),
    candidate({
      id: "reddit-2",
      title: "LocalLLaMA 实测量化模型",
      sourceKey: "reddit-localllama",
      sourceName: "Reddit r/LocalLLaMA 开源实战",
    }),
    candidate({
      id: "reddit-3",
      title: "r/artificial 讨论大模型开放权重许可",
      sourceKey: "reddit-artificial",
      sourceName: "Reddit r/artificial 社区",
    }),
    candidate({
      id: "hn-1",
      title: "Hacker News 热议推理成本测算",
      sourceKey: "hn-discussions",
      sourceName: "Hacker News 热门讨论",
    }),
    candidate({
      id: "cn-1",
      title: "中文社媒热议大模型实测翻车与开源争议",
      sourceKey: "cn-social",
      sourceName: "中文社媒 AI 热议",
    }),
  ];
  const conferenceCandidates = [
    candidate({
      id: "conf-1",
      title: "ICML 2026 最佳论文聚焦因果世界模型",
      sourceKey: "conference-radar",
      sourceName: "顶会与最佳论文雷达",
    }),
    candidate({
      id: "conf-2",
      title: "NeurIPS 2026 杰出论文聚焦推理基准",
      sourceKey: "conference-radar",
      sourceName: "顶会与最佳论文雷达",
    }),
  ];
  const industryCandidates = Array.from({ length: 12 }, (_, index) =>
    candidate({
      id: "industry-" + index,
      title: [
        "OpenAI 发布企业模型工具", "Anthropic 公布大模型安全评测",
        "NVIDIA 发布 GPU 推理基准", "DeepSeek 开放推理模型权重",
      ][index % 4]!,
      snippet: "报告公开了模型评测使用的数据以及测试代码。",
      sourceKey: "techcrunch",
      sourceName: "TechCrunch AI",
    }),
  );
  const result = await distillNews([
    ...industryCandidates,
    ...communityCandidates,
    ...conferenceCandidates,
  ]);
  expect(result.mode).toBe("rules");
  expect(result.items.map((item) => item.candidateId)).toEqual(expect.arrayContaining(["reddit-1", "reddit-2", "reddit-3", "hn-1", "cn-1", "conf-1", "conf-2"]));
  expect(result.items).toHaveLength(10);
  const communityForward = result.items.filter(
    (item) => item.newsKind === "community" || item.newsKind === "conference",
  );
  expect(communityForward.length).toBeGreaterThanOrEqual(4);
  expect(communityForward.length).toBeLessThan(10);
  expect(result.items.some((item) => item.newsKind === "industry")).toBe(true);
  const conferenceItem = result.items.find(
    (item) => item.newsKind === "conference",
  );
  expect(conferenceItem?.conferenceTag).toMatch(/ICML 2026|NeurIPS 2026/);
  for (const item of result.items) {
    expect(item.commentaryZh).toBe("");
    expect(Array.from(item.headlineZh).length).toBeLessThanOrEqual(48);
    if (item.summaryZh)
      expect(Array.from(item.summaryZh).length).toBeLessThanOrEqual(60);
  }

  const deduped = await distillNews([
    candidate({
      id: "a",
      title: "OpenAI 发布 Skydive 智能体",
      sourceUrl: "https://example.org/skydive-a",
    }),
    candidate({
      id: "b",
      title: "OpenAI 推出 Skydive 智能体",
      sourceUrl: "https://techcrunch.com/skydive-b",
    }),
  ]);
  expect(deduped.items).toHaveLength(1);
  expect(deduped.items[0]!.headlineZh).toBeTruthy();
});

it("distills LLM commentary and newsKind while omitting invalid takes", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("DEEPSEEK_API_KEY", "fixture");
  const candidates = [
    candidate({
      id: "community-1",
      title: "Reddit hot thread on agent benchmark reproducibility",
      sourceKey: "reddit-ml",
      sourceName: "Reddit r/MachineLearning 热议",
    }),
    candidate({
      id: "conference-1",
      title: "ICML 2026 Best Paper award announced",
      sourceKey: "conference-radar",
      sourceName: "顶会与最佳论文雷达",
    }),
  ];
  const commentaryZh =
    "智能体评测的复现实验应控制训练数据重叠，否则难以解释基准结果。";
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              items: [
                {
                  candidateId: "community-1",
                  category: "学术圈热议",
                  headlineZh: "Reddit 热议智能体评测复现",
                  summaryZh: "Reddit 与知乎热议智能体基准的复现难题。",
                  commentaryZh,
                  newsKind: "community",
                  conferenceTag: null,
                },
                {
                  candidateId: "conference-1",
                  category: "学术圈热议",
                  headlineZh: "ICML 2026 最佳论文揭晓",
                  summaryZh: "ICML 2026 获奖团队将公布复现方案与评测工具。",
                  commentaryZh: "太短",
                  newsKind: "conference",
                  conferenceTag: "ICML 2026 Best Paper",
                },
              ],
            }),
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const result = await distillNews(candidates);
  expect(result.mode).toBe("llm");
  const first = result.items.find((item) => item.candidateId === "community-1")!;
  expect(first).toMatchObject({
    commentaryZh,
    newsKind: "community",
    conferenceTag: null,
  });
  const second = result.items.find(
    (item) => item.candidateId === "conference-1",
  )!;
  expect(second.conferenceTag).toBe("ICML 2026 Best Paper");
  expect(second.commentaryZh).toBe("");
  const requestBody = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
  const prompt = JSON.parse(requestBody.messages[1].content) as {
    candidates: Array<{ newsKind?: string; conferenceTag?: string | null }>;
  };
  expect(prompt.candidates[0]).toHaveProperty("newsKind");
  expect(JSON.stringify(requestBody)).toContain("commentaryZh");
});

it("persists V6 fields and exposes them on refresh and GET /api/news while keeping yesterday dedupe", async () => {
  repo.db
    .insert(newsItemsV6)
    .values({
      day: "2026-07-31",
      category: "学术圈热议",
      headlineZh: "ICML 2026 最佳论文聚焦世界模型推理",
      summaryZh: "最佳论文提出了可复现的世界模型推理方案。",
      sourceName: "旧闻",
      sourceUrl: "https://example.org/yesterday-paper",
    })
    .run();
  const fetcher = vi.fn(async (url: string) => {
    const feed = NEWS_SOURCES.find((item) => item.url === url)!;
    if (feed.key === "qbitai")
      return new Response(rss(["DeepSeek 发布新推理模型", "开发者吐槽 AI 编程工具实测翻车"], "qbitai.com"));
    if (feed.key === "reddit-ml")
      return new Response(
        redditAtom([
          {
            title: "Reddit 热议人工智能基准泄漏",
            snippet: "参与者公布了核查训练数据重叠的复现实验设置。",
            permalink: "/r/MachineLearning/comments/9/leak",
          },
        ]),
      );
    if (feed.key === "conference-radar")
      return new Response(
        rss([
          "ICML 2026 最佳论文聚焦世界模型推理",
          "AAAI 2026 主旨演讲聚焦人工智能安全",
        ]),
      );
    if (feed.kind === "hn") return Response.json({ hits: [] });
    if (feed.kind === "papers") return Response.json([]);
    return new Response(rss([]));
  });
  vi.stubGlobal("fetch", fetcher);
  const refreshRes = await refreshNewsRoute(
    new Request("http://localhost/api/news/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  expect(refreshRes.status).toBe(200);
  const refreshed = newsResponseV6.parse(await refreshRes.json());
  expect(refreshed.items.length).toBeGreaterThanOrEqual(3);
  expect(
    refreshed.items.every(
      (item) =>
        Boolean(item.summaryZh) &&
        !item.headlineZh.startsWith("AI 快讯："),
    ),
  ).toBe(true);
  expect(
    refreshed.items.every(
      (item) =>
        typeof item.commentaryZh === "string" &&
        item.commentaryZh === "" &&
        ["community", "conference", "industry", "official"].includes(
          item.newsKind,
        ),
    ),
  ).toBe(true);
  const community = refreshed.items.find(
    (item) => item.newsKind === "community",
  );
  expect(community?.commentaryZh).toBe("");
  const conference = refreshed.items.find(
    (item) => item.newsKind === "conference",
  );
  expect(conference?.conferenceTag).toContain("AAAI 2026");
  expect(
    refreshed.items.some((item) =>
      item.headlineZh.includes("ICML 2026"),
    ),
  ).toBe(false);

  const rows = repo.db.select().from(newsItemsV6).all();
  expect(
    rows
      .filter((row) => row.day === TODAY)
      .every(
        (row) => row.commentaryZh === "" && row.newsKind.length > 0,
      ),
  ).toBe(true);
  expect(
    rows.some(
      (row) =>
        row.day === TODAY &&
        row.newsKind === "conference" &&
        row.conferenceTag === "AAAI 2026",
    ),
  ).toBe(true);
  expect(rows.filter((row) => row.day === TODAY)).toHaveLength(
    refreshed.items.length,
  );

  const getRes = await getNewsRoute(
    new Request("http://localhost/api/news?day=" + TODAY),
  );
  expect(getRes.status).toBe(200);
  const fetched = newsResponseV6.parse(await getRes.json());
  expect(fetched.items.map((item) => item.commentaryZh)).toEqual(
    refreshed.items.map((item) => item.commentaryZh),
  );
  expect(fetched.items.map((item) => item.newsKind)).toEqual(
    refreshed.items.map((item) => item.newsKind),
  );
});

it("generates today's serendipity paper once, caches repeats, and keeps past days read-only", async () => {
  const fetcher = vi.fn(async () => {
    throw new Error("offline catalog should not hit the network");
  });
  vi.stubGlobal("fetch", fetcher);
  const res = await getSerendipity(
    new Request("http://localhost/api/news/serendipity"),
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({day: TODAY, cached: false});
  const paper = serendipityPaper.parse(body.paper);
  expect(paper.day).toBe(TODAY);
  expect(SERENDIPITY_DISCIPLINES.map((item) => item.name)).toContain(
    paper.discipline,
  );
  expect(paper.externalUrl).toMatch(/^https?:\/\//);
  expect(paper.title.length).toBeGreaterThan(5);
  expect(paper.authors.length).toBeGreaterThan(0);
  expect(paper.year).toBeGreaterThan(1900);
  expect(paper.doi).toBeTruthy();
  expect(paper.whyReadZh).toMatch(/\p{Script=Han}/u);
  expect(paper.crossDomainInsightZh).toMatch(/\p{Script=Han}/u);
  expect(paper.sharpTakeZh).toMatch(/\p{Script=Han}/u);
  expect(fetcher).not.toHaveBeenCalled();
  expect(repo.db.select().from(dailySerendipity).all()).toHaveLength(1);

  const cachedRes = await getSerendipity(
    new Request("http://localhost/api/news/serendipity"),
  );
  const cached = await cachedRes.json();
  expect(cached.cached).toBe(true);
  expect(cached.paper.title).toBe(paper.title);
  expect(fetcher).not.toHaveBeenCalled();

  const pastRes = await getSerendipity(
    new Request("http://localhost/api/news/serendipity?day=2026-07-01"),
  );
  expect(pastRes.status).toBe(200);
  expect(await pastRes.json()).toEqual({paper: null, day: "2026-07-01"});
  expect(repo.db.select().from(dailySerendipity).all()).toHaveLength(1);
});

it("swaps to a fresh serendipity paper and excludes shown titles and library papers", async () => {
  const first = await (
    await getSerendipity(new Request("http://localhost/api/news/serendipity"))
  ).json();
  const swappedRes = await refreshSerendipity(
    jsonRequest({}),
  );
  expect(swappedRes.status).toBe(200);
  const swapped = await swappedRes.json();
  expect(swapped.cached).toBe(false);
  expect(swapped.paper.title).not.toBe(first.paper.title);
  let rows = repo.db.select().from(dailySerendipity).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.title).toBe(swapped.paper.title);

  const target = SERENDIPITY_FALLBACK_CATALOG.at(-1)!;
  const others = SERENDIPITY_FALLBACK_CATALOG.slice(0, -1);
  for (const [index, item] of others.entries()) {
    repo.db
      .insert(papers)
      .values({
        uniqueKey: "title:serendipity-library-" + index,
        title: item.title,
        authors: item.authors,
        externalUrl: item.externalUrl,
        doi: item.doi,
      })
      .run();
  }
  const excludedRes = await refreshSerendipity(jsonRequest({}));
  const excluded = await excludedRes.json();
  expect(excluded.paper.title).toBe(target.title);
  rows = repo.db.select().from(dailySerendipity).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.title).toBe(target.title);
});

it("saves the daily serendipity paper into the library idempotently", async () => {
  const first = await (
    await getSerendipity(new Request("http://localhost/api/news/serendipity"))
  ).json();
  const saveRes = await saveSerendipity(jsonRequest({}));
  expect(saveRes.status).toBe(200);
  const saved = await saveRes.json();
  expect(saved.ok).toBe(true);
  expect(saved.paperId).toBeTruthy();
  expect(saved.paper).toMatchObject({
    title: first.paper.title,
    authors: first.paper.authors,
    doi: first.paper.doi,
    externalUrl: first.paper.externalUrl,
    readStatus: "unread",
  });
  expect(saved.paper.metadata).toMatchObject({
    source: "serendipity",
    status: "unread",
    venue: first.paper.venue,
    year: first.paper.year,
  });
  expect(repo.db.select().from(papers).all()).toHaveLength(1);
  expect(repo.db.select().from(dailySerendipity).all()[0]!.savedPaperId).toBe(
    saved.paperId,
  );

  const againRes = await saveSerendipity(
    new Request("http://localhost/api/news/serendipity/save", {
      method: "POST",
    }),
  );
  expect(againRes.status).toBe(200);
  const again = await againRes.json();
  expect(again.paperId).toBe(saved.paperId);
  expect(again.paper.id).toBe(saved.paperId);
  expect(repo.db.select().from(papers).all()).toHaveLength(1);

  const missing = await saveSerendipity(jsonRequest({day: "2026-07-01"}));
  expect(missing.status).toBe(404);
});

const originalStudy = "We found that visual perception improved when visual recall was separated by longer intervals. In two randomized experiments with 150 participants, delayed testing revealed better recall despite lower confidence during practice.";
const abstractIndex = { [originalStudy]: [0] };

it("fetches live OpenAlex candidates, filters information retrieval, and falls back to the curated catalog", async () => {
  const openAlex = parseOpenAlexSerendipity(
    {
      results: [
        {
          display_name: "Information Retrieval with Graph Analysis Networks",
          publication_year: 2024,
          doi: "https://doi.org/10.1234/kt",
          cited_by_count: 100,
          authorships: [],
          primary_location: { landing_page_url: "https://example.org/kt" },
        },
        {
          display_name: "Credit Assignment for Delayed Rewards",
          publication_year: 2025,
          doi: "https://doi.org/10.1234/agents",
          cited_by_count: 50,
          authorships: [
            { author: { display_name: "A. Researcher" } },
          ],
          primary_location: {
            landing_page_url: "https://example.org/agents",
            source: { display_name: "ICLR" },
          },
          abstract_inverted_index: abstractIndex,
        },
      ],
    },
    "机器学习与智能体前沿",
  );
  expect(openAlex).toHaveLength(1);
  expect(openAlex[0]).toMatchObject({
    title: "Credit Assignment for Delayed Rewards",
    doi: "10.1234/agents",
    venue: "ICLR",
    year: 2025,
  });
  const crossref = parseCrossrefSerendipity(
    {
      message: {
        items: [
          {
            title: ["Graph Analysis for Classrooms"],
            DOI: "10.1234/cd",
            URL: "https://example.org/cd",
          },
          {
            title: ["Human-AI Complementarity in Networked Teams"],
            DOI: "10.1234/collective",
            abstract: originalStudy,
            URL: "https://example.org/collective",
            author: [{ given: "Ada", family: "Lovelace" }],
            "container-title": ["Science"],
            issued: {"date-parts": [[2010]]},
          },
        ],
      },
    },
    "复杂系统与网络科学",
  );
  expect(crossref).toHaveLength(1);
  expect(crossref[0]).toMatchObject({
    title: "Human-AI Complementarity in Networked Teams",
    authors: ["Ada Lovelace"],
    venue: "Science",
    year: 2010,
  });

  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const openAlexUrls: string[] = [];
  const liveFetcher = vi.fn(async (url: string) => {
    if (url.startsWith("https://api.openalex.org/works")) {
      openAlexUrls.push(url);
      return Response.json({
        results: [
          {
            display_name: "Information Retrieval Benchmark",
            publication_year: 2024,
            doi: "https://doi.org/10.1234/kt2",
            primary_location: { landing_page_url: "https://example.org/kt2" },
          },
          {
            display_name:
              "DeepLab: Semantic Image Segmentation with Deep Convolutional Nets",
            publication_year: 2017,
            doi: "https://doi.org/10.1234/deeplab",
            cited_by_count: 30000,
            authorships: [{ author: { display_name: "C. Vision" } }],
            primary_location: {
              landing_page_url: "https://example.org/deeplab",
              source: {
                display_name:
                  "IEEE Transactions on Pattern Analysis and Machine Intelligence",
              },
            },
            abstract_inverted_index: {
              Semantic: [0],
              image: [1],
              segmentation: [2],
              convolutional: [3],
              networks: [4],
            },
          },
          {
            display_name:
              "Working Memory and Metacognitive Monitoring in Visual Perception",
            publication_year: 2025,
            publication_date: "2025-08-01",
            doi: "https://doi.org/10.1234/cognitive",
            cited_by_count: 85,
            authorships: [{ author: { display_name: "C. Psychologist" } }],
            primary_location: {
              landing_page_url: "https://example.org/cognitive",
              source: { display_name: "Psychological Review" },
            },
            abstract_inverted_index: abstractIndex,
          },
        ],
      });
    }
    throw new Error("network down");
  });
  vi.stubGlobal("fetch", liveFetcher);
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue({...provider.resolveAiConfig(), apiKey:"mock"});
  vi.spyOn(provider, "chatJson").mockResolvedValue({
    data: {picks:[{
      ...SERENDIPITY_FALLBACK_CATALOG[0], index:0,
      evidence:"visual recall was separated by longer intervals",
      scores:{originality:90, transferability:90, adjacentDistance:80, rigor:85},
      reasons:{originality:"发现提取间隔效应。", transferability:"能设计延迟复测。", adjacentDistance:"源自人类记忆研究。", rigor:"进行了两项随机实验。"},
    }]}, tokens:0,
  });
  const live = await pickSerendipityCandidate(repo, TODAY);
  expect(live?.title).toBe(
    "Working Memory and Metacognitive Monitoring in Visual Perception",
  );
  expect(live?.externalUrl).toBe("https://example.org/cognitive");
  const openAlexUrl = new URL(openAlexUrls[0]!);
  expect(SERENDIPITY_DISCIPLINES.flatMap(field => [...field.queries])).toContain(openAlexUrl.searchParams.get("search"));
  expect(openAlexUrl.searchParams.get("filter")).toBe(
    "from_publication_date:2025-02-01,to_publication_date:2026-08-01,type:article,has_abstract:true,is_retracted:false",
  );
  expect(live?.title).not.toMatch(/deeplab|segmentation/i);

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("all live sources down");
    }),
  );
  const fallback = await pickSerendipityCandidate(repo, TODAY);
  expect(SERENDIPITY_FALLBACK_CATALOG.map((item) => item.title)).toContain(
    fallback?.title,
  );
});

it("filters pure computer-vision segmentation and hardware papers out of cognitive, climate and HCI disciplines", () => {
  const deepLab = {
    display_name:
      "DeepLab: Semantic Image Segmentation with Deep Convolutional Nets",
    publication_year: 2017,
    doi: "https://doi.org/10.1234/deeplab",
    cited_by_count: 30000,
    primary_location: {
      landing_page_url: "https://example.org/deeplab",
      source: { display_name: "IEEE TPAMI" },
    },
    abstract_inverted_index: {
      Semantic: [0],
      segmentation: [1],
      convolutional: [2],
    },
  };
  for (const discipline of [
    "认知科学与行为观测",
    "气候心理学与动机科学",
    "人机交互与社会计算",
  ]) {
    expect(
      parseOpenAlexSerendipity({results: [deepLab]}, discipline),
    ).toEqual([]);
  }
  const genuine = {
    display_name:
      "Cognitive Load and Metacognitive Monitoring in Visual Perception",
    publication_year: 2022,
    doi: "https://doi.org/10.1234/memory",
    cited_by_count: 240,
    authorships: [{author: {display_name: "M. Cognitive"}}],
    primary_location: {
      landing_page_url: "https://example.org/memory",
      source: {display_name: "Psychological Review"},
    },
    abstract_inverted_index: abstractIndex,
  };
  const parsed = parseOpenAlexSerendipity(
    {results: [deepLab, genuine]},
    "认知科学与行为观测",
  );
  expect(parsed).toHaveLength(1);
  expect(parsed[0]!.title).toBe(
    "Cognitive Load and Metacognitive Monitoring in Visual Perception",
  );
  expect(
    matchesSerendipityDiscipline(
      "认知科学与行为观测",
      "DeepLab: Semantic Image Segmentation with Deep Convolutional Nets",
    ),
  ).toBe(false);
});

it("supports offline daily refresh through refreshDailyNews for deterministic fixtures", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const feed = NEWS_SOURCES.find((item) => item.url === url)!;
      if (feed.kind === "reddit")
        return new Response(redditAtom([]));
      if (feed.kind === "hn") return Response.json({ hits: [] });
    if (feed.kind === "papers") return Response.json([]);
      return new Response(rss([]));
    }),
  );
  const result = await refreshDailyNews(repo);
  expect(result.day).toBe(TODAY);
  expect(result.items).toEqual([]);
});

it("sends a balanced <=24 candidate batch to the LLM and fills short or truncated replies with factual source headlines", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("DEEPSEEK_API_KEY", "fixture");
  const communityTitles = [
    "Reddit debate: AI benchmark leakage in agent evals",
    "LocalLLaMA tests quantized models",
    "r/artificial reviews open weights licensing",
    "Hacker News: inference cost breakdown",
    "中文社媒热议大模型实测翻车与开源争议",
    "X viral thread: AI safety researcher resignation",
  ];
  const community = communityTitles.map((title, i) =>
    candidate({
      id: `community-${i}`,
      title,
      sourceKey: `community-src-${i}`,
      sourceName: `Reddit r/MachineLearning 热议 ${i}`,
      newsKind: "community",
      publishedAt: new Date(Date.now() - i * 60000).toISOString(),
    }),
  );
  const conferenceTitles = [
    "ICML 2026 最佳论文授予因果世界模型s",
    "NeurIPS 2026 Outstanding Paper honors reasoning benchmark",
    "AAAI 2026 conference opens with agent safety agenda",
    "ICLR 2026 Test of Time award celebrates sparse attention",
  ];
  const conference = conferenceTitles.map((title, i) =>
    candidate({
      id: `conf-${i}`,
      title,
      sourceKey: `conference-src-${i}`,
      sourceName: `顶会与最佳论文雷达 ${i}`,
      newsKind: "conference",
      publishedAt: new Date(Date.now() - (i + 1) * 60000).toISOString(),
    }),
  );
  const industryTitles = [
    "NVIDIA unveils H300 GPU for AI data centers",
    "Microsoft announces Fabric agent platform",
    "Google releases AI CodeBench benchmark results",
    "Meta open sources LlamaVision model weights",
    "Amazon launches AI Bedrock Eval service",
    "Apple publishes on-device AI safety report",
    "Anthropic shares ClaudeCoder benchmark",
    "Hugging Face launches DatasetLicense tool",
    "Mistral releases SmallReason model",
    "Qwen announces QwenMath open weights",
    "Databricks raises funding for enterprise AI agents",
    "Scale AI launches SyntheticData benchmark",
    "Stanford researchers publish LLM WorldEval study",
    "MIT scientists release AI RoboBench dataset",
    "DeepMind introduces AlphaProof system",
    "OpenAI announces SkyPlatform update",
  ];
  const industry = industryTitles.map((title, i) =>
    candidate({
      id: `industry-${i}`,
      title,
      sourceKey: `industry-src-${i}`,
      sourceName: `TechCrunch AI ${i}`,
      newsKind: "industry",
      publishedAt: new Date(Date.now() - (i + 2) * 60000).toISOString(),
    }),
  );
  const chineseTitles = [
    "量子位发布 AI 数学基准评测新榜单",
    "机器之心解析大模型推理成本账本",
    "新智元报道智能体编程工具实测翻车",
    "极客公园专访开源权重社区研究者",
    "知乎热议高校现场引入 AI 助教争议",
    "量子位观察芯片厂商下调推理定价",
    "机器之心梳理顶会最佳论文实验设计",
    "新智元追踪模型安全对齐新基准",
  ];
  const chinese = chineseTitles.map((title, i) =>
    candidate({
      id: `zh-${i}`,
      title,
      sourceKey: `zh-src-${i}`,
      sourceName: `中文媒体 ${i}`,
      newsKind: "industry",
      publishedAt: new Date(Date.now() - (i + 1) * 30000).toISOString(),
    }),
  );
  const llmCommentary =
    "社区盯住基准复现问题，说明榜单繁荣最缺的其实可验证细节。";
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              items: [
                {
                  candidateId: "community-0",
                  category: "学术圈热议",
                  headlineZh: "Reddit 热议智能体基准评测复现",
                  summaryZh: "社区要求公布智能体基准中的试验细节。",
                  commentaryZh: llmCommentary,
                  newsKind: "community",
                  conferenceTag: null,
                },
                {
                  candidateId: "conf-0",
                  category: "学术圈热议",
                  headlineZh:
                    "AI 快讯：Shoppers turn to AI for shopping tips",
                  summaryZh: "该摘要不可信 999%",
                  commentaryZh: "太短",
                  newsKind: "conference",
                  conferenceTag: "ICML 2026 Best Paper",
                },
              ],
            }),
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const result = await distillNews([
    ...industry,
    ...community,
    ...conference,
    ...chinese,
  ]);
  expect(result.mode).toBe("llm");
  expect(result.items).toHaveLength(10);
  const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
  const prompt = JSON.parse(body.messages[1].content) as {
    candidates: Array<{id: string; newsKind: string; sourceName: string}>;
  };
  expect(prompt.candidates).toHaveLength(24);
  expect(prompt.candidates.slice(0, 10).every((item) =>
    item.newsKind === "community" || item.newsKind === "conference",
  )).toBe(true);
  expect(JSON.stringify(body)).toContain("commentaryZh");
  expect(JSON.stringify(body)).toContain("最多选出 10 条");

  const first = result.items.find((item) => item.candidateId === "community-0")!;
  expect(first).toMatchObject({
    headlineZh: "Reddit 热议智能体基准评测复现",
    commentaryZh: llmCommentary,
    newsKind: "community",
  });
  const zhIds = new Set(chinese.map((item) => item.id));
  expect(result.items.some((item) => zhIds.has(item.candidateId))).toBe(true);
  expect(result.items.some((item) => item.headlineZh.includes("AI 快讯："))).toBe(
    false,
  );
  expect(result.items.some((item) => item.commentaryZh === "太短")).toBe(false);
  for (const item of result.items) {
    expect(item.summaryZh).toBeTruthy();
    expect(item.headlineZh).not.toMatch(/^AI\s*快讯[：:]/i);
    if (item.candidateId !== "community-0") expect(item.commentaryZh).toBe("");
  }

  const englishOnly = await distillNews([...industry, ...community, ...conference]);
  expect(englishOnly.mode).toBe("llm");
  expect(englishOnly.items.map((item) => item.candidateId)).toEqual(["community-0", "conf-0", "community-4"]);
  expect(englishOnly.items.every((item) => /\p{Script=Han}/u.test(item.headlineZh))).toBe(true);
});

it("prunes stale same-day pre-V6 rows and keeps stored headlines and commentary clean", async () => {
  for (let i = 0; i < 18; i++) {
    repo.db
      .insert(newsItemsV6)
      .values({
        day: TODAY,
        category: "大厂与产业",
        headlineZh: `AI 快讯：Stale English headline ${i} for shoppers`,
        commentaryZh: "",
        sourceName: "Old Feed",
        sourceUrl: `https://example.org/stale-${i}`,
        rank: i + 1,
        createdAt: new Date().toISOString(),
        firstSeenAt: new Date().toISOString(),
      })
      .run();
  }
  const fetcher = vi.fn(async (url: string) => {
    const feed = NEWS_SOURCES.find((item) => item.url === url)!;
    if (feed.kind === "reddit") {
      if (feed.key === "reddit-ml")
        return new Response(
          redditAtom([
            {
              title: "Shoppers turn to AI tools for weekly shopping",
              permalink: "/r/MachineLearning/comments/77/shoppers",
            },
          ]),
        );
      return new Response(redditAtom([]));
    }
    if (feed.kind === "hn") return Response.json({hits: []});
    if (feed.kind === "papers") return Response.json([]);
    if (feed.key === "qbitai")
      return new Response(
        rss(
          [
            "量子位发布 AI 数学基准评测新榜单",
            "DeepSeek 发布新推理模型架构",
          ],
          "qbitai.com",
        ),
      );
    if (feed.key === "techcrunch")
      return new Response(
        rss(["OpenAI 开放智能体开发平台"], "techcrunch.com"),
      );
    if (feed.key === "conference-radar")
      return new Response(
        rss(["ICML 2026 最佳论文授予因果世界模型"], "example.org"),
      );
    return new Response(rss([]));
  });
  vi.stubGlobal("fetch", fetcher);
  const refreshed = await refreshDailyNews(repo);
  expect(refreshed.items.length).toBeGreaterThanOrEqual(4);
  expect(refreshed.items.length).toBeLessThanOrEqual(10);
  for (const item of refreshed.items) {
    expect(item.summaryZh).toBeTruthy();
    expect(item.headlineZh).not.toMatch(/^AI\s*快讯[：:]/i);
    expect(item.commentaryZh).toBe("");
    expect(["community", "conference", "industry", "official"]).toContain(
      item.newsKind,
    );
  }
  const rows = repo.db
    .select()
    .from(newsItemsV6)
    .all()
    .filter((row) => row.day === TODAY);
  expect(rows).toHaveLength(refreshed.items.length);
  expect(rows.length).toBeLessThan(18);
  expect(
    rows.every(
      (row) =>
        row.commentaryZh === "" &&
        Boolean(row.summaryZh) &&
        !/^AI\s*快讯[：:]/i.test(row.headlineZh),
    ),
  ).toBe(true);
  const datesBody = (await (await getNewsDates()).json()) as Array<{
    day: string;
    count: number;
  }>;
  expect(datesBody.find((row) => row.day === TODAY)?.count).toBe(
    Math.min(refreshed.items.length, 10),
  );
});

// These fixtures test parsing and publication with no wall-clock delays.
// The hostname queue is exercised separately with a virtual clock.
vi.mock("@/server/news/fetch", async (original) => {
  const transport = await original<typeof import("@/server/news/fetch")>();
  return { ...transport, createNewsFeedFetcher: transport.createFeedFetcher };
});
