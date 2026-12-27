import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderLocalized as renderToStaticMarkup } from "./i18n-render";
import {createT} from "@/i18n/core/translate";
import type { Spec as DeskSpec } from "@/i18n/messages/desk/spec";
import deskZh from "@/i18n/messages/desk/zh-CN";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deskSnapshot, deskMutation, type DeskEntry } from "@/shared/desk";
import type { DeskBoardStateV1 } from "@/shared/desk-board-v1";
import type {
  FigureClipItemV1,
  FigureGalleryResponseV1,
} from "@/shared/figure-gallery-v1";
import {
  batchCaptionFigureClips,
  buildGalleryQueryPath,
  fetchGalleryClips,
  regenerateFigureCaption,
  updateFigureClip,
} from "@/components/gallery/gallery-api";
import {
  FIGURE_GALLERY_EMPTY_COPY,
  FigureGalleryView,
} from "@/components/gallery/figure-gallery-view";
import { FigureLightbox } from "@/components/gallery/figure-lightbox";
import {
  BoardConflictError,
  clampZoom,
  computeBezierEdgeGeometry,
  computeFitViewport,
  computePresentationOrder,
  createEdgeBetween,
  fetchDeskBoard,
  formatSynthesisCardMarkdown,
  organizeDeskBoard,
  saveDeskBoard,
} from "@/components/desk/board-api";
import { DeskBoardCanvas } from "@/components/desk/desk-board-canvas";
import { resolveDeskClipAttachment } from "@/components/desk/desk-clip-meta";
import {
  AudienceSlideContent,
  isSynthesisSlideId,
} from "@/components/desk/audience";
import { beginPresentation, readTicket } from "@/components/desk/audience-session";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const SAMPLE_CLIP: FigureClipItemV1 = {
  id: "clip-arch-1",
  paperId: "paper-01",
  paperTitle: "Sparse Graph Attention for Molecular Dynamics",
  paperShortTitle: "Sparse Graph Attention",
  venue: "ICML",
  year: 2026,
  page: 4,
  imageUrl: "/api/papers/paper-01/highlights/clip-arch-1/image?key=" + "x".repeat(43),
  mimeType: "image/webp",
  width: 960,
  height: 540,
  clipType: "architecture",
  captionZh: "稀疏图注意力消息传递模块的整体架构流程。",
  tags: ["稀疏图", "架构"],
  captionStatus: "ready",
  createdAt: "2026-12-27T08:00:00.000Z",
  updatedAt: "2026-12-27T08:00:00.000Z",
};

const UNCAPTIONED_CLIP: FigureClipItemV1 = {
  ...SAMPLE_CLIP,
  id: "clip-chart-2",
  paperId: "paper-02",
  paperTitle: "Convergence Bounds under Noisy Gradients",
  paperShortTitle: "Noisy Gradient Bounds",
  venue: "NeurIPS",
  year: 2025,
  page: 7,
  imageUrl: "/api/papers/paper-02/highlights/clip-chart-2/image",
  clipType: "chart",
  captionZh: "",
  tags: [],
  captionStatus: "pending",
};

const SAMPLE_DESK_ITEMS: DeskEntry[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Sparse Graph Attention for Molecular Dynamics",
    paperId: "paper-01",
    clipId: SAMPLE_CLIP.id,
    imageUrl: SAMPLE_CLIP.imageUrl,
    captionZh: SAMPLE_CLIP.captionZh,
    page: SAMPLE_CLIP.page,
    radarId: null,
    citation: "ICML 2026",
    status: "已发表",
    anchor: null,
    changed: false,
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    title: "Convergence Bounds under Noisy Gradients",
    paperId: "paper-02",
    radarId: null,
    citation: "NeurIPS 2025",
    status: "预印本",
    anchor: {
      version: "a".repeat(64),
      page: 7,
      selection: {
        text: "Under bounded variance, the step size schedule converges at O(1/sqrt(T)).",
        rects: [{ x: 0.1, y: 0.2, width: 0.6, height: 0.05 }],
      },
    },
    changed: false,
  },
];

