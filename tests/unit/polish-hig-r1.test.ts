import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiModelsResponse, Paper } from "@/shared";
import {
  buildEvolutionTimelineLayout,
  formatCompactCount,
  resolveTimelineAxisMode,
  TIMELINE_PLOT_W,
  type TimelineInputItem,
} from "@/components/backfill/evolution-timeline-layout";
import {
  splitLibraryExcerptSegments,
  venueLabelFallbackOf,
} from "@/components/library/library-view";
import {
  findEmptyMatrixColumnKeys,
  isEffectivelyEmptyMatrixValue,
} from "@/components/library/library-query";
import {
  decodeHtmlEntities,
  formatReaderAbstract,
} from "@/components/reader/abstract-format";
import {
  computeFocusedScholarGraphLayout,
  computeScholarGraphLayout,
  partitionScholarGraphNodes,
  zoomAroundAnchor,
  type GraphLayoutNode,
} from "@/components/scholars/scholar-graph-layout";
import {
  formatModelDisplayName,
  resolveActiveModel,
} from "@/components/steward/panel";

describe("Scholar graph focused layout, isolated tray & anchor zoom", () => {
  const nodes: GraphLayoutNode[] = [
    {
      id: "s1",
      openAlexId: "A1001",
      displayName: "Dana Márquez",
      group: "primary",
      followedAt: "2026-12-01T00:00:00.000Z",
      citedByCount: 45000,
    },
    {
      id: "s2",
      openAlexId: "A1002",
      displayName: "Sam Rowan",
      group: "primary",
      followedAt: "2026-12-01T00:00:00.000Z",
      citedByCount: 38000,
    },
    {
      id: "s3",
      openAlexId: "A1003",
      displayName: "Robin Fields",
      group: "primary",
      followedAt: "2026-12-01T00:00:00.000Z",
      citedByCount: 52000,
    },
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `iso-${idx}`,
      openAlexId: `A200${idx}`,
      displayName: `Isolated Scholar ${idx}`,
      group: idx % 2 === 0 ? "primary" : "general_ai",
      followedAt: idx === 0 ? "2026-12-02T00:00:00.000Z" : null,
      citedByCount: 1000 + idx * 100,
    })),
  ];

  const edges = [
    { source: "s1", target: "s2", weight: 5 },
    { source: "s2", target: "s3", weight: 3 },
  ];

  it("partitions connected components from isolated scholars cleanly", () => {
    const part = partitionScholarGraphNodes(nodes, edges);
    expect(part.connectedNodes.map((n) => n.id)).toEqual(["s2", "s3", "s1"]);
    expect(part.isolatedNodes).toHaveLength(10);
    // Followed isolated scholar comes first in the isolated tray
    expect(part.isolatedNodes[0]?.id).toBe("iso-0");
  });

  it("tightly fits viewBox to connected subgraph without isolated nodes inflating canvas", () => {
    const legacy = computeScholarGraphLayout(nodes, edges);
    const focused = computeFocusedScholarGraphLayout(nodes, edges);

    expect(focused.hasConnectedSubgraph).toBe(true);
    expect(focused.connectedIds).toHaveLength(3);
    expect(focused.isolatedIds).toHaveLength(10);
    expect(Object.keys(focused.positions)).toHaveLength(3);

    // Focused viewBox is tighter than legacy concentric layout with 10 outer isolated nodes
    expect(focused.width).toBeLessThanOrEqual(legacy.width);
    expect(focused.height).toBeLessThanOrEqual(legacy.height);
    expect(focused.focalCenter.x).toBeGreaterThan(0);
    expect(focused.focalCenter.x).toBeLessThan(focused.width);
    expect(focused.focalCenter.y).toBeGreaterThan(0);
    expect(focused.focalCenter.y).toBeLessThan(focused.height);
  });

  it("falls back cleanly when graph has zero edges", () => {
    const focused = computeFocusedScholarGraphLayout(nodes.slice(0, 4), []);
    expect(focused.hasConnectedSubgraph).toBe(false);
    expect(focused.isolatedIds).toEqual([]);
    expect(Object.keys(focused.positions)).toHaveLength(4);
  });

  it("keeps anchor point fixed across repeated zoom-in steps (no top-node clipping)", () => {
    const anchor = { x: 340, y: 210 };
    let state = { zoom: 1, pan: { x: 0, y: 0 } };

    for (let step = 0; step < 3; step += 1) {
      state = zoomAroundAnchor({
        zoom: state.zoom,
        pan: state.pan,
        nextZoom: state.zoom + 0.25,
        anchor,
      });
    }

    expect(state.zoom).toBeCloseTo(1.75, 2);
    // Screen projection of world point `anchor`: anchor * zoom + pan === anchor
    const projectedX = anchor.x * state.zoom + state.pan.x;
    const projectedY = anchor.y * state.zoom + state.pan.y;
    expect(projectedX).toBeCloseTo(anchor.x, 1);
    expect(projectedY).toBeCloseTo(anchor.y, 1);
  });
});

