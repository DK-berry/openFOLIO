import { directionInput } from "@/shared";
import { researchContext } from "@/server/ai/research-context";
import { pickSerendipityCandidate } from "@/server/news/serendipity";
import {
  classifyPaperOriginalityGate as gate,
  assessOriginality,
} from "@/server/news/serendipity-originality";
import { afterEach, vi, expect, it } from "vitest";
import { openRepository, shanghaiDay } from "@/server/db";
import { dailySerendipity } from "@/server/db/schema";
import {
  getDailySerendipity,
  refreshDailySerendipity,
  SERENDIPITY_FALLBACK_CATALOG,
} from "@/server/news/serendipity";
import {
  readingSchema,
  rankWithModel,
} from "@/server/news/serendipity-ranking";
import * as provider from "@/server/ai/provider";

const experiment =
  "We conducted two randomized experiments with 310 participants. We found that delayed visual recall improved retention even though operators predicted lower performance than after repeated reading. The result replicated across tasks.";

it.each([
  "Agentic Large Language Models, a Survey",
  "A systematic review of causal inference",
  "Taxonomy of visual perception",
  "A tutorial on spectroscopy",
  "Opinion: the future of inference",
  "A benchmark for delayed rewards",
  "State-of-the-art review of cognitive load",
  "A scoping review of active inference",
  "Perspective on human concept learning",
  "Withdrawn paper on image segmentation",
  "A dataset for spectroscopy",
  "A dataset for clinical trials",
  "Retracted protein structure analysis",
  "An editorial on quantum optics",
  "An overview of molecular dynamics",
  "A systematic review of reinforcement learning",
])("rejects %s", (title) => {
  expect(gate({ title, abstract: experiment })).toMatchObject({
    rejected: true,
    reason: expect.any(String),
  });
});

it.each([
  "",
  "a".repeat(179),
  "We synthesize findings from 52 published studies. " + experiment,
  "This paper presents a comprehensive survey of existing methods. " +
    experiment,
  "We introduce a benchmark suite and leaderboard. " + experiment,
])("checks abstracts independently of title (%#)", (abstract) => {
  expect(gate({ title: "Human learning", abstract }).rejected).toBe(true);
});

it("distinguishes comparisons to earlier work from reviews", () => {
  expect(
    gate({
      title: "Human learning",
      abstract: experiment + " We outperform state-of-the-art models.",
    }).rejected,
  ).toBe(false);
});

it.each([
  ["Visual working memory", "认知科学与行为观测"],
  ["Measurement of latent traits", "统计建模与因果识别"],
  ["Cognitive offloading in human-AI collaboration", "人机协作与认知卸载"],
  ["Causal representation learning with delayed rewards", "因果推理与强化学习"],
])("maps %s by evidence", (title, discipline) => {
  expect(assessOriginality({ title, abstract: experiment })?.discipline).toBe(
    discipline,
  );
});

it("requires evidence of human cognition even with misleading index topics", () => {
  expect(
    assessOriginality({
      title: "Introspection in LLMs",
      topics: ["Human learning"],
      abstract:
        "We propose a model for working memory in language models. ".repeat(5),
    }),
  ).toBeNull();
});