const SAMPLE_BOARD: DeskBoardStateV1 = {
  revision: 3,
  mode: "board",
  viewport: { panX: 0, panY: 0, zoom: 1 },
  groups: [
    {
      id: "grp-1",
      title: "核心方法架构",
      x: 40,
      y: 40,
      width: 340,
      height: 360,
      tone: "blue",
      order: 0,
    },
  ],
  nodes: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "desk_item",
      deskItemId: "11111111-1111-4111-8111-111111111111",
      groupId: "grp-1",
      x: 64,
      y: 96,
      width: 280,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      kind: "desk_item",
      deskItemId: "22222222-2222-4222-8222-222222222222",
      groupId: null,
      x: 440,
      y: 96,
      width: 280,
    },
    {
      id: "syn_33333333-3333-4333-8333-333333333333",
      kind: "synthesis_card",
      groupId: "grp-1",
      x: 440,
      y: 340,
      width: 310,
      title: "本节方法演进提纲",
      markdown: "- 稀疏图注意力降低消息传递开销\n- 噪声梯度条件下保持稳定收敛率",
      citations: [
        {
          paperId: "paper-01",
          paperTitle: "Sparse Graph Attention for Molecular Dynamics",
          page: 4,
        },
      ],
      updatedAt: "2026-12-27T09:00:00.000Z",
    },
  ],
  edges: [
    {
      id: "edge-1",
      fromNodeId: "11111111-1111-4111-8111-111111111111",
      toNodeId: "22222222-2222-4222-8222-222222222222",
      label: "理论支撑",
    },
  ],
  presentationOrder: [
    "11111111-1111-4111-8111-111111111111",
    "syn_33333333-3333-4333-8333-333333333333",
    "22222222-2222-4222-8222-222222222222",
  ],
  updatedAt: "2026-12-27T09:00:00.000Z",
};

