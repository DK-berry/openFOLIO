import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderLocalized as renderToStaticMarkup } from "./i18n-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EvidenceTableArtifactV1,
  GateViewV1,
} from "@/shared/work-items-v1";
import type {
  ParallelCompareResponseV1,
  QuickExplainResponseV1,
  ReaderEchoItemV1,
  ReaderGlanceResponseV1,
} from "@/shared/reader-companion-v1";
import {
  buildOfflineCompareFallback,
  buildOfflineQuickExplainFallback,
  extractCitationHintFromText,
  fetchLibraryEcho,
  fetchParallelCompare,
  fetchQuickExplain,
  formatEchoNoteMarkdown,
  formatQuickExplainNote,
} from "@/components/reader/companion-api";
import { QuickExplainPopover } from "@/components/reader/quick-explain-popover";
import { CitationGlanceCard } from "@/components/reader/citation-glance-card";
import { EchoPopover } from "@/components/reader/echo-popover";
import { ParallelCompareCapsule } from "@/components/reader/parallel-pane";
import {
  buildCreateWorkItemPayload,
  fetchWorkItemEvents,
  MAX_EVIDENCE_COLUMNS,
  MAX_EVIDENCE_PAPERS,
  previewWatchScope,
  submitWorkDecision,
  workArtifactExportUrl,
} from "@/components/work/work-api";
import { NeedsYouGateCard } from "@/components/work/needs-you-gate-card";
import { EvidenceArtifactDrawer } from "@/components/work/evidence-artifact-drawer";
import { createRequest } from "@/server/research/work/store";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("v0.11.0 Reader Companion contracts & rendering", () => {
  it("extracts pure-click citation markers without keyboard modifiers", () => {
    expect(extractCitationHintFromText("[12]")).toEqual({ citationText: "[12]" });
    expect(extractCitationHintFromText("[3, 4]")).toEqual({
      citationText: "[3, 4]",
    });
    expect(
      extractCitationHintFromText("(Vaswani et al., 2017)"),
    ).toEqual({ citationText: "(Vaswani et al., 2017)" });
    expect(
      extractCitationHintFromText("See 10.1038/s41586-023-06221-2 for details"),
    ).toEqual({
      citationText: "10.1038/s41586-023-06221-2",
      doi: "10.1038/s41586-023-06221-2",
    });
    expect(extractCitationHintFromText("ordinary sentence without ref")).toBeNull();
  });

  it("degrades gracefully on offline Quick Explain and renders formula breakdown & two footer actions", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("service unavailable", { status: 503 }),
    );
    const offline = await fetchQuickExplain({
      paperId: "paper-1",
      page: 3,
      selectedText: "L(θ) = ∑_i (y_i - f_θ(x_i))^2",
    });
    expect(offline.offlineFallback).toBe(true);
    expect(offline.mode).toBe("formula");
    expect(offline.headline).toContain("离线兜底");

    const sampleResult: QuickExplainResponseV1 = {
      mode: "formula",
      headline: "均方误差目标函数",
      explanation: "用于衡量预测输出与观测目标之间的平均平方偏差。",
      formulaBreakdown: [
        { symbol: "θ", meaning: "待估计的模型参数" },
        { symbol: "y_i", meaning: "第 i 个样本的观测值" },
      ],
      offlineFallback: false,
    };

    const html = renderToStaticMarkup(
      createElement(QuickExplainPopover, {
        paperId: "paper-1",
        page: 3,
        selectedText: "L(θ) = ∑ (y_i - f_θ(x_i))^2",
        placement: { leftPx: 120, topPx: 80, above: true, caretOffsetPx: 0 },
        initialResult: sampleResult,
        onSaveToNote: () => {},
        onAskSteward: () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain("公式拆解");
    expect(html).toContain("均方误差目标函数");
    expect(html).toContain("待估计的模型参数");
    expect(html).toContain("记入笔记");
    expect(html).toContain("继续问管家");

    const md = formatQuickExplainNote("L(θ)", 3, sampleResult);
    expect(md).toContain("第 3 页");
    expect(md).toContain("`θ`：待估计的模型参数");
  });

  it("renders Citation Glance cleanly for both in-library and external-hint results", () => {
    const inLib: ReaderGlanceResponseV1 = {
      found: true,
      inLibrary: true,
      paper: {
        id: "paper-2",
        title: "High-Throughput Catalyst Screening via Graph Potentials",
        authors: ["Alice Chen", "Bob Li"],
        venue: "Nature Chemistry",
        year: 2025,
        tldrZh: "提出轻量图势能框架，显著加速候选材料筛选。",
        hasLocalPdf: true,
        starRating: 4,
        readStatus: "reading",
      },
    };
    const inLibHtml = renderToStaticMarkup(
      createElement(CitationGlanceCard, {
        loading: false,
        data: inLib,
        citationLabel: "[14]",
        onParallelCompare: () => {},
        onClose: () => {},
      }),
    );
    expect(inLibHtml).toContain("引文轻瞥");
    expect(inLibHtml).toContain("并排对照");
    expect(inLibHtml).toContain("全屏打开");
    expect(inLibHtml).toContain("已在文献库");
    expect(inLibHtml).toContain("★★★★");

    const externalOnly: ReaderGlanceResponseV1 = {
      found: false,
      inLibrary: false,
      externalHint: {
        citationText: "[29]",
        matchedTitle: "Adaptive Spectral Decomposition in Fluid Mechanics",
        searchQuery: "Adaptive Spectral Decomposition in Fluid Mechanics",
      },
    };
    const extHtml = renderToStaticMarkup(
      createElement(CitationGlanceCard, {
        loading: false,
        data: externalOnly,
        citationLabel: "[29]",
        onParallelCompare: () => {},
        onClose: () => {},
      }),
    );
    expect(extHtml).toContain("Google Scholar 检索");
    expect(extHtml).toContain("OpenAlex 检索");
    expect(extHtml).not.toContain("并排对照");
  });

  it("enforces local Echo exclusion of current paper and renders quiet badge without auto-popup", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          paperId: "paper-self",
          page: 2,
          elapsedMs: 4,
          warming: true,
          items: [
            {
              id: "self-leak",
              paperId: "paper-self",
              paperTitle: "Should Be Filtered",
              kind: "note",
              excerpt: "self",
              hasLocalPdf: true,
              score: 0.99,
              matchedTerms: ["x"],
            },
            {
              id: "echo-1",
              paperId: "paper-other",
              paperTitle: "Related Empirical Benchmark",
              kind: "highlight",
              excerpt: "Similar experimental control protocol on page 5.",
              page: 5,
              hasLocalPdf: true,
              score: 0.87,
              matchedTerms: ["control", "protocol"],
            },
          ] satisfies ReaderEchoItemV1[],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await fetchLibraryEcho("paper-self", 2);
    expect(res.warming).toBe(true);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.paperId).toBe("paper-other");

    const emptyBadgeHtml = renderToStaticMarkup(
      createElement(EchoPopover, {
        paperId: "paper-self",
        currentPage: 2,
        initialItems: [],
        onGlancePaper: () => {},
        onParallelPaper: () => {},
        onQuoteEcho: () => {},
      }),
    );
    expect(emptyBadgeHtml).toContain("库内回响");
    expect(emptyBadgeHtml).toContain('data-has-items="false"');
    expect(emptyBadgeHtml).not.toContain("data-reader-echo-popover");

    const populatedBadgeHtml = renderToStaticMarkup(
      createElement(EchoPopover, {
        paperId: "paper-self",
        currentPage: 2,
        initialItems: res.items,
        onGlancePaper: () => {},
        onParallelPaper: () => {},
        onQuoteEcho: () => {},
      }),
    );
    expect(populatedBadgeHtml).toContain('data-echo-count="1"');
    expect(formatEchoNoteMarkdown(res.items[0]!)).toContain("第 5 页");
  });

  it("renders Parallel Compare 3-row brief and falls back cleanly offline", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const fallback = await fetchParallelCompare(
      { leftPaperId: "p1", rightPaperId: "p2" },
      { leftTitle: "Paper A", rightTitle: "Paper B" },
    );
    expect(fallback.offlineFallback).toBe(true);
    expect(fallback.rows).toHaveLength(3);

    const sampleCompare: ParallelCompareResponseV1 = buildOfflineCompareFallback(
      "p1",
      "p2",
      "Paper A",
      "Paper B",
    );
    const html = renderToStaticMarkup(
      createElement(ParallelCompareCapsule, {
        leftPaperId: "p1",
        rightPaperId: "p2",
        leftTitle: "Paper A",
        rightTitle: "Paper B",
        initialCompare: sampleCompare,
      }),
    );
    expect(html).toContain("对照差异");
    expect(html).toContain("核心问题");
    expect(html).toContain("核心方法");
    expect(html).toContain("关键结论");
    expect(html).toContain("本地摘要兜底");
  });
});

