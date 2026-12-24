import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as timeline } from "@/app/api/backfill/timeline/route";
import { GET as search } from "@/app/api/papers/search/route";
import { buildEvolutionTimelineLayout } from "@/components/backfill/evolution-timeline-layout";
import { createSteward } from "@/server/ai/steward";
import { harnessDefinitions } from "@/server/ai/harness";
import { buildPageExcerptPayload, generatePaperBrief } from "@/server/ai/reader";
import { coarseFilter } from "@/server/ai/scorer";
import { getInsights, insightsQuery } from "@/server/analytics/insights";
import { computeUniqueKey } from "@/server/connectors/dedupe";
import { parseAclAnthology } from "@/server/connectors/proceedings";
import * as database from "@/server/db";
import { newsItemsV6, radarEntries, radarItems, scholars, venues } from "@/server/db/schema";
import { readNews } from "@/server/news";
import { hasBriefingQuality, isFreshNews, stripNewsSource } from "@/server/news/quality";
import { cleanSerendipityAbstract, matchesSerendipityDiscipline } from "@/server/news/serendipity";
import { paperInput, type Direction } from "@/shared";
import { cleanAcademicAbstract, cleanAcademicTitle } from "@/shared/abstract-structure";
import { backfillTimelineOverview } from "@/shared/backfill-timeline";
import { stewardHref } from "@/shared/steward-navigation";
import { truncateAtBoundary } from "@/shared/text-boundaries";