describe("Evolution timeline multi-year and single-year layout", () => {
  beforeEach(() => {
    vi.setSystemTime("2026-01-01T00:00:00+08:00");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("switches to 12-month axis when a single year is selected", () => {
    const singleFromFilter = resolveTimelineAxisMode("2024");
    expect(singleFromFilter.kind).toBe("single_year");
    if (singleFromFilter.kind === "single_year") {
      expect(singleFromFilter.year).toBe(2024);
      expect(singleFromFilter.months).toHaveLength(12);
    }

    const singleFromRange = resolveTimelineAxisMode("all", [2025, 2025]);
    expect(singleFromRange.kind).toBe("single_year");

    const multi = resolveTimelineAxisMode("all", [2015, 2026]);
    expect(multi.kind).toBe("multi_year");
    if (multi.kind === "multi_year") {
      expect(multi.years[0]).toBe(2000);
      expect(multi.years[multi.years.length - 1]).toBe(2026);
    }
  });

  it("formats large counts compactly and keeps column labels well-spaced", () => {
    expect(formatCompactCount(232)).toBe("232");
    expect(formatCompactCount(1225)).toBe("1.2k");
    expect(formatCompactCount(3928)).toBe("3.9k");

    const items: TimelineInputItem[] = [
      { id: "p1", publicationDate: "2015-06-12", citationCount: 1500, matchedDirectionIds: ["d1"] },
      { id: "p2", publicationDate: "2024-02-10", citationCount: 42, matchedDirectionIds: ["d1"] },
      { id: "p3", publicationDate: "2026-03-01", citationCount: 5, matchedDirectionIds: ["d2"] },
    ];

    const multiLayout = buildEvolutionTimelineLayout({
      items,
      axisMode: resolveTimelineAxisMode("all"),
      isFollowed: () => false,
    });
    expect(multiLayout.columnStep).toBeCloseTo((1040 - 58 - 38) / (2026 - 2000));
    expect(multiLayout.plottedNodes).toHaveLength(3);
  });

  it("spreads single-year papers across the full 12-month horizontal axis", () => {
    const items: TimelineInputItem[] = [
      { id: "jan", publicationDate: "2024-01-15", citationCount: 30, matchedDirectionIds: ["d1"] },
      { id: "jun", publicationDate: "2024-06-20", citationCount: 80, matchedDirectionIds: ["d1"] },
      { id: "dec", publicationDate: "2024-12-05", citationCount: 15, matchedDirectionIds: ["d2"] },
    ];

    const layout = buildEvolutionTimelineLayout({
      items,
      axisMode: resolveTimelineAxisMode("2024"),
      isFollowed: () => false,
    });

    const xs = layout.plottedNodes.map((n) => n.x);
    const horizontalSpan = Math.max(...xs) - Math.min(...xs);
    expect(horizontalSpan).toBeGreaterThanOrEqual(TIMELINE_PLOT_W * 0.75);
    expect(layout.columnStats.map((c) => c.label)).toEqual([
      "1月",
      "2月",
      "3月",
      "4月",
      "5月",
      "6月",
      "7月",
      "8月",
      "9月",
      "10月",
      "11月",
      "12月",
    ]);
  });
});

describe("Reader AI model selector state & structured abstract formatting", () => {
  const sampleModels: AiModelsResponse = {
    providers: [
      {
        id: "deepseek",
        label: "DeepSeek",
        defaultModel: "deepseek-chat",
        availableModels: ["deepseek-chat", "deepseek-reasoner"],
        baseUrl: "https://api.deepseek.com",
        hasKey: true,
        configured: true,
        source: "saved",
        maskedKey: "test-***1234",
      },
      {
        id: "openai",
        label: "OpenAI",
        defaultModel: "gpt-4.1",
        availableModels: ["gpt-4.1", "gpt-4o"],
        baseUrl: "https://api.openai.com/v1",
        hasKey: false,
        configured: false,
        source: "none",
        maskedKey: null,
      },
      {
        id: "gemini",
        label: "Google Gemini",
        defaultModel: "gemini-2.5-pro",
        availableModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
        baseUrl: "https://generativelanguage.googleapis.com",
        hasKey: true,
        configured: true,
        source: "env",
        maskedKey: "key***",
      },
    ],
    activeChat: {
      provider: "deepseek",
      model: "deepseek-chat",
      label: "DeepSeek · deepseek-chat",
    },
    activeReader: {
      provider: "gemini",
      model: "gemini-2.5-pro",
      label: "Gemini · gemini-2.5-pro",
    },
  };

  it("resolves activeReader separately from activeChat and respects local overrides", () => {
    const readerModel = resolveActiveModel("reader", sampleModels);
    expect(readerModel.provider).toBe("gemini");
    expect(readerModel.model).toBe("gemini-2.5-pro");
    expect(readerModel.label).toBe("Gemini 2.5 Pro");
    expect(readerModel.configured).toBe(true);

    const chatModel = resolveActiveModel("chat", sampleModels);
    expect(chatModel.provider).toBe("deepseek");
    expect(chatModel.label).toBe("DeepSeek Chat");

    const overridden = resolveActiveModel("reader", sampleModels, {
      provider: "deepseek",
      model: "deepseek-reasoner",
      label: formatModelDisplayName("deepseek", "deepseek-reasoner"),
    });
    expect(overridden.label).toBe("DeepSeek Reasoner");
    expect(overridden.configured).toBe(true);
  });

  it("decodes HTML entities, fixes glued URLs, and splits long abstracts into paragraphs", () => {
    expect(
      decodeHtmlEntities(
        "both &quot;modeling&quot; &amp;quot;testing&amp;quot; don&#x2019;t fail &#39;ok&#39;",
      ),
    ).toBe('both "modeling" "testing" don’t fail \'ok\'');

    const longRaw =
      "We study multilingual document retrieval in &quot;AI-assisted&quot; search systems. " +
      "Prior methods conflate index compression gains with ranking quality. " +
      "We propose a causal comparison model that separates retrieval quality from index compression. " +
      "Experiments on three real-world datasets show 4.2% AUC gains over strong baselines. " +
      "Our code is available athttps://github.com/example/retrieval-study for reproduction.";

    const sections = formatReaderAbstract(longRaw);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.paragraphs.length).toBeGreaterThanOrEqual(2);
    const joined = sections[0]!.paragraphs.join(" ");
    expect(joined).toContain('"AI-assisted"');
    expect(joined).toContain("at https://github.com/example/retrieval-study");
    expect(joined).not.toContain("&quot;");
  });
});

describe("Comparison matrix empty columns & library excerpt/venue formatting", () => {
  it("identifies 100% empty columns including placeholder text", () => {
    expect(isEffectivelyEmptyMatrixValue("无显式理论锚点")).toBe(true);
    expect(isEffectivelyEmptyMatrixValue("  — ")).toBe(true);
    expect(isEffectivelyEmptyMatrixValue("IRT + 图分析")).toBe(false);

    const rows = [
      {
        paperId: "p1",
        problemZh: "如何区分召回与重排效果",
        theoryAnchor: "无显式理论锚点",
        methodZh: "潜在因子解耦",
        datasetEval: "Corpus-A",
        limitationZh: "缺少纵向追踪",
        researchGapZh: "跨域检索测试",
      },
      {
        paperId: "p2",
        problemZh: "信息检索冷启动",
        theoryAnchor: "",
        methodZh: "图神经网络",
        datasetEval: "Corpus-B",
        limitationZh: "算力成本高",
        researchGapZh: "",
      },
    ];

    const result = findEmptyMatrixColumnKeys(
      rows,
      ["problemZh", "theoryAnchor", "methodZh", "datasetEval", "limitationZh", "researchGapZh"],
      ["样本量与被试", "是否含跨域检索测试"],
      (row, col) => (col === "样本量与被试" && row.paperId === "p1" ? "N=320" : ""),
    );

    expect(result.emptyBuiltin).toEqual(["theoryAnchor"]);
    expect(result.emptyCustom).toEqual(["是否含跨域检索测试"]);
  });

  it("splits library excerpt markers onto dedicated lines and infers fallback venue names", () => {
    const segs = splitLibraryExcerptSegments(
      "做法：提出双流质量评估框架。发现：更新索引后跨域检索准确率提升 12%。",
    );
    expect(segs).toEqual([
      { label: "做法", body: "提出双流质量评估框架。" },
      { label: "发现", body: "更新索引后跨域检索准确率提升 12%。" },
    ]);

    const paperWithArxiv: Paper = {
      id: "p-arxiv",
      radarItemId: null,
      uniqueKey: "arxiv:2601.12345",
      title: "Sample",
      authors: ["A"],
      abstract: "",
      doi: null,
      arxivId: "2601.12345",
      externalUrl: "https://arxiv.org/abs/2601.12345",
      oaPdfUrl: null,
      pdfPath: null,
      parsedMdPath: null,
      pdfStatus: "none",
      readStatus: "unread",
      readProgress: 0,
      importance: 2,
      publishedAt: "2026-01-12",
      citationCount: null,
      briefMd: null,
      transferMd: null,
      directionIds: [],
      metadata: {},
      createdAt: "2026-01-12T00:00:00.000Z",
      updatedAt: "2026-01-12T00:00:00.000Z",
    };

    expect(venueLabelFallbackOf(paperWithArxiv)).toBe("arXiv");
  });
});