describe("v0.12.0 Module A: Figure Gallery & Lightbox contracts", () => {
  it("renders serene Apple HIG empty state copy when gallery has no clips", () => {
    const emptyData: FigureGalleryResponseV1 = {
      items: [],
      counts: {
        all: 0,
        architecture: 0,
        chart: 0,
        table: 0,
        formula: 0,
        other: 0,
        uncaptioned: 0,
      },
      total: 0,
      query: "",
      clipType: "all",
      elapsedMs: 2,
    };

    const html = renderToStaticMarkup(
      createElement(FigureGalleryView, { initialData: emptyData }),
    );
    expect(html).toContain('data-gallery-empty="true"');
    expect(html).toContain(FIGURE_GALLERY_EMPTY_COPY);
    expect(html).toContain("全部");
    expect(html).toContain("架构/流程");
    expect(html).toContain("曲线/结果");
    expect(html).toContain("数据表");
    expect(html).toContain("公式");
    expect(html).not.toContain('data-gallery-batch-caption="true"');
  });

  it("renders masonry cards, hover overlay metadata, quiet uncaptioned footer, and batch-caption button", () => {
    const data: FigureGalleryResponseV1 = {
      items: [SAMPLE_CLIP, UNCAPTIONED_CLIP],
      counts: {
        all: 2,
        architecture: 1,
        chart: 1,
        table: 0,
        formula: 0,
        other: 0,
        uncaptioned: 1,
      },
      total: 2,
      query: "",
      clipType: "all",
      elapsedMs: 5,
    };

    const html = renderToStaticMarkup(
      createElement(FigureGalleryView, { initialData: data }),
    );
    expect(html).toContain('data-gallery-masonry="true"');
    expect(html).toContain("Sparse Graph Attention · 第 4 页");
    expect(html).toContain("稀疏图注意力消息传递模块的整体架构流程");
    expect(html).toContain("Noisy Gradient Bounds · 第 7 页");
    expect(html).toContain('data-gallery-batch-caption="true"');
    expect(html).toContain("补全图注 (1)");
  });

  it("renders frosted-glass Lightbox with inline edit, manual lock badge, AI regen button, and 3 primary actions", () => {
    const manualClip: FigureClipItemV1 = {
      ...SAMPLE_CLIP,
      captionStatus: "manual",
    };
    const html = renderToStaticMarkup(
      createElement(FigureLightbox, {
        clip: manualClip,
        portal: false,
        onClose: () => {},
        onClipUpdated: () => {},
      }),
    );

    expect(html).toContain('data-figure-lightbox="true"');
    expect(html).toContain("Sparse Graph Attention for Molecular Dynamics");
    expect(html).toContain("ICML · 2026");
    expect(html).toContain("第 4 页");
    expect(html).toContain("已手动锁定");
    expect(html).toContain('data-lightbox-edit-caption="true"');
    expect(html).toContain('data-lightbox-regen-caption="true"');
    expect(html).toContain('href="/reader/paper-01?page=4"');
    expect(html).toContain("跳回 PDF 原页");
    expect(html).toContain("放到手边");
    expect(html).toContain("复制高清图");
  });

  it("accepts confirmed captions and rejects unreachable gallery and caption requests", async () => {
    expect(
      buildGalleryQueryPath({ query: "消融曲线", clipType: "chart", limit: 24 }),
    ).toBe("/api/gallery/clips?q=%E6%B6%88%E8%9E%8D%E6%9B%B2%E7%BA%BF&type=chart&limit=24");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          clip: {
            ...SAMPLE_CLIP,
            captionZh: "手工修订后的架构图注",
            captionStatus: "manual",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const updated = await updateFigureClip(SAMPLE_CLIP.id, {
      captionZh: "手工修订后的架构图注",
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/gallery/clips/clip-arch-1",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(updated.clip.captionStatus).toBe("manual");

    fetchSpy.mockRejectedValue(new Error("offline"));
    await expect(fetchGalleryClips({ query: "收敛" })).rejects.toThrow();
    await expect(regenerateFigureCaption(UNCAPTIONED_CLIP)).rejects.toThrow();
    await expect(batchCaptionFigureClips(8)).rejects.toThrow();
  });

  it("keeps two clips and a plain card from the same paper distinct after parsing", () => {
    const first = SAMPLE_DESK_ITEMS[0];
    const paper = {
      ...first, id: "44444444-4444-4444-8444-444444444444",
      clipId: undefined, page: undefined, imageUrl: undefined, captionZh: undefined,
    };
    const second = {
      ...first, id: "55555555-5555-4555-8555-555555555555", page: 5, clipId: "other",
      imageUrl: first.imageUrl!.replace(first.clipId!, "other"), captionZh: "另一张图",
    };
    const snapshot = { revision: 2, items: [first, paper, second], focus: null, recent: null };
    const attachments = deskSnapshot.parse(snapshot).items.map(resolveDeskClipAttachment);
    expect(attachments[0]).toMatchObject({
      clipId: first.clipId, page: 4, captionZh: first.captionZh, imageUrl: first.imageUrl,
    });
    expect(attachments[1]).toBeNull();
    expect(attachments[2]).toMatchObject({ clipId: "other", page: 5, imageUrl: second.imageUrl });
    for (const imageUrl of [second.imageUrl, "https://example.invalid/file", undefined]) {
      expect(deskSnapshot.safeParse({ ...snapshot, items: [{ ...first, imageUrl }] }).success).toBe(false);
    }
    const source = { paperId: first.paperId, clipId: first.clipId };
    expect(deskMutation.parse({ revision: 3, change: { action: "add", source } }).change)
      .toEqual({ action: "add", source });
  });
});

describe("v0.12.0 Module B: Desk Spatial Board & /present contracts", () => {
  it("renders 3-primitive spatial canvas, clip cards, synthesis cards, groups, edges, organize capsule & zoom controls", () => {
    const html = renderToStaticMarkup(
      createElement(DeskBoardCanvas, {
        session: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        items: SAMPLE_DESK_ITEMS,
        initialBoard: SAMPLE_BOARD,
        onStartPresentation: () => {},
        onCloseDesk: () => {},
      }),
    );

    expect(html).toContain('data-desk-board="true"');
    expect(html).toContain('data-board-group="grp-1"');
    expect(html).toContain("核心方法架构");
    expect(html).toContain('data-board-clip-card="true"');
    expect(html).toContain("稀疏图注意力消息传递模块的整体架构流程");
    expect(html).toContain('data-board-node="syn_33333333-3333-4333-8333-333333333333"');
    expect(html).toContain("本节方法演进提纲");
    expect(html).toContain("理论支撑");
    expect(html).toContain('data-board-organize-capsule="true"');
    expect(html).toContain("按主题自动摆群");
    expect(html).toContain("生成本节提纲");
    expect(html).toContain("开始演示");
    expect(html).toContain('data-board-zoom-controls="true"');
    expect(html).toContain("100%");
    expect(html).toContain("适配全览");
  });

  it("handles 409 version conflict on PUT /api/desk/board with server board payload", async () => {
    const serverLatest: DeskBoardStateV1 = {
      ...SAMPLE_BOARD,
      revision: 7,
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "版本已过时",
          currentRevision: 7,
          board: serverLatest,
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      saveDeskBoard({
        expectedRevision: 3,
        mode: "board",
        viewport: SAMPLE_BOARD.viewport,
        nodes: SAMPLE_BOARD.nodes,
        groups: SAMPLE_BOARD.groups,
        edges: SAMPLE_BOARD.edges,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof BoardConflictError &&
        err.status === 409 &&
        err.currentRevision === 7 &&
        err.board.revision === 7
      );
    });
  });

  it("requires an acknowledged board revision even when the engine works offline", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const input = { action: "draft_outline" as const, expectedRevision: 2, requestId: "outline-1" };
    await expect(fetchDeskBoard()).rejects.toThrow("offline");
    await expect(organizeDeskBoard(input)).rejects.toThrow("offline");
    fetchSpy.mockResolvedValueOnce(Response.json({ board: SAMPLE_BOARD }, { status: 409 }));
    await expect(organizeDeskBoard(input)).rejects.toMatchObject({ status: 409, board: SAMPLE_BOARD });
    fetchSpy.mockResolvedValueOnce(Response.json({
      action: input.action, board: SAMPLE_BOARD, createdSynthesisNode: SAMPLE_BOARD.nodes[2],
      offlineFallback: true, summary: "已在本地生成提纲",
    }));
    const outlined = await organizeDeskBoard(input);
    expect(outlined.offlineFallback).toBe(true);
    expect(outlined.createdSynthesisNode?.kind).toBe("synthesis_card");
    expect(formatSynthesisCardMarkdown(outlined.createdSynthesisNode!,createT<DeskSpec>("zh-CN",deskZh))).toContain("来源引用");
  });

  it("computes spatial geometry, presentationOrder, and renders Figure Clip & Synthesis slides in /present", () => {
    expect(clampZoom(0.1)).toBe(0.4);
    expect(clampZoom(2.5)).toBe(1.8);

    const bezier = computeBezierEdgeGeometry(
      { x: 0, y: 0, width: 280, height: 180 },
      { x: 400, y: 80, width: 280, height: 180 },
    );
    expect(bezier.path.startsWith("M ")).toBe(true);
    expect(bezier.midX).toBeGreaterThan(280);
    expect(bezier.midX).toBeLessThan(400);

    const fitted = computeFitViewport(
      SAMPLE_BOARD.nodes,
      SAMPLE_BOARD.groups,
      1280,
      760,
    );
    expect(fitted.zoom).toBeGreaterThanOrEqual(0.4);
    expect(fitted.zoom).toBeLessThanOrEqual(1.8);

    const edges = createEdgeBetween([], "a", "b");
    expect(edges).toHaveLength(1);
    expect(createEdgeBetween(edges, "b", "a")).toHaveLength(1);

    const ordered = computePresentationOrder(
      SAMPLE_BOARD,
      new Set(SAMPLE_DESK_ITEMS.map((i) => i.id)),
    );
    expect(ordered).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "syn_33333333-3333-4333-8333-333333333333",
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(isSynthesisSlideId("syn_33333333-3333-4333-8333-333333333333")).toBe(true);
    expect(isSynthesisSlideId("11111111-1111-4111-8111-111111111111")).toBe(false);

    // Audience ticket accepts both UUID desk items and syn_* synthesis cards
    const storage = new Map<string, string>();
    const replace = vi.fn();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });
    vi.stubGlobal("location", {
      pathname: "/library",
      search: "",
      replace,
    });
    vi.stubGlobal("window", { name: "" });
    vi.stubGlobal("document", { documentElement: { dataset: {} } });

    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    beginPresentation(sessionId, ordered, 0, { fromBoard: true });
    const parsedTicket = readTicket();
    expect(parsedTicket?.order).toEqual(ordered);
    expect(parsedTicket?.fromBoard).toBe(true);

    // Render figure clip slide and synthesis outline slide
    const clipSlideHtml = renderToStaticMarkup(
      createElement(AudienceSlideContent, {
        slide: {
          kind: "desk_item",
          id: SAMPLE_DESK_ITEMS[0].id,
          item: SAMPLE_DESK_ITEMS[0],
          groupTitle: "核心方法架构",
        },
      }),
    );
    expect(clipSlideHtml).toContain('data-present-kind="figure_clip"');
    expect(clipSlideHtml).toContain("核心方法架构");
    expect(clipSlideHtml).toContain(`alt="${SAMPLE_CLIP.captionZh}"`);
    expect(clipSlideHtml).not.toContain(SAMPLE_CLIP.imageUrl);
    expect(clipSlideHtml).toContain("第 4 页");

    const synSlideHtml = renderToStaticMarkup(
      createElement(AudienceSlideContent, {
        slide: {
          kind: "synthesis_card",
          id: "syn_33333333-3333-4333-8333-333333333333",
          node: SAMPLE_BOARD.nodes[2],
          groupTitle: "核心方法架构",
        },
      }),
    );
    expect(synSlideHtml).toContain('data-present-kind="synthesis_card"');
    expect(synSlideHtml).toContain("本节方法演进提纲");
    expect(synSlideHtml).toContain("稀疏图注意力降低消息传递开销");
    expect(synSlideHtml).toContain("Sparse Graph Attention for Molecular Dynamics · 第 4 页");
  });
});

