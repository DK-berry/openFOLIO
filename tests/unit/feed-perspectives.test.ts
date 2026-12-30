import { describe, expect, it, vi } from "vitest";
import {
  canContinueDiscovery,
  detectPageRegionsFromLayout,
  extractGraphicBoxesFromOpList,
  extractPaperTextEvidence,
  groupTextItemsIntoLines,
  type DiscoveryResult,
  type PdfGraphicBox,
} from "@/components/triage/feed-pdf-discovery";
import {
  buildReaderRegionHref,
  classifyRegionBucket,
  mapGalleryClipToFeedRegion,
} from "@/components/triage/adapters/regions-adapter";
import {
  buildFeedExploreDetail,
  sanitizeExploreCue,
} from "@/components/triage/adapters/explore-adapter";
import {
  emitFeedInterestSignal,
  MIN_VIEW_DWELL_MS,
} from "@/components/triage/adapters/recommendation-adapter";
import {
  buildPaperPerspectiveBundle,
  libraryPaperToFeedItem,
} from "@/components/triage/feed-perspective-model";
import { buildOverviewAbstractPlan } from "@/components/triage/abstract-findings";
import type { Paper, RadarFeedItem, ResearchProfile } from "@/shared";
import type { FigureClipItemV1 } from "@/shared/figure-gallery-v1";

const VALID_SHA = "a".repeat(64);
const VALID_ATTACHMENT = `paper-1:1:${VALID_SHA}`;

function makePaper(overrides: Partial<Paper> = {}): Paper {
  return {
    id: "paper-1",
    uniqueKey: "arxiv:1706.03762",
    title: "Attention Is All You Need",
    authors: ["Ashish Vaswani", "Noam Shazeer"],
    abstract:
      "We propose the Transformer architecture based solely on attention mechanisms. Our model achieves 28.4 BLEU on WMT 2014 English-to-German and 41.8 BLEU on English-to-French with O(n^2) complexity.",
    publishedAt: "2017-06-12",
    doi: null,
    arxivId: "1706.03762",
    externalUrl: "https://arxiv.org/abs/1706.03762",
    oaPdfUrl: "https://arxiv.org/pdf/1706.03762.pdf",
    citationCount: 120000,
    radarItemId: null,
    directionIds: ["dir-1"],
    pdfStatus: "ready",
    pdfPath: "data/pdfs/paper-1.pdf",
    parsedMdPath: null,
    readStatus: "unread",
    readProgress: 0,
    importance: 2,
    briefMd: null,
    transferMd: null,
    metadata: {
      pdfVersion: 1,
      pdfSha256: VALID_SHA,
      pageCount: 4,
      venueAbbr: "NeurIPS",
    },
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    ...overrides,
  };
}