it("accepts a benchmark only with an explicit modeling mechanism", () => {
  expect(
    gate({
      title: "A benchmark for causal inference",
      abstract: "We introduce a novel causal model. " + experiment,
    }).rejected,
  ).toBe(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(SERENDIPITY_FALLBACK_CATALOG)(
  "verifies offline evidence for $title",
  (paper) => {
    expect(gate(paper).rejected).toBe(false);
    const assessment = assessOriginality(paper);
    expect(assessment?.discipline).toBe(paper.discipline);
    expect(readingSchema.parse({ ...paper, ...assessment }).transferIdea).toBe(
      paper.transferIdea,
    );
  },
);

it("invalidates today's cached survey, keeps archive readable and consumes the pool without cycling", async () => {
  vi.setSystemTime("2026-12-22T12:00:00+08:00");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const repo = openRepository(":memory:");
  try {
    const day = shanghaiDay(Date.now());
    const legacy = {
      day,
      title: "Agentic Large Language Models, a Survey",
      abstract: experiment,
      discipline: "认知科学与行为观测",
      externalUrl: "https://example.org/survey",
      whyReadZh: "旧",
      crossDomainInsightZh: "旧",
      sharpTakeZh: "旧",
    };
    repo.db
      .insert(dailySerendipity)
      .values([legacy, { ...legacy, day: "2020-01-01", abstract: "" }])
      .run();
    expect(
      (await getDailySerendipity(repo, { day: "2020-01-01" })).paper?.title,
    ).toBe(legacy.title);
    const first = await getDailySerendipity(repo);
    expect(first.cached).toBe(false);
    expect(first.reading).toBeDefined();
    expect(first.paper?.title).not.toBe(legacy.title);
    expect((await getDailySerendipity(repo)).reading).toEqual(first.reading);
    const seen = new Set([first.paper?.title]);
    for (let i = 1; i < SERENDIPITY_FALLBACK_CATALOG.length; i++) {
      const [a, b] = await Promise.all([
        refreshDailySerendipity(repo),
        refreshDailySerendipity(repo),
      ]);
      expect(a).toEqual(b);
      expect(a.cached).toBe(false);
      expect(seen.has(a.paper?.title)).toBe(false);
      seen.add(a.paper?.title);
    }
    expect((await refreshDailySerendipity(repo)).cached).toBe(true);
    const withinWindow = Date.parse(day) + 29 * 86400000;
    expect(
      (await getDailySerendipity(repo, { now: withinWindow })).paper,
    ).toBeNull();
    const afterWindow = Date.parse(day) + 30 * 86400000;
    expect(
      (await getDailySerendipity(repo, { now: afterWindow })).paper,
    ).not.toBeNull();
  } finally {
    repo.close();
  }
});

it("uses concepts and venue when lexical evidence is ambiguous", () => {
  const abstract = experiment.replace(
    "visual recall",
    "independent practice",
  );
  expect(
    assessOriginality({
      title: "More than accuracy",
      abstract,
      topics: ["Item response theory"],
      venue: "Psychometrika",
    })?.discipline,
  ).toBe("统计建模与因果识别");
});

it("preserves complete Chinese sentences and rejects a single unfinished thought", () => {
  const paper = SERENDIPITY_FALLBACK_CATALOG[0];
  const reading = { ...paper, ...assessOriginality(paper) };
  const fragment = "未完成".repeat(600);
  expect(
    readingSchema.parse({
      ...reading,
      transferIdea: paper.transferIdea + fragment,
    }).transferIdea,
  ).toBe(paper.transferIdea);
  expect(
    readingSchema.safeParse({ ...reading, transferIdea: fragment }).success,
  ).toBe(false);
});

it("checks model evidence, discipline and score floors before ranking", async () => {
  const papers = SERENDIPITY_FALLBACK_CATALOG.slice(0, 2).map((paper) => ({
    ...paper,
    ...assessOriginality(paper)!,
  }));
  const [a, b] = papers.map((paper, index) => ({
    ...paper,
    index,
    evidence: paper.abstract.slice(0, 48),
    scores: {
      originality: 90,
      transferability: 90,
      adjacentDistance: 90,
      rigor: 90,
    },
  }));
  const chat = vi.spyOn(provider, "chatJson");
  chat.mockResolvedValueOnce({
    data: {
      picks: [
        { ...a, evidence: "this claim does not appear in the original paper" },
        { ...b, discipline: a.discipline },
        { ...a, scores: { ...a.scores, rigor: 42 } },
      ],
    },
    tokens: 0,
  });
  expect(await rankWithModel(papers)).toBeNull();
  chat.mockResolvedValueOnce({
    data: {
      picks: [a, { ...b, scores: { ...b.scores, transferability: 99 } }],
    },
    tokens: 0,
  });
  expect((await rankWithModel(papers))?.title).toBe(b.title);
});

it("reads live interests for online rankings and offline experiments", async () => {
  const repo = openRepository(":memory:");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  try {
    repo.setProfile({ ...repo.profile()!, markdown: "评估召回率" });
    const dir = repo.addDirection(directionInput.parse({
      name: "信息检索", slug: "ir", keywords: ["retrieval"], enabled: true,
    }));
    const paper = await pickSerendipityCandidate(repo, "2026-11-10");
    expect(paper?.reading.transferIdea).toContain("信息检索");
    repo.updateDirection(dir.id, {name: "文档索引"});
    expect((await pickSerendipityCandidate(repo, "2026-11-10"))?.reading.transferIdea).toContain("文档索引");
    const chat = vi.spyOn(provider, "chatJson").mockResolvedValue({data: {picks: []}, tokens: 0});
    await rankWithModel([paper!], researchContext(repo));
    expect(JSON.parse(chat.mock.calls[0]![0].prompt)).toMatchObject({
      research_profile: { markdown: "评估召回率" }, directions: [{ name: "文档索引" }],
    });
    repo.updateDirection(dir.id, {exclude: [paper!.title.slice(0, 20)]});
    const second = await pickSerendipityCandidate(repo, "2026-11-10");
    expect(second?.title).toBeTruthy();
    expect(second?.title).not.toBe(paper!.title);
    repo.updateDirection(dir.id, {enabled: false});
    expect((await pickSerendipityCandidate(repo, "2026-11-10"))?.title).toBe(paper!.title);
    const profile = repo.profile()!;
    repo.setProfile({ ...profile, details: { ...profile.details, exclusions: [paper!.title.slice(0, 20)] } });
    expect((await pickSerendipityCandidate(repo, "2026-11-10"))?.title).toBe(second!.title);
    expect(researchContext(repo).directions).toEqual([]);
  } finally { vi.unstubAllEnvs(); repo.close(); }
});

it.each(["Cognitive load in image segmentation","Causal inference in cancer patients","Protein structure and active inference","Credit assignment in quantum optics","Molecular dynamics and causal discovery"])("keeps original cross-domain evidence for %s",title=>{
 expect(gate({title,abstract:experiment}).rejected).toBe(false);
});
