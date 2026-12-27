import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { load } from "@/i18n/server/load";
import { createT } from "@/i18n/core/translate";
import type { Namespace } from "@/i18n/registry";
import type { FigureClipItemV1, FigureGalleryResponseV1 } from "@/shared/figure-gallery-v1";
import type { ReaderGlanceResponseV1 } from "@/shared/reader-companion-v1";
import { publicationStatus } from "@/shared/publication-status";
import { FigureGalleryView } from "@/components/gallery/figure-gallery-view";
import { FigureLightbox } from "@/components/gallery/figure-lightbox";
import { resolveFigureCaption } from "@/components/gallery/gallery-api";
import { CitationGlanceCard } from "@/components/reader/citation-glance-card";
import { AnnotationIndex } from "@/components/reader/annotation-index";
import { highlightCategoryId } from "@/components/reader/annotation-format";
import { formatAuthorsSummary, formatAuthorRoleLabel, parsePaperStory } from "@/components/triage/story-parser";
import { formatIngestedFreshness } from "@/components/triage/publication";
import { formatBeijingDateTime } from "@/components/venues/deadlines-format";
import { renderLocalized } from "../i18n-render";

const ALL_NAMESPACES: readonly Namespace[] = [
  "core",
  "shell",
  "errors",
  "desk",
  "audience",
  "tasks",
  "sync",
  "update",
  "onboarding",
  "steward",
  "work",
  "backfill",
  "gallery",
  "library",
  "memory",
  "pulse",
  "reader",
  "scholars",
  "settings",
  "tracking",
  "triage",
  "venues",
] as const;

const NEW_UI_NAMESPACES: readonly Namespace[] = [
  "backfill",
  "gallery",
  "library",
  "memory",
  "pulse",
  "reader",
  "scholars",
  "settings",
  "tracking",
  "triage",
  "venues",
] as const;

const HAN_RE = /\p{Script=Han}/u;
const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER_RE)].map((m) => m[1]!).sort();
}

describe("v0.14.0 bilingual UI catalogs across all 22 domains", () => {
  it("loads all 22 namespaces with non-empty aligned zh-CN and en-US catalogs and zero stray Han in en-US", async () => {
    let totalKeys = 0;

    for (const ns of ALL_NAMESPACES) {
      const zhPack = await load("zh-CN", ns);
      const enPack = await load("en-US", ns);
      const zhEntries = Object.entries(zhPack.messages as Record<string, unknown>);
      const enEntries = Object.entries(enPack.messages as Record<string, unknown>);

      expect(zhEntries.length, `${ns} zh-CN must be non-empty`).toBeGreaterThan(0);
      expect(enEntries.length, `${ns} en-US must match zh-CN key count`).toBe(
        zhEntries.length,
      );
      totalKeys += zhEntries.length;

      const enMap = new Map(enEntries);
      for (const [key, zhVal] of zhEntries) {
        expect(enMap.has(key), `${ns}.${key} missing in en-US`).toBe(true);
        const enVal = enMap.get(key);

        if (typeof zhVal === "string") {
          expect(typeof enVal, `${ns}.${key} must be string in en-US`).toBe("string");
          const enStr = enVal as string;
          expect(enStr.trim().length, `${ns}.${key} en-US must be non-empty`).toBeGreaterThan(0);
          expect(
            HAN_RE.test(enStr),
            `${ns}.${key} en-US contains Han characters: ${enStr}`,
          ).toBe(false);
          expect(
            extractPlaceholders(enStr),
            `${ns}.${key} placeholder mismatch`,
          ).toEqual(extractPlaceholders(zhVal));
        } else {
          const zhPlural = zhVal as { one: string; other: string };
          const enPlural = enVal as { one: string; other: string };
          expect(typeof enPlural?.one, `${ns}.${key}.one must exist`).toBe("string");
          expect(typeof enPlural?.other, `${ns}.${key}.other must exist`).toBe("string");
          expect(HAN_RE.test(enPlural.one), `${ns}.${key}.one has Han`).toBe(false);
          expect(HAN_RE.test(enPlural.other), `${ns}.${key}.other has Han`).toBe(false);
          expect(extractPlaceholders(enPlural.one)).toEqual(
            extractPlaceholders(zhPlural.one),
          );
          expect(extractPlaceholders(enPlural.other)).toEqual(
            extractPlaceholders(zhPlural.other),
          );
          expect(enPlural.one).toContain("{count}");
          expect(enPlural.other).toContain("{count}");
        }
      }
    }

    expect(totalKeys).toBeGreaterThan(1800);
  });

  it("formats interpolation and plural rules across all 11 newly localized domains in both locales", async () => {
    for (const ns of NEW_UI_NAMESPACES) {
      const zhPack = await load("zh-CN", ns);
      const enPack = await load("en-US", ns);
      const tZh = createT("zh-CN", zhPack.messages as never);
      const tEn = createT("en-US", enPack.messages as never);

      for (const [key, val] of Object.entries(
        enPack.messages as Record<string, unknown>,
      )) {
        if (typeof val === "object" && val !== null) {
          const sampleParams: Record<string, string | number> = { count: 1 };
          for (const ph of extractPlaceholders((val as { one: string }).one)) {
            if (ph !== "count") sampleParams[ph] = "Sample";
          }
          const oneEn = (tEn as (k: string, p?: Record<string, unknown>) => string)(
            key,
            sampleParams,
          );
          const manyEn = (tEn as (k: string, p?: Record<string, unknown>) => string)(
            key,
            { ...sampleParams, count: 5 },
          );
          const manyZh = (tZh as (k: string, p?: Record<string, unknown>) => string)(
            key,
            { ...sampleParams, count: 5 },
          );
          expect(oneEn, `${ns}.${key} one`).toContain("1");
          expect(manyEn, `${ns}.${key} other`).toContain("5");
          expect(manyZh, `${ns}.${key} zh`).toContain("5");
          expect(oneEn).not.toContain("{count}");
          expect(manyEn).not.toContain("{count}");
        }
      }
    }
  });
});

