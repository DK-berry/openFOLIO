import { describe, expect, it, vi } from "vitest";
import {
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