describe("PDF layout region auto-discovery (unclipped PDFs)", () => {
  it("distinguishes a wrapped reference from a separated caption in the same column", () => {
    const raw = [
      { str: "Unrelated text", transform: [10, 0, 0, 10, 45, 684], width: 100, height: 10 },
      { str: "Sampling locations are detailed in", transform: [10, 0, 0, 10, 320, 684], width: 190, height: 10 },
      { str: "Figure 7. Our survey continued.", transform: [10, 0, 0, 10, 320, 672], width: 180, height: 10 },
      { str: "Figure 7: A map of the coast.", transform: [10, 0, 0, 10, 320, 450], width: 180, height: 10 },
    ];
    const regions = detectPageRegionsFromLayout({
      lines: groupTextItemsIntoLines(raw, 612, 792), page: 1,
      graphicBoxes: [], paperId: "survey", attachment: VALID_ATTACHMENT,
    });
    expect(regions.map((r) => r.caption)).toEqual(["Figure 7: A map of the coast."]);
  });

  it("groups PDF.js spans into ordered visual lines and detects figures, tables, and formulas", () => {
    const rawItems = [
      // Architecture figure caption below a graphic box on page 2
      {
        str: "Figure 1: The Transformer encoder-decoder model architecture.",
        transform: [10, 0, 0, 10, 72, 446],
        width: 340,
        height: 10,
      },
      // Inline cross-reference in prose should NOT be detected as a caption
      {
        str: "Figure 1 shows how attention connects every layer.",
        transform: [10, 0, 0, 10, 50, 390],
        width: 310,
        height: 10,
      },
      // Display equation with number + symbol definition
      {
        str: "Attention(Q, K, V) = softmax((Q K^T) / sqrt(d_k)) V   (1)",
        transform: [12, 0, 0, 12, 112, 322],
        width: 380,
        height: 12,
      },
      {
        str: "where Q denotes queries and K denotes keys of dimension d_k.",
        transform: [10, 0, 0, 10, 50, 290],
        width: 350,
        height: 10,
      },
      // Table caption + 3 multi-column rows
      {
        str: "Table 1: Ablation results on WMT 2014 benchmarks.",
        transform: [10, 0, 0, 10, 72, 220],
        width: 300,
        height: 10,
      },
      { str: "Model", transform: [10, 0, 0, 10, 80, 194], width: 40, height: 10 },
      { str: "BLEU", transform: [10, 0, 0, 10, 260, 194], width: 35, height: 10 },
      { str: "Base", transform: [10, 0, 0, 10, 80, 170], width: 35, height: 10 },
      { str: "27.3", transform: [10, 0, 0, 10, 260, 170], width: 30, height: 10 },
      { str: "Big", transform: [10, 0, 0, 10, 80, 146], width: 25, height: 10 },
      { str: "28.4", transform: [10, 0, 0, 10, 260, 146], width: 30, height: 10 },
    ];

    const lines = groupTextItemsIntoLines(rawItems, 612, 792);
    expect(lines.length).toBeGreaterThanOrEqual(7);

    const graphicBoxes: PdfGraphicBox[] = [
      { x: 0.12, y: 0.11, width: 0.76, height: 0.3, kind: "vector" },
    ];

    const regions = detectPageRegionsFromLayout({
      page: 2,
      lines,
      graphicBoxes,
      paperId: "paper-1",
      attachment: VALID_ATTACHMENT,
    });

    const figs = regions.filter((r) => r.kind === "figure");
    const tables = regions.filter((r) => r.kind === "table");
    const formulas = regions.filter((r) => r.kind === "formula");

    expect(figs).toHaveLength(1);
    expect(figs[0]!.bucket).toBe("model");
    expect(figs[0]!.caption).toContain("Figure 1: The Transformer");
    expect(figs[0]!.rect!.y).toBeLessThan(0.2);

    expect(tables).toHaveLength(1);
    expect(tables[0]!.bucket).toBe("experiment");
    expect(tables[0]!.tableRows).toEqual([
      ["Model", "BLEU"],
      ["Base", "27.3"],
      ["Big", "28.4"],
    ]);

    expect(formulas).toHaveLength(1);
    expect(formulas[0]!.bucket).toBe("formula");
    expect(formulas[0]!.caption).toContain("Eq. (1)");
    expect(formulas[0]!.symbolNotes?.[0]).toContain("where Q denotes queries");

    const textEv = extractPaperTextEvidence([{ page: 2, lines }]);
    expect(textEv.datasets).toContain("WMT 2014");
  });

  it("classifies experiment result figures into experiment bucket and architecture figures into model bucket", () => {
    expect(
      classifyRegionBucket(
        "figure",
        "Figure 3: Ablation accuracy curve across benchmark sizes.",
        "",
      ),
    ).toBe("experiment");
    expect(
      classifyRegionBucket(
        "figure",
        "Figure 1: Encoder-decoder multi-head attention architecture.",
        "",
      ),
    ).toBe("model");
    expect(
      classifyRegionBucket("table", "Table 2: Hyperparameters", ""),
    ).toBe("experiment");
    expect(classifyRegionBucket("formula", "Eq. (2)", "")).toBe("formula");
  });

  it("extracts PDF.js v5/v6 Float32Array constructPath bounds without top clipping and stops formula symbol notes cleanly", () => {
    const mockOps = {
      save: 10,
      restore: 11,
      transform: 12,
      paintImageXObject: 85,
      paintInlineImageXObject: 86,
      paintImageMaskXObject: 83,
      rectangle: 19,
      constructPath: 91,
    };
    const opList = {
      fnArray: [mockOps.constructPath],
      argsArray: [[19, [new Float32Array([72, 470, 468, 240])], new Float32Array([72, 470, 540, 710])]],
    };
    const boxes = extractGraphicBoxesFromOpList(opList, mockOps, 612, 792);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.y).toBeCloseTo(1 - 710 / 792, 2);
    expect(boxes[0]!.height).toBeCloseTo(240 / 792, 2);

    // Fallback without graphic boxes should skip short internal diagram labels and stop at section heading
    const fallbackLines = groupTextItemsIntoLines(
      [
        { str: "3. Model Architecture", transform: [13, 0, 0, 13, 50, 748], width: 160, height: 13 },
        { str: "Encoder Stack", transform: [11, 0, 0, 11, 146, 652], width: 90, height: 11 },
        { str: "Multi-Head Attention", transform: [10, 0, 0, 10, 132, 608], width: 110, height: 10 },
        { str: "Figure 1: Full encoder-decoder architecture.", transform: [10, 0, 0, 10, 72, 446], width: 260, height: 10 },
        { str: "Attention(Q, K, V) = softmax((Q K^T) / sqrt(d_k)) V (1)", transform: [12, 0, 0, 12, 112, 322], width: 380, height: 12 },
        { str: "where Q denotes queries and K denotes keys of dimension d_k.", transform: [10, 0, 0, 10, 50, 290], width: 350, height: 10 },
        { str: "Multi-head attention projects queries with learned linear projections:", transform: [10, 0, 0, 10, 50, 272], width: 360, height: 10 },
      ],
      612,
      792,
    );
    const detected = detectPageRegionsFromLayout({
      page: 2,
      lines: fallbackLines,
      graphicBoxes: [],
      paperId: "paper-1",
      attachment: VALID_ATTACHMENT,
    });
    const fig = detected.find((r) => r.kind === "figure");
    expect(fig?.rect?.y).toBeLessThan(0.12);
    const eq = detected.find((r) => r.kind === "formula");
    expect(eq?.symbolNotes).toEqual([
      "where Q denotes queries and K denotes keys of dimension d_k.",
    ]);
  });
});