const origin = "http://localhost";
let repo: database.Repository;
beforeEach(() => {
  vi.stubEnv("FOLIO_DB_PATH", ":memory:");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
});
afterEach(() => {
  repo.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("routes Steward aliases to their current pages and aggregates both refresh fields", async () => {
  expect(stewardHref("settings", { tab: "models", unsupported: "1" })).toBe("/settings#models");
  expect(stewardHref("library", { tab: "synthesis" })).toBe("/library");
  expect(stewardHref("backfill", { year: "2026", venue: "AIED", jobId: "queued" }))
    .toBe("/backfill?year=2026&venue=AIED");
  const steward = createSteward(repo);
  const turn = await steward.turn("切换到深色主题，然后打开论文雷达，然后编辑科研画像");
  expect(turn.uiActions).toEqual([
    { type: "set_theme", payload: { theme: "dark" } },
    { type: "navigate", payload: { path: "/triage", query: {} } },
    { type: "navigate", payload: { path: "/settings#profile", query: {} } },
    { type: "refresh_views", payload: { resources: ["theme"], scopes: ["theme"] } },
  ]);
  expect((await steward.turn("打开学者图谱")).assistantMessage.content).toContain("学术洞察");
  expect(harnessDefinitions.map((tool) => tool.function.name)).not.toContain("manage_matrix_column");
});

it("uses complete sentence or clause boundaries for long model copy", () => {
  expect(truncateAtBoundary("第一部分提供完整证据，后续段落含有很长很长的补充材料。", 15))
    .toBe("第一部分提供完整证据…");
  expect(truncateAtBoundary("No boundary for this excessively long heading", 20)).toBe("");
  const first = "The assessment yielded 0.017 on the study metric.";
  const longAbstract = first + " " + "a".repeat(4000);
  expect(cleanSerendipityAbstract(longAbstract)).toBe(first + "…");
  expect(cleanSerendipityAbstract(first + " " + "a".repeat(1800))).toHaveLength(first.length + 1801);
  expect(matchesSerendipityDiscipline(
    "认知科学与人类学习", "A survey of attention, memory and reasoning in large language models",
  )).toBe(false);
  expect(matchesSerendipityDiscipline(
    "认知科学与人类学习", "Working memory and self-regulation in human learning",
  )).toBe(true);
});

it("applies user-defined exclusions to ambiguous technical terms", () => {
  const direction: Direction = {
    id: "adaptive", slug: "adaptive-ranking", name: "学习推荐与自适应检索",
    enabled: true, color: "#3366cc", rubricPrompt: "", weight: 1,
    keywords: ["adaptive learning", "test-time adaptation", "knowledge graph", "data stream"],
    exclude: ["learning rate", "spatio-temporal"],
  };
  for (const title of [
    "Adaptive Learning Rate for Nonstationary Data Streams",
    "Continual Test-Time Adaptation for Spatio-Temporal Knowledge Graphs",
  ]) {
    expect(coarseFilter({
      uniqueKey: "title:technical", title, authors: [], venueAbbr: "NeurIPS",
      abstract: "We evaluate the optimization algorithm using comparative experiments.",
      externalUrl: "https://example.org/technical", rawSource: "openalex",
    }, [direction])?.matches[0]?.strength ?? 0).toBeLessThan(65);
  }
  const valid = coarseFilter({
    uniqueKey: "title:education", title: "Adaptive learning for classroom tutoring", authors: [],
    venueAbbr: "AIED", abstract: "We report experimental results for student learning outcomes.",
    externalUrl: "https://example.org/education", rawSource: "openalex",
  }, [direction]);
  expect(valid?.matches[0]?.strength).toBeGreaterThanOrEqual(80);
});

it("cleans academic entities and inline math while retaining historical proceedings keys", () => {
  const sourceTitle = "AI ‐Supported S$^3$GNN: From $Q$-Values to student– AI";
  expect(cleanAcademicTitle(sourceTitle)).toBe("AI‐Supported S³GNN: From Q-Values to student–AI");
  expect(cleanAcademicAbstract(String.raw`<jats:p>ABSTRACT: \( K \) yields $0.017$ with \eta \rightarrow 0. &#X2014; Further results.</jats:p>`))
    .toBe("K yields 0.017 with η → 0. — Further results.");
  const html = `<p id="2026.acl-long.1"><strong><a href="/2026.acl-long.1/">${sourceTitle}</a></strong><a href="/people/a/">Alex Li</a></p>`;
  const [row] = parseAclAnthology(html, "ACL", 2026);
  expect(row).toMatchObject({
    title: "AI‐Supported S³GNN: From Q-Values to student–AI",
    uniqueKey: computeUniqueKey({ title: sourceTitle }),
  });
});

it("filters archive rows by Shanghai publication day and removes invalid Chinese briefings", () => {
  const day = "2026-12-21";
  const headline = "量子位报道大模型公开推理评测";
  const summary = "研究团队上线了基准测试数据和可运行的复现脚本。";
  expect(stripNewsSource(headline + " - 爱范儿")).toBe(headline);
  expect(stripNewsSource(headline + " - Reddit")).toBe(headline);
  expect(hasBriefingQuality("A new AI benchmark launches", summary)).toBe(false);
  expect(hasBriefingQuality(headline, headline + "。")).toBe(false);
  expect(hasBriefingQuality(headline, "Hacker News front page · 17 points · 社区讨论")).toBe(false);
  expect(isFreshNews("2026-12-18T16:00:00Z", day)).toBe(true);
  expect(isFreshNews("2026-12-18T15:59:59Z", day)).toBe(false);
  repo.db.insert(newsItemsV6).values([
    { day, category: "模型与架构", headlineZh: headline + " - 爱范儿", summaryZh: summary,
      sourceName: "爱范儿", sourceUrl: "https://example.org/new", publishedAt: "2026-12-18T16:00:00Z" },
    { day, category: "模型与架构", headlineZh: "开源团队发布人工智能语音模型", summaryZh: summary,
      sourceName: "其他来源", sourceUrl: "https://example.org/old", publishedAt: "2026-12-18T15:59:59Z" },
  ]).run();
  expect(readNews(repo, day).items.map((item) => item.headlineZh)).toEqual([headline]);
});

it("merges author spelling variants and assigns name-only works to the followed identity", () => {
  const followedAt = "2026-12-21T00:00:00Z";
  repo.db.insert(scholars).values([
    { openAlexId: "A5100453156", displayName: "Qi Liu", affiliation: "Texas A&amp;M  University ,", followedAt },
    { openAlexId: "A5048237545", displayName: "Enhong Chen", followedAt },
    { openAlexId: "A5555555555", displayName: "A Scholar With No Works", followedAt },
  ]).run();
  for (const [index, [author, openAlexId]] of ([
    ["Qi Liu", "A5100453156"], ["Qi Liu", "A5146676370"], ["Qi Liu", null],
    ["Enhong Chen", null], ["Chen, Enhong", null], ["Gwo‐Jen Hwang", null],
    ["Gwo-Jen Hwang", null], ["Baker, Ryan S.", null], ["Ryan S. Baker", null],
    ["Sidney K. D’Mello", null], ["Sidney K. D'Mello", null],
    ["René F. Kizilcec", null], ["Rene F. Kizilcec", null],
  ] as const).entries()) {
    const id = "insight-" + index;
    repo.db.insert(radarItems).values({
      id, title: id, authors: [author], externalUrl: "https://example.org/" + id,
      uniqueKey: "title:" + id, publishedAt: "2025",
      authorProfiles: openAlexId ? [{
        name: author, openAlexId, position: "first", affiliation: null, orcid: null, isCorresponding: false,
      }] : [],
    }).run();
    repo.db.insert(radarEntries).values({
      radarItemId: id, stream: "backfill", day: "2026-12-21", publicationDate: "2025",
      score: 80, recommendReason: "",
    }).run();
  }
  const followed = getInsights(repo, insightsQuery.parse({ scholarScope: "followed" }));
  expect(followed.summary.scholarCount).toBe(followed.scholars.length);
  expect(followed.scholars).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "A5100453156", name: "Qi Liu", totalCount: 2, affiliation: "Texas A&M University" }),
    expect.objectContaining({ id: "A5048237545", name: "Enhong Chen", totalCount: 2 }),
    expect.objectContaining({ id: "A5555555555", totalCount: 0 }),
  ]));
  expect(getInsights(repo).scholars).toEqual(expect.arrayContaining(
    ["Gwo-Jen Hwang", "Ryan S. Baker", "Sidney K. D'Mello", "René F. Kizilcec"].map((name) =>
      expect.objectContaining({ name, totalCount: 2 })),
  ));
});