describe("v0.11.0 Work Items, Persistent Needs-You Gate & Evidence Artifact contracts", () => {
  it("caps evidence_table payload at 12 papers and 3 columns with safe default budget", () => {
    const ids = Array.from({ length: 18 }, (_, i) => `paper-${i + 1}`);
    const cols = Array.from({ length: 5 }, (_, i) => ({
      id: `c${i + 1}`,
      label: `维度 ${i + 1}`,
    }));
    const payload = buildCreateWorkItemPayload({
      template: "evidence_table",
      title: "跨篇证据梳理",
      intent: "核对方法与结论",
      paperIds: ids,
      columns: cols,
    });
    expect(payload.paperIds).toHaveLength(MAX_EVIDENCE_PAPERS);
    expect(payload.columns).toHaveLength(MAX_EVIDENCE_COLUMNS);
    expect(payload.budget?.allowExternalModel).toBe(false);
    expect(createRequest.parse(payload).budget.maxCalls).toBe(0);
    expect(payload.requestId.length).toBeGreaterThan(6);
  });

  it("produces valid bounded model and subscription requests for the engine", () => {
    const base = {
      title: "核对来源",
      intent: "核对",
      paperIds: ["doc"],
      allowExternalModel: true,
      maxCalls: 60,
    };
    const table = createRequest.parse(
      buildCreateWorkItemPayload({ ...base, template: "evidence_table" }),
    );
    expect(table.budget.maxCalls).toBeGreaterThan(0);
    expect(table.budget.maxCalls).toBeLessThanOrEqual(12);
    const digest = createRequest.parse(
      buildCreateWorkItemPayload({
        ...base,
        template: "delta_digest",
        watchId: "watch-1",
      }),
    );
    expect(digest.watchId).toBe("watch-1");
    expect(digest.paperIds).toEqual([]);
    expect(digest.budget.allowExternalModel).toBe(false);
  });

  it("reads a replacement cursor in the active library and blocks a stale watch preview", async () => {
    vi.stubGlobal("document", {
      documentElement: { dataset: { librarySession: "first" } },
    });
    const replacement = { events: [], resetRequired: true, latestSeq: 0 };
    const send = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(replacement))
      .mockResolvedValueOnce(
        new Response(null, { headers: { "X-Library-Session": "next" } }),
      );
    expect(await fetchWorkItemEvents("work-1", 34)).toEqual(replacement);
    expect(send.mock.calls[0]?.[0]).toBe("/api/work-items/work-1/events?after=34");
    expect(new Headers(send.mock.calls[0]?.[1]?.headers).get("X-Library-Session")).toBe("first");
    await expect(
      previewWatchScope({ sourceType: "direction", sourceId: "direction-1" }),
    ).rejects.toThrow("文库已切换");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual([
      "/api/collections",
      expect.objectContaining({ method: "HEAD" }),
    ]);
  });

  it("surfaces HTTP 409 decision revision conflict once without silent retry", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "提案已更新至修订 #2，请确认最新选项。",
          currentRevision: 2,
          currentPlanRev: 3,
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await submitWorkDecision("work-1", {
      gateId: "gate-1",
      revision: 1,
      planRev: 2,
      choice: "proceed_with_gaps",
      requestId: "req-409-test",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      conflict: true,
      error: "提案已更新至修订 #2，请确认最新选项。",
      currentRevision: 2,
      currentPlanRev: 3,
    });
  });

  it("renders Needs-You Gate card with crisp recommended pill instead of parenthetical text", () => {
    const gate: GateViewV1 = {
      gateId: "gate-missing-pdf",
      itemId: "work-1",
      stepKey: "verify",
      revision: 2,
      planRev: 1,
      state: "open",
      title: "2 篇文献暂缺本地 PDF",
      question: "是否保留这 2 篇的摘要证据并标注缺口，继续汇总其余论文？",
      impactSummary: "其余 6 篇已完成逐页原文核对，总调用预计剩余 4 次。",
      options: [
        {
          id: "allow_gaps",
          label: "保留摘要并标注缺口继续",
          description: "快速交付完整矩阵，缺 PDF 单元格清晰标注「仅摘要」。",
          recommended: true,
        },
        {
          id: "skip_missing",
          label: "仅保留有全文 PDF 的 6 篇",
          description: "确保每格均有原句页码定位。",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(NeedsYouGateCard, {
        gate,
        onResolved: () => {},
        onRefreshRequested: () => {},
      }),
    );

    expect(html).toContain("待你拍板");
    expect(html).toContain("影响范围");
    expect(html).toContain('data-gate-recommended="true"');
    expect(html).toContain("推荐");
    expect(html).not.toContain("(Recommended)");
  });

  it("renders Evidence Artifact Drawer in both structured table mode and legacy markdown fallback", () => {
    const structured: EvidenceTableArtifactV1 = {
      artifactId: "art-1",
      seriesId: "series-1",
      edition: 2,
      title: "材料合成方法对照表",
      createdAt: "2026-12-27T08:00:00.000Z",
      columns: [
        { id: "method", label: "核心方法" },
        { id: "limit", label: "局限边界" },
      ],
      rows: [
        {
          paperId: "p-1",
          paperTitle: "Solvent-Free Catalytic Synthesis",
          venue: "JACS",
          year: 2025,
          pdfStatus: "parsed",
          cells: {
            method: {
              columnId: "method",
              value: "采用低温固相研磨实现无溶剂催化。",
              sourceKind: "pdf_quote",
              status: "verified",
              evidenceOrdinals: [1],
            },
            limit: {
              columnId: "limit",
              value: "高湿度环境下产率下降。",
              sourceKind: "abstract",
              status: "needs_review",
              evidenceOrdinals: [],
            },
          },
        },
      ],
      sources: [
        {
          ordinal: 1,
          paperId: "p-1",
          paperTitle: "Solvent-Free Catalytic Synthesis",
          sourceKind: "pdf_quote",
          page: 4,
          quote: "Mechanochemical grinding achieved 94% yield at 298 K.",
          status: "verified",
          pdfAvailable: true,
        },
      ],
      gapCount: 0,
    };

    const html = renderToStaticMarkup(
      createElement(EvidenceArtifactDrawer, {
        artifact: structured,
        onNavigate: () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain("材料合成方法对照表");
    expect(html).toContain("已核对原文");
    expect(html).toContain("仅摘要");
    expect(html).toContain('data-artifact-export-md="true"');
    expect(html).toContain('data-artifact-export-csv="true"');
    for (const format of ["markdown", "csv"] as const) {
      const url = workArtifactExportUrl("art-1", format);
      expect(url).toBe("/api/work-artifacts/art-1/export?format=" + format);
      expect(html).not.toContain('href="' + url + '"');
    }

    const legacyHtml = renderToStaticMarkup(
      createElement(EvidenceArtifactDrawer, {
        artifact: {
          ...structured,
          rows: [],
          legacyMarkdownOnly: true,
          markdown: "# 旧版对比汇总\n\n兼容展示正文。",
        },
        onNavigate: () => {},
        onClose: () => {},
      }),
    );
    expect(legacyHtml).toContain('data-artifact-legacy-markdown="true"');
    expect(legacyHtml).toContain("旧版对比汇总");
  });
});

describe("v0.11.0 HIG zero-shortcut & clean boundary guardrails", () => {
  const newUiFiles = [
    "src/components/reader/companion-api.ts",
    "src/components/reader/quick-explain-popover.tsx",
    "src/components/reader/citation-glance-card.tsx",
    "src/components/reader/echo-popover.tsx",
    "src/components/reader/parallel-pane.tsx",
    "src/components/work/work-api.ts",
    "src/components/work/needs-you-gate-card.tsx",
    "src/components/work/evidence-artifact-drawer.tsx",
    "src/components/work/work-item-wizard.tsx",
    "src/components/work/work-items-view.tsx",
    "src/components/work/watches-view.tsx",
  ];

  it("contains zero keyboard shortcuts or shortcut hints in all new v0.11.0 UI modules", () => {
    const shortcutHintRe = /(?:⌘|⌥|⌃|⇧|Ctrl\+|Alt\+|Cmd\+|Shift\+|快捷键|<kbd>)/i;
    for (const rel of newUiFiles) {
      const content = readFileSync(join(process.cwd(), rel), "utf8");
      expect(content, `${rel} must not contain keyboard shortcut hints`).not.toMatch(
        shortcutHintRe,
      );
    }
  });

  it("keeps offline Quick Explain copy discipline-neutral and free of boilerplate", () => {
    const fallback = buildOfflineQuickExplainFallback("Sample passage text");
    const blocked = [
      [25945, 32946],
      [35838, 22530],
      [23398, 20064, 20998, 26512],
    ].map((pts) => String.fromCodePoint(...pts));
    for (const term of blocked) {
      expect(fallback.explanation).not.toContain(term);
      expect(fallback.headline).not.toContain(term);
    }
    expect(fallback.headline.length).toBeLessThanOrEqual(40);
  });
});