describe("Cross-line adapters (B regions, C explore, D interest-signal)", () => {
  it("builds verified B.md reader jump URLs and refuses unverified attachments", () => {
    const valid = buildReaderRegionHref({
      paperId: "paper-1",
      page: 3,
      inspect: "figure",
      attachment: VALID_ATTACHMENT,
      rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.3 },
    });
    expect(valid).toContain("/reader/paper-1?");
    expect(valid).toContain("page=3");
    expect(valid).toContain("inspect=figure");
    expect(valid).toContain(`attachment=${encodeURIComponent(VALID_ATTACHMENT)}`);
    expect(valid).toContain("rect=0.1000%2C0.2000%2C0.5000%2C0.3000");

    expect(
      buildReaderRegionHref({
        paperId: "paper-1",
        page: 3,
        inspect: "figure",
        attachment: undefined,
      }),
    ).toBeNull();
  });

  it("enforces C.md explore guardrails: short cue only and omits page/attachment when unverified", () => {
    const longAbstract = "Sentence one describes the core attention block. ".repeat(15);
    const cue = sanitizeExploreCue(longAbstract);
    expect(cue).toBeDefined();
    expect(cue!.length).toBeLessThanOrEqual(240);

    const noAttach = buildFeedExploreDetail({
      paperId: "paper-1",
      kind: "model",
      page: 2,
      attachment: undefined,
      text: "Multi-head attention projection",
    });
    expect(noAttach.page).toBeUndefined();
    expect(noAttach.attachment).toBeUndefined();
    expect(noAttach.temporarySessionId).toBeTruthy();

    const verified = buildFeedExploreDetail({
      paperId: "paper-1",
      kind: "figure",
      page: 2,
      attachment: VALID_ATTACHMENT,
      rect: { x: 0.1, y: 0.1, width: 0.6, height: 0.3 },
      text: "Figure 2: Multi-Head Attention",
    });
    expect(verified.page).toBe(2);
    expect(verified.attachment).toBe(VALID_ATTACHMENT);
    expect(verified.rect).toEqual({ x: 0.1, y: 0.1, width: 0.6, height: 0.3 });
  });

  it("emits ONLY D.md folio:interest-signal with strict anti-noise and dwell guards", () => {
    const received: CustomEvent[] = [];
    const fakeWindow = {
      dispatchEvent: vi.fn((ev: Event) => {
        received.push(ev as CustomEvent);
        return true;
      }),
    };
    vi.stubGlobal("window", fakeWindow);
    try {
      // Overview dwell must be rejected
      expect(
        emitFeedInterestSignal({
          signalKind: "view_dwell",
          paperId: "paper-1",
          view: "overview",
          dwellMs: 8000,
          sourceSurface: "feed_card",
        }),
      ).toBeNull();

      // Short dwell < 4000ms must be rejected
      expect(
        emitFeedInterestSignal({
          signalKind: "view_dwell",
          paperId: "paper-1",
          view: "model",
          dwellMs: MIN_VIEW_DWELL_MS - 1,
          sourceSurface: "feed_card",
        }),
      ).toBeNull();

      // First formula view (revisitCount = 1) must be rejected
      expect(
        emitFeedInterestSignal({
          signalKind: "formula_revisit",
          paperId: "paper-1",
          view: "formula",
          revisitCount: 1,
          sourceSurface: "feed_card",
        }),
      ).toBeNull();

      // Genuine figure zoom emits exact folio:interest-signal
      const zoomed = emitFeedInterestSignal({
        signalKind: "figure_zoom",
        paperId: "paper-1",
        radarItemId: "radar-1",
        page: 2,
        kind: "figure",
        view: "model",
        attachment: VALID_ATTACHMENT,
        anchorId: "disc:p2:fig:1",
        rect: { x: 0.1, y: 0.1, width: 0.7, height: 0.35 },
        hintText: "Figure 1: Encoder-Decoder",
        sourceSurface: "feed_card",
        temporarySessionId: "temp-1",
        occurredAt: 1700000000000,
      });
      expect(zoomed).not.toBeNull();
      expect(received).toHaveLength(1);
      expect(received[0]!.type).toBe("folio:interest-signal");
      expect(received[0]!.detail).toMatchObject({
        signalKind: "figure_zoom",
        paperId: "paper-1",
        page: 2,
        attachment: VALID_ATTACHMENT,
        anchorId: "disc:p2:fig:1",
        temporarySessionId: "temp-1",
        occurredAt: 1700000000000,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Five-perspective bundle differentiation (abstract-only vs unclipped PDF vs clips)", () => {
  const checked: DiscoveryResult = {
    paperId: "paper-1",
    attachment: VALID_ATTACHMENT,
    status: "no_structure",
    scannedPages: 2,
    totalPages: 2,
    elapsedMs: 12,
    regions: [],
    textEvidence: {
      openingExcerpts: [], methodExcerpts: [], experimentExcerpts: [],
      datasets: [], ablationExcerpts: [],
    },
  };

  it("only offers to continue a partial, successful inspection below the global page limit", () => {
    expect(canContinueDiscovery(null)).toBe(false);
    expect(canContinueDiscovery(checked)).toBe(false);
    expect(canContinueDiscovery({ ...checked, totalPages: 20 })).toBe(true);
    expect(canContinueDiscovery({ ...checked, status: "ready", totalPages: 20, scannedPages: 13 })).toBe(true);
    expect(canContinueDiscovery({ ...checked, status: "error", totalPages: 20 })).toBe(false);
    expect(canContinueDiscovery({ ...checked, totalPages: 20, scannedPages: 14 })).toBe(false);
  });

  function localBundle(discovery?: DiscoveryResult) {
    const linkedPaper = makePaper({
      title: "A field survey",
      abstract: "We compare different sources using COCO and ERA5.",
    });
    return buildPaperPerspectiveBundle({
      item: libraryPaperToFeedItem(linkedPaper), linkedPaper, discovery,
      locale: "zh-CN", directionNames: [],
    });
  }

  it("separates local PDF loading, failure and a completed empty scan from absent files", () => {
    expect(localBundle()).toMatchObject({ pdfState: "discovering", materialKind: "pdf_discovering" });
    expect(localBundle({ ...checked, status: "error", scannedPages: 0 })).toMatchObject({
      pdfState: "error", materialKind: "pdf_error",
    });
    expect(localBundle(checked)).toMatchObject({
      pdfState: "checked", materialKind: "pdf_no_structure", primaryVisual: null,
      modelRegions: [], experimentRegions: [], formulaRegions: [],
    });
  });

  it.each([
    ["formula", "formula"],
    ["table", "experiment"],
  ] as const)("previews a lone %s in its own perspective without changing PDF availability", (kind, bucket) => {
    const bundle = localBundle({
      ...checked,
      status: "ready",
      regions: [{
        id: "region", paperId: checked.paperId, page: 1, kind, bucket,
        caption: "", text: "", cropImageUrl: "blob:crop", evidence: [], source: "reader-regions",
      }],
    });
    expect(bundle.pdfState).toBe("checked");
    expect(bundle.modelRegions).toHaveLength(0);
    expect(bundle.primaryVisual).toMatchObject({ kind, bucket });
    if (kind === "formula") expect(bundle.experimentRegions).toHaveLength(0);
  });

  it("deduplicates benchmark spellings within and across the PDF and abstract", () => {
    const bundle = localBundle({
      ...checked,
      textEvidence: {
        ...checked.textEvidence,
        datasets: ["coco", "Field Atlas", "FIELD   ATLAS", "era5", "Field Atlas II"],
      },
    });
    expect(bundle.abstractDatasets).toEqual(["COCO", "ERA5", "Field Atlas", "Field Atlas II"]);
  });

  const profile: ResearchProfile = {
    id: "local",
    markdown: "# Researcher\nFocusing on efficient attention mechanisms.",
    details: {
      researchLines: ["Attention Mechanisms"],
      theories: ["Scaled Dot-Product Attention"],
      technologies: ["PyTorch"],
      preferences: [],
      exclusions: [],
    },
    updatedAt: "2026-12-29T00:00:00.000Z",
  };

  it("honestly differentiates abstract-only radar items from PDF-ready library papers", () => {
    const abstractItem: RadarFeedItem = {
      id: "radar-abs",
      uniqueKey: "arxiv:2205.14135",
      title: "FlashAttention: Fast and Memory-Efficient Exact Attention",
      authors: ["Tri Dao"],
      abstract:
        "We propose FlashAttention, an IO-aware exact attention algorithm that achieves 15% speedup on BERT-large and 3x speedup on GPT-2.",
      publishedAt: "2022-05-27",
      doi: null,
      arxivId: "2205.14135",
      externalUrl: "https://arxiv.org/abs/2205.14135",
      oaPdfUrl: "https://arxiv.org/pdf/2205.14135.pdf",
      citationCount: 4800,
      venueId: null,
      editionId: null,
      aiScore: 92,
      aiTldr: "利用分块减少显存读写\n做法：按 SRAM 分块计算\n发现：GPT-2 提速 3 倍",
      aiTransferNote: "可迁移到长序列评测基线",
      matchedDirectionIds: ["dir-1"],
      authorProfiles: [],
      venueFullName: null,
      venueTier: null,
      triageStatus: "new",
      fetchedAt: "2026-12-29T00:00:00.000Z",
    };

    const absBundle = buildPaperPerspectiveBundle({
      item: abstractItem,
      profile,
      directionNames: ["高效序列建模"],
      locale: "zh-CN",
    });
    expect(absBundle.materialKind).toBe("abstract_only");
    expect(absBundle.pdfState).toBe("missing");
    expect(absBundle.modelRegions).toHaveLength(0);
    expect(absBundle.abstractQuantSignals).toContain("15%");
    expect(absBundle.abstractDatasets).toContain("BERT-large");
    expect(absBundle.inspiration.hasAiTransfer).toBe(true);
    expect(absBundle.inspiration.profileOverlaps.length).toBeGreaterThan(0);

    const libPaper = makePaper();
    const libFeedItem = libraryPaperToFeedItem(libPaper);
    const clip: FigureClipItemV1 = {
      id: "clip-1",
      paperId: libPaper.id,
      paperTitle: libPaper.title,
      paperShortTitle: libPaper.title,
      page: 2,
      imageUrl: `/api/papers/${libPaper.id}/highlights/clip-1/image`,
      mimeType: "image/png",
      clipType: "architecture",
      captionZh: "Transformer 编码器与解码器整体结构",
      captionEn: "Transformer encoder-decoder architecture",
      tags: ["transformer"],
      captionStatus: "ready",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
    };
    const clipRegion = mapGalleryClipToFeedRegion(clip, VALID_ATTACHMENT);
    expect(clipRegion.bucket).toBe("model");

    const pdfBundle = buildPaperPerspectiveBundle({
      item: libFeedItem,
      linkedPaper: libPaper,
      clips: [clip],
      profile,
      directionNames: ["高效序列建模"],
      locale: "zh-CN",
    });
    expect(pdfBundle.materialKind).toBe("pdf_with_visuals");
    expect(pdfBundle.modelRegions).toHaveLength(1);
    expect(pdfBundle.attachment).toBe(VALID_ATTACHMENT);
  });
});

describe("Overview findings-first verbatim abstract planner", () => {
  it("promotes English and Chinese structured RESULTS/CONCLUSIONS while keeping LIMITATIONS in context and preserving raw JATS markup verbatim", () => {
    const jatsRaw = [
      "<jats:title>ABSTRACT</jats:title>",
      "<jats:sec><jats:title>Background</jats:title><jats:p>Complex instrument arrays require process‐oriented diagnostics across changing field environments.</jats:p></jats:sec>",
      "<jats:sec><jats:title>Objectives</jats:title><jats:p>Validate an interactive calibration suite for multi‐factor sensor monitoring.</jats:p></jats:sec>",
      "<jats:sec><jats:title>Methods</jats:title><jats:p>Logs from 940 stations were analysed using RMSEA<jats:sub>2</jats:sub> and item‐level fit indices.</jats:p></jats:sec>",
      "<jats:sec><jats:title>Results</jats:title><jats:p>Model fit was acceptable (RMSEA<jats:sub>2</jats:sub>\u2009=\u20090.064, 90% CI\u2009=\u20090.058–0.071), with 78.4% passing baseline drift checks and 39.2% passing multi‐factor stress probes.</jats:p></jats:sec>",
      "<jats:sec><jats:title>Conclusions</jats:title><jats:p>Interactive probes provide granular diagnostic profiles beyond aggregate scores.</jats:p></jats:sec>",
      "<jats:sec><jats:title>Limitations</jats:title><jats:p>Results remain bounded to temperate lowland stations and require cross‐climate replication.</jats:p></jats:sec>",
    ].join("\n");
    const enPlan = buildOverviewAbstractPlan(jatsRaw);
    expect(enPlan?.kind).toBe("structured");
    expect(enPlan?.orderedSections.map((s) => s.label)).toEqual([
      "BACKGROUND", "OBJECTIVES", "METHODS", "RESULTS", "CONCLUSIONS", "LIMITATIONS",
    ]);
    expect(enPlan?.findingSections.map((s) => s.label)).toEqual([
      "RESULTS",
      "CONCLUSIONS",
    ]);
    expect(enPlan?.contextSections.map((s) => s.label)).toEqual([
      "BACKGROUND",
      "OBJECTIVES",
      "METHODS",
      "LIMITATIONS",
    ]);
    const allText = [
      ...(enPlan?.findingSections ?? []),
      ...(enPlan?.contextSections ?? []),
    ]
      .flatMap((s) => s.paragraphs)
      .join(" ");
    for (const token of ["940", "RMSEA₂", "0.064", "0.058–0.071", "78.4%", "39.2%", "temperate lowland"]) {
      expect(allText).toContain(token);
    }

    const zhPlan = buildOverviewAbstractPlan(
      "背景：传统静态诊断难以刻画状态迁移。\n\n方法：提出跨尺度贝叶斯框架。\n\n结果：AUC 达到 0.912，较基线提升 6.8%。\n\n结论：因果先验显著提升可解释性。\n\n局限性：尚需在跨区域样本中进一步检验。",
    );
    expect(zhPlan?.kind).toBe("structured");
    expect(zhPlan?.orderedSections.map((s) => s.label)).toEqual(["背景", "方法", "结果", "结论", "局限性"]);
    expect(zhPlan?.findingSections.map((s) => s.label)).toEqual(["结果", "结论"]);
    expect(zhPlan?.contextSections.map((s) => s.label)).toEqual(["背景", "方法", "局限性"]);
  });

  it("extracts verbatim trailing findings from long unstructured prose with zero duplication and never fabricates on short/no-result abstracts", () => {
    const longProse = buildOverviewAbstractPlan(
      "Operational flood forecasting systems frequently treat surface runoff and subsurface routing as loosely coupled modules calibrated on stationary historical records. Under intensifying compound precipitation events, multi-day soil saturation alters lag times across heterogeneous catchments. In this longitudinal study, we assemble twelve years of hourly gauge observations across N = 42 temperate watersheds spanning four elevation zones. Results show that the coupled architecture reduces peak-flow RMSE by 18.4% (p < 0.001) during extreme storm clusters. Ablation analyses further demonstrate that antecedent moisture gating accounts for more than half of the tail-error reduction.",
    );
    expect(longProse?.kind).toBe("prose");
    expect(longProse?.proseFindingSentences).toHaveLength(2);
    expect(longProse?.proseFindingSentences[0]).toContain("18.4%");
    const joinedContext = (longProse?.proseContextParagraphs ?? []).join(" ");
    expect(joinedContext).not.toContain("reduces peak-flow RMSE by 18.4%");

    const shortNoResult = buildOverviewAbstractPlan(
      "We outline a lightweight open schema for recording station interaction events across tablet and desktop tools. The protocol focuses on transparent consent and minimal metadata fields.",
    );
    expect(shortNoResult?.kind).toBe("prose");
    expect(shortNoResult?.isShort).toBe(true);
    expect(shortNoResult?.findingSections).toEqual([]);
    expect(shortNoResult?.proseFindingSentences).toEqual([]);

    const namedModelProse = buildOverviewAbstractPlan(
      "Sequence encoders are widely used across long-context instrumentation pipelines, yet quadratic scaling limits deployment on continuous multi-year sensor streams. ".repeat(
        3,
      ) +
        "Our Mamba-3B model outperforms baseline architectures of the same size and matches models twice its size on continuous sequence modeling.",
    );
    expect(namedModelProse?.proseFindingSentences).toHaveLength(1);
    expect(namedModelProse?.proseFindingSentences[0]).toContain("outperforms");
  });

  it("falls back to original reading order on hypotheses, proposals, prior work/citations, negations, limitations, and trailing caveats", () => {
    const pad =
      "Continuous sensor networks operate under shifting seasonal conditions across coastal observatories. Calibrating multi-channel records remains challenging when drift interacts with nonlinear thermal noise. We describe the experimental setup and sampling schedule across twelve stations. ";

    const cases = [
      // Hypothesis / expected outcome
      pad +
        "We hypothesize that our proposed model will outperform existing baselines and achieve 20% lower latency in upcoming trials.",
      // Planned / proposed / future research
      pad +
        "This planned study protocol aims to investigate whether our framework improves calibration, and future work should evaluate whether results show cross-basin transfer.",
      // Prior work & citations
      pad +
        "Previous studies have shown that prior results indicate strong seasonal bias, and Smith et al. (2022) found that deep encoders outperform linear baselines [12].",
      // Negation / non-finding
      pad +
        "In our evaluation, we did not find significant evidence that the coupled encoder improves recall, and our model failed to outperform simple heuristics.",
      // Limitations
      pad +
        "A key limitation of our evaluation is that results show high variance in arid basins and cannot be generalized beyond this cohort.",
      // Contrastive caveat right after a positive sentence (must NOT pluck away from caveat)
      pad +
        "Results show that the coupled architecture reduces peak-flow error by 12.1% on dry basins. However, this improvement disappears entirely under heavy storm regimes.",
      // Chinese proposal / hypothesis / prior work / limitation
      "多源异构传感轨迹在复杂环境中面临显著漂移问题，传统静态校准策略难以长期保持稳健性，亟需建立系统化的跨站点评测规范与公开数据基准，以支撑后续对比实验与可复现验证。既往研究表明深度模型在理想条件下显著提升精度，本文拟开展大规模实测以验证所提框架是否有效，受限于样本规模相关结果尚待进一步检验。",
    ];

    for (const sample of cases) {
      const plan = buildOverviewAbstractPlan(sample);
      expect(plan?.kind).toBe("prose");
      expect(
        plan?.proseFindingSentences,
        `Should fall back to original order for: ${sample.slice(-110)}`,
      ).toEqual([]);
      expect(plan?.proseContextParagraphs).toEqual(plan?.paragraphs);
    }
  });

  it("preserves verbatim original order when prose sentences have dangling pronouns/referents, numbered enumerations, or mixed bilingual halves", () => {
    // 1. Real ResNet (arXiv:1512.03385) abstract + general anaphora/referent-dependent endings
    const resnetAbstract =
      "Deeper neural networks are more difficult to train. We present a residual learning framework to ease the training of networks that are substantially deeper than those used previously. We explicitly reformulate the layers as learning residual functions with reference to the layer inputs, instead of learning unreferenced functions. We provide comprehensive empirical evidence showing that these residual networks are easier to optimize, and can gain accuracy from considerably increased depth. On the ImageNet dataset we evaluate residual nets with a depth of up to 152 layers---8x deeper than VGG nets but still having lower complexity. An ensemble of these residual nets achieves 3.57% error on the ImageNet test set. This result won the 1st place on the ILSVRC 2015 classification task. We also present analysis on CIFAR-10 with 100 and 1000 layers.\n" +
      "The depth of representations is of central importance for many visual recognition tasks. Solely due to our extremely deep representations, we obtain a 28% relative improvement on the COCO object detection dataset. Deep residual nets are foundations of our submissions to ILSVRC &amp; COCO 2015 competitions, where we also won the 1st places on the tasks of ImageNet detection, ImageNet localization, COCO detection, and COCO segmentation.";

    const resnetPlan = buildOverviewAbstractPlan(resnetAbstract);
    expect(resnetPlan?.kind).toBe("prose");
    expect(resnetPlan?.proseFindingSentences).toEqual([]);
    expect(resnetPlan?.proseContextParagraphs).toEqual(resnetPlan?.paragraphs);

    const anaphoraCases = [
      "Long-horizon ocean buoys produce dense acoustic time series across shifting thermal layers. We train a coupled state-space encoder across 36 coastal stations spanning four decades of hourly observations. We compare our filter against kalman and spectral baselines under strict out-of-basin temporal holdouts. These results demonstrate a 16.4% reduction in tail error across all test stations.",
      "Long-horizon ocean buoys produce dense acoustic time series across shifting thermal layers. We train a coupled state-space encoder across 36 coastal stations spanning four decades of hourly observations. We compare our filter against kalman and spectral baselines under strict out-of-basin temporal holdouts. Furthermore, our results show that these residual networks reduce drift by 12.2%.",
      "东海沿岸观测站点长期面临非平稳噪声与季节漂移干扰，静态回归模型难以刻画跨尺度动态响应规律，亟需构建具备区间不确定性输出的多站点状态空间估计模型。我们在 48 组长期观测序列上开展了严格跨流域留出验证。该模型结果表明误差较基线显著降低 14.5%。",
    ];
    for (const sample of anaphoraCases) {
      const plan = buildOverviewAbstractPlan(sample);
      expect(plan?.proseFindingSentences).toEqual([]);
      expect(plan?.proseContextParagraphs).toEqual(plan?.paragraphs);
    }

    // 2. Real Acta Geographica Sinica (DOI 10.11821/dlxb202402011) enumerated ZH, EN, and bilingual
    const dlxbZh =
      "东海海岸带作为中国陆海经济发展前沿区域，在高强度开发背景下城市风险显著增加，研究城市韧性可为缓解人类活动和自然灾害冲击提供依据，对海岸带城市社会经济可持续发展具有重要意义。兼顾韧性能力与资源环境代价，构建“本底—运行—效率”评价体系，分析东海海岸带县域尺度城市韧性的时空演化特征，并运用地理探测器和地理时空加权回归模型探讨韧性系统运行能力的影响因素。结果表明：① 东海海岸带县域城市韧性本底水平不断增长，空间格局相对稳定，呈现上海市较高、浙江省北高南低、福建省中部高南北低的分布趋势，一般城市间多同质抱团，主要为低—低集聚。② 东海海岸带县域城市韧性系统运行能力稳步提升，表现为上海市&amp;gt;浙江省&amp;gt;福建省的位序格局，高值区集中于各市区，呈现极化和扩散两阶段空间演化模式，城市间多低—低集聚。③ 东海海岸带县域城市韧性效率先下降后缓慢上升再快速上升，高值区多分布于市区和海岛城市；“低本底—低运行—中等效率”类型城市最多，“低本底—低运行—低效率”和“中等本底—中等运行—较低效率”类型城市较多。④ 经济发展水平是影响东海海岸带县域城市韧性运行的首要因素，但作用趋于减弱；城市开放度和基础设施水平的影响程度趋于增强；城镇化水平和城市集聚水平的影响程度逐渐减弱。";
    const dlxbEn =
      "As the frontier of China's land and sea economic development, the coastal zone of the East China Sea (ECS) has witnessed a significant escalation of urban risks against a backdrop of high-intensity utilization. Research on urban resilience provides a basis for mitigating the impact of human activities and natural disasters, holding crucial significance for the sustainable socioeconomic development of coastal cities. Taking into account both resilience capabilities and resource environmental costs, we established a \"background-operation-efficiency\" evaluation system to analyze the spatiotemporal evolution characteristics of urban resilience at the county scale in the ECS coastal zone. Additionally, geographic detectors and GTWR models were employed to investigate the influencing factors of resilience operation capacity. The results show that: (1) The resilience background capacity of county-level cities in the study area continues to increase, and the spatial pattern is relatively stable. (2) The resilience operation capacity of county-level cities has steadily improved, showing a positional pattern of Shanghai > Zhejiang > Fujian. (3) The resilience efficiency of county-level cities initially decreases, then slowly increases before rapidly increasing. (4) The level of economic development is the primary factor influencing the resilience operation capabilities of county-level cities in the ECS coastal zone, but its impact tends to weaken.";

    // Also test a 2-item Chinese enumeration where ① would be immediately adjacent to the end
    const shortEnumZh =
      "沿海区域多源遥感监测在复杂水文背景下呈现显著空间异质性，系统评估长期动态变化有助于支撑区域韧性规划与防灾减灾决策，本文构建综合指标体系开展跨年份定量分析。结果表明：① 海岸带核心区运行韧性整体呈稳步上升趋势，区域差异逐步收敛。② 基础设施完善度与开放水平对系统效率提升具有持续正向贡献。";

    for (const sample of [dlxbZh, dlxbEn, `${dlxbZh}\n\n${dlxbEn}`, shortEnumZh]) {
      const plan = buildOverviewAbstractPlan(sample);
      expect(plan?.kind).toBe("prose");
      expect(plan?.proseFindingSentences).toEqual([]);
      expect(plan?.proseContextParagraphs).toEqual(plan?.paragraphs);
      expect(plan?.proseContextParagraphs[0]).not.toMatch(/^[②(（2]/);
    }
    expect(buildOverviewAbstractPlan(dlxbZh)?.cleaned).toContain("上海市>浙江省>福建省");
  });

  it("keeps compound structured headings intact and separates administrative sections like Trial Registration and Funding from Conclusions", () => {
    const jamaInline =
      "Importance: Data on the efficacy of hydroxychloroquine for the treatment of coronavirus disease 2019 (COVID-19) are needed. Objective: To determine whether hydroxychloroquine is an efficacious treatment for adults hospitalized with COVID-19. Design, Setting, and Participants: This was a multicenter, blinded, placebo-controlled randomized trial conducted at 34 hospitals in the US. Adults hospitalized with respiratory symptoms from severe acute respiratory syndrome coronavirus 2 infection were enrolled between April 2 and June 19, 2020, with the last outcome assessment on July 17, 2020. Interventions: Patients were randomly assigned to hydroxychloroquine (n = 242) or placebo (n = 237). Main Outcomes and Measures: The primary outcome was clinical status 14 days after randomization as assessed with a 7-category ordinal scale. Results: Among 479 patients who were randomized, 433 (90.4%) completed the primary outcome assessment at 14 days. Clinical status on the ordinal outcome scale at 14 days did not significantly differ between the hydroxychloroquine and placebo groups (aOR, 1.02 [95% CI, 0.73 to 1.42]). Conclusions and Relevance: Among adults hospitalized with respiratory illness from COVID-19, treatment with hydroxychloroquine, compared with placebo, did not significantly improve clinical status at day 14. These findings do not support the use of hydroxychloroquine for treatment of COVID-19 among hospitalized adults. Trial Registration: ClinicalTrials.gov: NCT04332991.";

    const jamaLineSeparated = [
      "Importance",
      "Data on the efficacy of hydroxychloroquine for the treatment of coronavirus disease 2019 (COVID-19) are needed.",
      "",
      "Objective",
      "To determine whether hydroxychloroquine is an efficacious treatment for adults hospitalized with COVID-19.",
      "",
      "Design, Setting, and Participants",
      "This was a multicenter, blinded, placebo-controlled randomized trial conducted at 34 hospitals in the US.",
      "",
      "Interventions",
      "Patients were randomly assigned to hydroxychloroquine (n = 242) or placebo (n = 237).",
      "",
      "Main Outcomes and Measures",
      "The primary outcome was clinical status 14 days after randomization as assessed with a 7-category ordinal scale.",
      "",
      "Results",
      "Among 479 patients who were randomized, 433 (90.4%) completed the primary outcome assessment at 14 days.",
      "",
      "Conclusions and Relevance",
      "Among adults hospitalized with respiratory illness from COVID-19, treatment with hydroxychloroquine, compared with placebo, did not significantly improve clinical status at day 14.",
      "",
      "Trial Registration",
      "ClinicalTrials.gov: NCT04332991.",
    ].join("\n");

    for (const sample of [jamaInline, jamaLineSeparated]) {
      const plan = buildOverviewAbstractPlan(sample);
      expect(plan?.kind).toBe("structured");
      expect(plan?.orderedSections.map((s) => s.label)).toEqual([
        "IMPORTANCE",
        "OBJECTIVE",
        "DESIGN, SETTING, AND PARTICIPANTS",
        "INTERVENTIONS",
        "MAIN OUTCOMES AND MEASURES",
        "RESULTS",
        "CONCLUSIONS AND RELEVANCE",
        "TRIAL REGISTRATION",
      ]);
      expect(plan?.findingSections.map((s) => s.label)).toEqual([
        "RESULTS",
        "CONCLUSIONS AND RELEVANCE",
      ]);
      expect(plan?.contextSections.map((s) => s.label)).toEqual([
        "IMPORTANCE",
        "OBJECTIVE",
        "DESIGN, SETTING, AND PARTICIPANTS",
        "INTERVENTIONS",
        "MAIN OUTCOMES AND MEASURES",
        "TRIAL REGISTRATION",
      ]);
      const spotlightText = (plan?.findingSections ?? [])
        .flatMap((s) => s.paragraphs)
        .join(" ");
      expect(spotlightText).not.toContain("NCT04332991");
      expect(spotlightText).not.toMatch(/^and Relevance/i);
      const trialSection = plan?.contextSections.find(
        (s) => s.label === "TRIAL REGISTRATION",
      );
      expect(trialSection?.paragraphs.join(" ")).toContain("NCT04332991");
    }

    // Lancet-style structured abstract: Interpretation promoted, Funding kept in context
    const lancetSample =
      "Background: Seasonal heat waves amplify mortality risk across urban populations.\n" +
      "Methods: We analysed multi-city daily registry records across 24 metropolitan regions.\n" +
      "Findings: Cooling-center access was associated with a 14.2% reduction in heat-related emergency admissions.\n" +
      "Interpretation: Targeted urban cooling interventions substantially mitigate acute heat morbidity.\n" +
      "Funding: National Climate Health Initiative.";
    const lancetPlan = buildOverviewAbstractPlan(lancetSample);
    expect(lancetPlan?.findingSections.map((s) => s.label)).toEqual([
      "FINDINGS",
      "INTERPRETATION",
    ]);
    expect(lancetPlan?.contextSections.map((s) => s.label)).toEqual([
      "BACKGROUND",
      "METHODS",
      "FUNDING",
    ]);

    // Real Mamba abstract (arXiv:2312.00752): self-contained trailing finding stays intact with 5× math normalized
    const mambaAbstract =
      "Foundation models, now powering most of the exciting applications in deep learning, are almost universally based on the Transformer architecture and its core attention module. Many subquadratic-time architectures such as linear attention, gated convolution and recurrent models, and structured state space models (SSMs) have been developed to address Transformers' computational inefficiency on long sequences, but they have not performed as well as attention on important modalities such as language. We identify that a key weakness of such models is their inability to perform content-based reasoning, and make several improvements. First, simply letting the SSM parameters be functions of the input addresses their weakness with discrete modalities, allowing the model to selectively propagate or forget information along the sequence length dimension depending on the current token. Second, even though this change prevents the use of efficient convolutions, we design a hardware-aware parallel algorithm in recurrent mode. We integrate these selective SSMs into a simplified end-to-end neural network architecture without attention or even MLP blocks (Mamba). Mamba enjoys fast inference (5$\\times$ higher throughput than Transformers) and linear scaling in sequence length, and its performance improves on real data up to million-length sequences. As a general sequence model backbone, Mamba achieves state-of-the-art performance across several modalities such as language, audio, and genomics. On language modeling, our Mamba-3B model outperforms Transformers of the same size and matches Transformers twice its size, both in pretraining and downstream evaluation.";
    const mambaPlan = buildOverviewAbstractPlan(mambaAbstract);
    expect(mambaPlan?.cleaned).toContain("5× higher throughput");
    expect(mambaPlan?.proseFindingSentences).toEqual([
      "On language modeling, our Mamba-3B model outperforms Transformers of the same size and matches Transformers twice its size, both in pretraining and downstream evaluation.",
    ]);
  });
});