it("computes exact overview buckets and legend totals with the same representatives as the full response", async () => {
  repo.db.insert(venues).values({
    id: "venue", abbr: "AIED", fullName: "Artificial Intelligence in Education",
    kind: "conference", rankSystem: "other", connectorType: "dblp", connectorConfig: {},
  }).run();
  repo.db.insert(scholars).values({
    openAlexId: "A5100453156", displayName: "Qi Liu", followedAt: "2026-12-21T00:00:00Z",
  }).run();
  const count = 9802;
  const seed = Array.from({ length: count }, (_, index) => ({
    id: "timeline-" + String(index).padStart(5, "0"),
    title: `A representative study of classroom assessment and adaptive education ${index}`,
    authors: [index === 0 ? "Q. Liu" : "Research Author"],
    externalUrl: "https://example.org/articles/timeline-" + index,
    venueId: "venue", uniqueKey: "title:timeline-" + index,
    publishedAt: index % 17 === 0 ? null : String(2015 + index % 12),
    citationCount: index % 70, aiScore: 75,
    triageStatus: index % 19 === 0 ? "saved" as const : "new" as const,
  }));
  repo.db.transaction((tx) => {
    for (let offset = 0; offset < seed.length; offset += 100) {
      const batch = seed.slice(offset, offset + 100);
      tx.insert(radarItems).values(batch).run();
      tx.insert(radarEntries).values(batch.map((row, i) => ({
        radarItemId: row.id, stream: "backfill" as const, day: "2026-12-21",
        publicationDate: row.publishedAt, score: 75, recommendReason: "fixture",
        directionIds: i % 2 === 0 ? ["a", "b", "a"] : ["a"],
        scholarIds: offset === 0 && i === 0 ? ["https://openalex.org/A5100453156"] : [],
        classic: i % 11 === 0,
      }))).run();
    }
  });
  const full = await (await timeline(new Request(origin + "/api/backfill/timeline"))).json();
  expect(full.items).toHaveLength(count);
  const response = await timeline(new Request(origin + "/api/backfill/timeline?mode=overview&venueId=venue"));
  expect(response.status).toBe(200);
  const raw = await response.text();
  const overview = backfillTimelineOverview.parse(JSON.parse(raw));
  expect(overview.directionCounts).toEqual({ a: count, b: count / 2 });
  expect(overview.columnStats.reduce((acc, bucket) => acc + bucket.total, 0)).toBe(count);
  expect(overview.nodes).toHaveLength(340);
  expect(overview.nodes.every(({ item }) => item.venueAbbr === "AIED")).toBe(true);
  expect(overview.nodes.find(({ item }) => item.id === "timeline-00000")?.hasFollowedAuthor).toBe(true);
  const oracle = buildEvolutionTimelineLayout({
    items: full.items as typeof overview.nodes[number]["item"][],
    axisMode: overview.axisMode, isFollowed: (item) => item.id === "timeline-00000",
  });
  expect(overview.columnStats).toEqual(oracle.columnStats);
  expect(overview.nodes.map(({ item, r }) => [item.id, r]))
    .toEqual(oracle.plottedNodes.map(({ item, r }) => [item.id, r]));
  expect(Buffer.byteLength(raw)).toBeLessThan(250_000);
  expect(gzipSync(raw).byteLength).toBeLessThan(70_000);

  const filtered = backfillTimelineOverview.parse(await (await timeline(new Request(
    origin + "/api/backfill/timeline?mode=overview&directionId=b&yearFrom=2025&yearTo=2025",
  ))).json());
  const from2025 = seed.filter((row) => row.publishedAt === "2025");
  expect(filtered.axisMode.kind).toBe("single_year");
  expect(filtered.directionCounts.a).toBe(from2025.length);
  expect(filtered.columnStats.reduce((acc, bucket) => acc + bucket.total, 0)).toBe(
    from2025.filter((row) => Number(row.id.split("-")[1]) % 2 === 0).length,
  );
});