describe("v0.14.0 key bilingual UI business contracts", () => {
  it("resolves English gallery caption preferring captionEn over captionZh and renders English UI cleanly", () => {
    const clip: FigureClipItemV1 = {
      id: "clip-1",
      paperId: "paper-1",
      paperTitle: "Attention Is All You Need",
      paperShortTitle: "Attention",
      venue: "NeurIPS",
      year: 2017,
      page: 3,
      imageUrl: "/api/papers/paper-1/highlights/clip-1/image",
      mimeType: "image/png",
      clipType: "architecture",
      captionZh: "Transformer 编码器与解码器整体结构。",
      captionEn: "Overall Transformer encoder-decoder architecture.",
      tags: ["transformer"],
      captionStatus: "ready",
      createdAt: "2026-12-27T08:00:00.000Z",
      updatedAt: "2026-12-27T08:00:00.000Z",
    };

    expect(resolveFigureCaption(clip, "en-US")).toBe(
      "Overall Transformer encoder-decoder architecture.",
    );
    expect(resolveFigureCaption(clip, "zh-CN")).toBe(
      "Transformer 编码器与解码器整体结构。",
    );
    expect(resolveFigureCaption({ ...clip, captionEn: undefined }, "en-US")).toBe(
      "Transformer 编码器与解码器整体结构。",
    );

    const galleryData: FigureGalleryResponseV1 = {
      items: [clip],
      counts: {
        all: 1,
        architecture: 1,
        chart: 0,
        table: 0,
        formula: 0,
        other: 0,
        uncaptioned: 0,
      },
      total: 1,
      query: "",
      clipType: "all",
      elapsedMs: 3,
    };
    const galleryHtml = renderLocalized(
      createElement(FigureGalleryView, { initialData: galleryData }),
      "en-US",
    );
    expect(galleryHtml).toContain("Architecture");
    expect(galleryHtml).toContain("Overall Transformer encoder-decoder architecture.");
    expect(galleryHtml).not.toContain("全库视觉图鉴");

    const lightboxHtml = renderLocalized(
      createElement(FigureLightbox, {
        clip,
        portal: false,
        onClose: () => {},
        onClipUpdated: () => {},
      }),
      "en-US",
    );
    expect(lightboxHtml).toContain("Open PDF page");
    expect(lightboxHtml).toContain("Copy image");
    expect(lightboxHtml).toContain("Add to desk");
    expect(lightboxHtml).not.toContain("跳回 PDF 原页");
  });

  it("prefers tldrEn -> abstractSnippet -> tldrZh in English CitationGlanceCard", () => {
    const makeResp = (
      overrides: Partial<NonNullable<ReaderGlanceResponseV1["paper"]>>,
    ): ReaderGlanceResponseV1 => ({
      found: true,
      inLibrary: true,
      paper: {
        id: "paper-1",
        title: "Modular Reasoning",
        authors: ["Ada Lovelace", "Alan Turing"],
        venue: "ICML",
        year: 2026,
        tldrZh: "中文摘要内容",
        tldrEn: "English TLDR summary.",
        abstractSnippet: "Fallback abstract snippet.",
        hasLocalPdf: true,
        starRating: 3,
        readStatus: "reading",
        ...overrides,
      },
    });

    const withEn = renderLocalized(
      createElement(CitationGlanceCard, {
        loading: false,
        data: makeResp({}),
        onParallelCompare: () => {},
        onClose: () => {},
      }),
      "en-US",
    );
    expect(withEn).toContain("English TLDR summary.");
    expect(withEn).toContain("Citation Glance");
    expect(withEn).not.toContain("中文摘要内容");

    const withAbstractFallback = renderLocalized(
      createElement(CitationGlanceCard, {
        loading: false,
        data: makeResp({ tldrEn: undefined }),
        onParallelCompare: () => {},
        onClose: () => {},
      }),
      "en-US",
    );
    expect(withAbstractFallback).toContain("Fallback abstract snippet.");
    expect(withAbstractFallback).not.toContain("中文摘要内容");

    const withZhFallback = renderLocalized(
      createElement(CitationGlanceCard, {
        loading: false,
        data: makeResp({ tldrEn: undefined, abstractSnippet: undefined }),
        onParallelCompare: () => {},
        onClose: () => {},
      }),
      "en-US",
    );
    expect(withZhFallback).toContain("中文摘要内容");
  });

  it("uses stable highlight category enum and renders AnnotationIndex in English without Han characters", () => {
    expect(highlightCategoryId({ kind: "text", color: "#FDE047" })).toBe("finding");
    expect(highlightCategoryId({ kind: "text", color: "#86EFAC" })).toBe("method");
    expect(highlightCategoryId({ kind: "area", color: "#FDE047" })).toBe("clip");

    const html = renderLocalized(
      createElement(AnnotationIndex, {
        highlights: [],
        onJump: () => {},
        onUpdate: async () => true,
        onDelete: async () => {},
      }),
      "en-US",
    );
    expect(html).toContain("Key finding");
    expect(html).toContain("Method");
    expect(html).toContain("Figures");
    expect(HAN_RE.test(html)).toBe(false);
  });

  it("formats bilingual helpers for triage, deadlines (UTC+8), and publicationStatus", () => {
    expect(formatAuthorsSummary(["Alice", "Bob", "Carol"], "en-US")).toBe(
      "Alice et al. (3)",
    );
    expect(formatAuthorRoleLabel("first_corresponding", "en-US")).toBe(
      "First · Corr.",
    );
    const story = parsePaperStory(
      {
        id: "r1",
        uniqueKey: "k1",
        title: "Test Paper",
        authors: ["Alice", "Bob", "Carol"],
        abstract: null,
        doi: null,
        arxivId: null,
        externalUrl: null,
        oaPdfUrl: null,
        venueId: null,
        venueAbbr: null,
        venueFullName: null,
        venueTier: null,
        rawVenue: null,
        publishedAt: null,
        publicationDate: null,
        fetchedAt: "2026-12-27T01:00:00.000Z",
        citationCount: null,
        aiScore: 88,
        aiTldr: "Headline: Faster inference\nMethod: Sparse routing\nFinding: 2x speedup",
        aiTransferNote: null,
        matchedDirectionIds: [],
        matchedScholarIds: [],
        triageStatus: "new",
        classic: false,
      } as never,
      "en-US",
    );
    expect(story.headline).toBe("Faster inference");
    expect(story.method).toBe("Sparse routing");
    expect(story.finding).toBe("2x speedup");
    expect(story.authorsSummary).toBe("Alice et al. (3)");

    expect(
      formatIngestedFreshness(
        "2026-12-27T01:00:00.000Z",
        Date.parse("2026-12-27T05:00:00.000Z"),
        "en-US",
      ),
    ).toBe("Added today");

    expect(
      formatBeijingDateTime("2026-05-15T15:59:00.000Z", "submission", "en-US"),
    ).toContain("Beijing time (UTC+8)");

    const statusEn = publicationStatus(
      {
        doi: "10.1000/test",
        arxivId: null,
        uniqueKey: "doi:10.1000/test",
        metadata: {
          publicationEvidence: [
            {
              subject: "10.1000/test",
              source: "OpenAlex",
              kind: "retraction",
              role: "original",
              target: null,
              date: null,
              record: null,
              seen: "2026-12-27T00:00:00.000Z",
            },
          ],
        },
      },
      Date.parse("2026-12-27T08:00:00.000Z"),
      "en-US",
    );
    expect(statusEn.text).toBe("Retraction flag");
  });

  it("removes hardcoded Chinese pseudo-element from library.module.css and provides bilingual extension locales", () => {
    const css = readFileSync(
      resolve("src/components/library/library.module.css"),
      "utf8",
    );
    expect(css).not.toContain('content:"放到手边"');
    expect(css).not.toContain("放到手边");

    const manifest = JSON.parse(
      readFileSync(resolve("extensions/folio-connector/manifest.json"), "utf8"),
    ) as { default_locale?: string; description?: string };
    expect(manifest.default_locale).toBe("zh_CN");
    expect(manifest.description).toBe("__MSG_openFOLIO_description__");

    const zhExt = JSON.parse(
      readFileSync(
        resolve("extensions/folio-connector/_locales/zh_CN/messages.json"),
        "utf8",
      ),
    ) as Record<string, { message: string }>;
    const enExt = JSON.parse(
      readFileSync(
        resolve("extensions/folio-connector/_locales/en_US/messages.json"),
        "utf8",
      ),
    ) as Record<string, { message: string }>;

    expect(Object.keys(enExt).sort()).toEqual(Object.keys(zhExt).sort());
    for (const [key, entry] of Object.entries(enExt)) {
      expect(entry.message.trim().length, `extension en_US.${key}`).toBeGreaterThan(0);
      expect(
        HAN_RE.test(entry.message),
        `extension en_US.${key} contains Han: ${entry.message}`,
      ).toBe(false);
    }
  });
});