describe("v0.12.0 HIG zero-shortcut, libraryFetch & clean boundary guardrails", () => {
  const newUiFiles = [
    "src/components/gallery/gallery-api.ts",
    "src/components/gallery/figure-gallery-view.tsx",
    "src/components/gallery/figure-lightbox.tsx",
    "src/components/gallery/gallery.module.css",
    "src/components/desk/board-api.ts",
    "src/components/desk/desk-board-canvas.tsx",
    "src/components/desk/desk-board.module.css",
    "src/components/desk/desk-clip-meta.ts",
    "src/components/clip-image.tsx",
  ];

  it("contains zero keyboard shortcuts, shortcut hints, or keydown handlers in all new v0.12 UI modules", () => {
    const shortcutHintRe =
      /(?:⌘|⌥|⌃|⇧|Ctrl\+|Alt\+|Cmd\+|Shift\+|快捷键|<kbd>|onKeyDown|addEventListener\(["']keydown)/i;
    for (const rel of newUiFiles) {
      const content = readFileSync(join(process.cwd(), rel), "utf8");
      expect(
        content,
        `${rel} must not contain keyboard shortcuts or shortcut hints`,
      ).not.toMatch(shortcutHintRe);
    }
  });

  it("routes all new gallery and desk-board HTTP calls through libraryFetch and covers /api/gallery and /api/desk", () => {
    const apiSource = readFileSync(
      join(process.cwd(), "src/components/api.ts"),
      "utf8",
    );
    expect(apiSource).toContain("|gallery|desk)");

    for (const rel of [
      "src/components/gallery/gallery-api.ts",
      "src/components/desk/board-api.ts",
      "src/components/clip-image.tsx",
    ]) {
      const content = readFileSync(join(process.cwd(), rel), "utf8");
      if (rel.endsWith("gallery-api.ts")) {
        expect(content).toContain("readClipImage(item.imageUrl)");
        expect(content).toContain("return request(");
      } else expect(content).toContain("libraryFetch");
      expect(content).not.toMatch(/\bfetch\s*\(\s*["'`]\/api\/(?:gallery|desk)/);
    }
  });

  it("extends /library switcher with 图鉴 only and never restores legacy matrix/synthesis tabs", () => {
    const libView = readFileSync(
      join(process.cwd(), "src/components/library/library-view.tsx"),
      "utf8",
    );
    expect(libView).toContain('data-library-gallery-tab="true"');
    expect(libView).toContain('aria-label={t("galleryView")}');
    expect(libView).not.toContain("对比矩阵");
    expect(libView).not.toContain("证据综合");
  });

  it("keeps gallery and desk copy discipline-neutral", () => {
    const blocked = [
      [25945, 32946],
      [35838, 22530],
      [23398, 20064, 20998, 26512],
    ].map((pts) => String.fromCodePoint(...pts));
    for (const term of blocked) {
      for (const file of newUiFiles) expect(readFileSync(join(process.cwd(), file), "utf8")).not.toContain(term);
      expect(FIGURE_GALLERY_EMPTY_COPY).not.toContain(term);
    }
  });
});