it("filters bilingual search results and reliably identifies existing radar matches", async () => {
  const titles = [
    "Large Language Models for Information Retrieval &#X2014; An Evaluation",
    "AI大模型在安防监控系统中的应用",
    "基于模型预测控制算法的太阳跟踪系统",
  ];
  repo.db.insert(radarItems).values({
    id: "legacy-radar", title: titles[0]!, uniqueKey: "title:old",
    externalUrl: "https://example.org/radar",
  }).run();
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (new URL(input).hostname === "api.openalex.org") return Response.json({
      results: titles.map((title) => ({
        title, publication_year: 2026,
        primary_location: { source: { display_name: "neural information processing systems" } },
      })),
    });
    return new Response(null, { status: 503 });
  }));
  const response = await search(new Request(origin + "/api/papers/search?q=" + encodeURIComponent("信息检索 大模型")));
  expect(await response.json()).toMatchObject({
    results: [{ title: "Large Language Models for Information Retrieval — An Evaluation",
      venueName: "NeurIPS", inRadar: true, existingRadarId: "legacy-radar" }],
    unavailableSources: ["Semantic Scholar", "Crossref"],
  });
});

it("reports Chinese validation issues and cancels every active upstream search", async () => {
  const bad = await search(new Request(origin + "/api/papers/search?q=&year=26&limit=26"));
  expect(bad.status).toBe(400);
  expect((await bad.json()).error.issues).toEqual([
    "请输入 1 至 512 个字符的检索词、DOI 或 arXiv 编号",
    "年份必须为四位数（例如 2026）",
    "结果条数必须为 1 至 25 的整数",
  ]);
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    const signal = init.signal!;
    signals.push(signal);
    return new Promise<Response>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }));
  const pending = search(new Request(origin + "/api/papers/search?q=information+retrieval", { signal: controller.signal }));
  expect(signals).toHaveLength(3);
  controller.abort();
  expect((await pending).status).toBe(499);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});

it("gives an abstract-only Reader brief an honest evidence label and reserves space for late sections", async () => {
  const paper = repo.addPaper(paperInput.parse({
    title: "A paper with abstract evidence", abstract: "The authors report a correlation.",
    authors: ["Alex Liu"], uniqueKey: "title:reader", externalUrl: "https://example.org/reader",
  }));
  const result = await generatePaperBrief({ paper, parsed: null });
  expect(result).toMatchObject({ mode: "offline", parsedPagesCount: 0 });
  expect(result.briefMd).toContain("基于题名与摘要");
  expect(result.briefMd + result.transferMd).not.toMatch(/\[p\.\d+\]|已证实/);
  const sections = new Map([
    [1, "Abstract\nSUMMARY EVIDENCE"], [6, "2 Methods\nMETHOD EVIDENCE"],
    [15, "4 Experiments\nEXPERIMENT EVIDENCE"], [20, "6 Limitations\nLIMITATION EVIDENCE"],
  ]);
  const pages = Array.from({ length: 24 }, (_, index) => ({
    page: index + 1, text: [sections.get(index + 1), "filler ".repeat(900)].filter(Boolean).join("\n"),
  }));
  const excerpts = buildPageExcerptPayload(pages);
  expect(excerpts.map(({ page }) => page)).toEqual([1, 6, 15, 20]);
  expect(excerpts.map(({ text }) => text.match(/[A-Z]+ EVIDENCE/)?.[0]))
    .toEqual(["SUMMARY EVIDENCE", "METHOD EVIDENCE", "EXPERIMENT EVIDENCE", "LIMITATION EVIDENCE"]);
  expect(excerpts.reduce((bytes, { text }) => bytes + text.length, 0)).toBe(18_000);
});
