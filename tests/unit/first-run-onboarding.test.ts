import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  collectCandidateSourceLinks,
  deriveDirectionDraft,
  extractRecommendQuery,
  localizeStarterDirection,
  parseKeywordInput,
  resolveFirstPaperRecordState,
  sortFirstPaperCandidates,
} from "@/components/onboarding/topic-direction";
import {
  RecommendProgressCard,
  VenueCandidateList,
} from "@/components/venues/venue-tracker-picker";
import { FirstPaperFinder } from "@/components/onboarding/first-paper-finder";
import { renderLocalized } from "./i18n-render";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const HAN_RE = /\p{Script=Han}/u;

describe("v0.15.0 first-run topic, direction & fallback helpers", () => {
  it("normalizes mixed Chinese/English topics to the English query for OpenAlex recall", () => {
    expect(
      extractRecommendQuery(
        "城市热岛效应与遥感监测 / Urban heat island remote sensing",
      ),
    ).toBe("Urban heat island remote sensing");
    expect(extractRecommendQuery("宏观经济 ｜ Macroeconomics")).toBe(
      "Macroeconomics",
    );
    expect(extractRecommendQuery("Marine microplastics ecology")).toBe(
      "Marine microplastics ecology",
    );
    expect(extractRecommendQuery("coral bleaching / marine ecology")).toBe("coral bleaching / marine ecology");
    expect(extractRecommendQuery("城市热岛遥感 (Urban heat island remote sensing)")).toBe("Urban heat island remote sensing");
    expect(extractRecommendQuery("10.1234/coral.study")).toBe("10.1234/coral.study");
    expect(extractRecommendQuery("环境政策与碳排放")).toBe("环境政策与碳排放");
  });

  it("derives valid direction slugs and deduplicated keywords across disciplines", () => {
    const draft1 = deriveDirectionDraft(
      "城市热岛效应与遥感监测 / Urban heat island remote sensing",
    );
    expect(draft1.name).toBe("城市热岛效应与遥感监测");
    expect(draft1.slug).toMatch(/^[\p{L}\p{N}_-]+$/u);
    expect(draft1.keywords).toContain("urban heat");
    expect(draft1.keywords).toContain("remote sensing");
    expect(draft1.keywords).toContain("城市热岛效应");

    const draft2 = deriveDirectionDraft("Marine microplastics ecology");
    expect(draft2.name).toBe("Marine microplastics ecology");
    expect(draft2.slug).toBe("marine-microplastics-ecology");
    expect(draft2.keywords).toContain("marine microplastics ecology");
    expect(draft2.keywords).toContain("microplastics");

    const draft3 = deriveDirectionDraft("!!!");
    expect(draft3.slug).toBe("research-focus");
  });

  it("parses comma/newline keyword inputs cleanly with deduplication and cap", () => {
    expect(
      parseKeywordInput("climate, earth system，Climate;\nprojection, "),
    ).toEqual(["climate", "earth system", "projection"]);
    const many = Array.from({ length: 20 }, (_, i) => `term-${i}`).join(", ");
    expect(parseKeywordInput(many)).toHaveLength(12);
  });

  it("localizes the starter direction preset in en-US", () => {
    const localized = localizeStarterDirection(
      {
        slug: "reproducible-research",
        name: "可复现研究",
        rubricPrompt: "评估题名与摘要是否提供可复现性或独立复核的明确证据。",
        keywords: ["reproducibility", "replication study", "可复现性"],
      },
      "en-US",
    );
    expect(localized.isLocalizedStarter).toBe(true);
    expect(localized.name).toBe("Reproducible Research");
    expect(HAN_RE.test(localized.name)).toBe(false);
    expect(HAN_RE.test(localized.rubricPrompt)).toBe(false);
    expect(localized.keywords).toEqual([
      "reproducibility",
      "replication study",
    ]);

    const zhSame = localizeStarterDirection(
      {
        slug: "reproducible-research",
        name: "可复现研究",
        rubricPrompt: "评估题名与摘要是否提供可复现性或独立复核的明确证据。",
        keywords: ["reproducibility", "可复现性"],
      },
      "zh-CN",
    );
    expect(zhSame.isLocalizedStarter).toBe(false);
    expect(zhSame.name).toBe("可复现研究");
  });

  it("keeps customized fields intact even under a starter name and slug", () => {
    const custom = {
      slug: "reproducible-research",
      name: "可复现研究",
      rubricPrompt: "实验室可复现性规则",
      keywords: ["可复现性", "自己的关键词"],
    };
    expect(localizeStarterDirection(custom, "en-US")).toMatchObject({
      name: custom.name,
      keywords: custom.keywords,
      rubricPrompt: custom.rubricPrompt,
      isLocalizedStarter: false,
    });
  });

  it("sorts open-access HTTPS PDF candidates first while preserving relative order", () => {
    const sorted = sortFirstPaperCandidates([
      { id: "a", openAccessPdfUrl: undefined },
      { id: "b", openAccessPdfUrl: "https://arxiv.org/pdf/2501.00001.pdf" },
      { id: "c", openAccessPdfUrl: "http://insecure.example/paper.pdf" },
      { id: "d", openAccessPdfUrl: "https://europepmc.org/articles/pmc1/pdf" },
    ]);
    expect(sorted.map((x) => x.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("maps backend PDF failure codes honestly and never marks unverified files ready", () => {
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "ready", pdfPath: "/tmp/a.pdf" },
        true,
      ),
    ).toBe("finderReady");
    expect(
      resolveFirstPaperRecordState({ pdfStatus: "ready", pdfPath: null }, true),
    ).toBe("finderWaiting");
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "failed", metadata: { pdfFailure: "PDF_DENIED" } },
        true,
      ),
    ).toBe("finderDenied");
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "failed", metadata: { pdfFailure: "PDF_NOT_PDF" } },
        true,
      ),
    ).toBe("finderNotPdf");
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "failed", metadata: { pdfFailure: "PDF_UNAVAILABLE" } },
        true,
      ),
    ).toBe("finderUnavailablePdf");
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "failed", metadata: { pdfFailure: "PDF_TOO_LARGE" } },
        true,
      ),
    ).toBe("finderTooLarge");
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "failed", metadata: { pdfFailure: "PDF_DOI_MISMATCH" } },
        true,
      ),
    ).toBe("finderIdentityMismatch");
    expect(
      resolveFirstPaperRecordState(
        { pdfStatus: "failed", abstract: "Summary text." },
        false,
      ),
    ).toBe("finderAbstract");
    expect(resolveFirstPaperRecordState({ pdfStatus: "none" }, false)).toBe(
      "finderMissing",
    );
  });

  it("collects deduplicated safe external source links capped at three", () => {
    const links = collectCandidateSourceLinks({
      url: "https://www.nature.com/articles/s1",
      openAccessPdfUrl: "https://arxiv.org/pdf/2501.00001.pdf",
      openAccessPdfAlternatives: [
        { url: "https://arxiv.org/pdf/2501.00001.pdf" },
        { url: "javascript:alert(1)" },
        { url: "https://europepmc.org/articles/pmc1/pdf" },
        { url: "https://extra.example.org/ignored.pdf" },
      ],
    });
    expect(links).toEqual([
      { url: "https://www.nature.com/articles/s1", label: "nature.com" },
      { url: "https://arxiv.org/pdf/2501.00001.pdf", label: "arxiv.org" },
      {
        url: "https://europepmc.org/articles/pmc1/pdf",
        label: "europepmc.org",
      },
    ]);
  });
});

describe("v0.15.0 bilingual first-run component contracts", () => {
  it("renders catalog-mode step 2 heading honestly in zh-CN and en-US", () => {
    const zhHtml = renderLocalized(
      createElement(RecommendProgressCard, {
        progress: { step: 2, elapsedMs: 600, proxy: false, mode: "catalog" },
        elapsedMs: 600,
        busy: true,
      }),
      "zh-CN",
    );
    expect(zhHtml).toContain("第 2 步：匹配公开目录与索引");
    expect(zhHtml).not.toContain("大模型分析研究方向");

    const enHtml = renderLocalized(
      createElement(RecommendProgressCard, {
        progress: { step: 2, elapsedMs: 600, proxy: false, mode: "catalog" },
        elapsedMs: 600,
        busy: true,
      }),
      "en-US",
    );
    expect(enHtml).toContain("Step 2: Match open catalog &amp; indices");
    expect(HAN_RE.test(enHtml)).toBe(false);
  });

  it("localizes built-in catalog evidence in VenueCandidateList for en-US with zero Han", () => {
    const html = renderLocalized(
      createElement(VenueCandidateList, {
        general: true,
        rows: [
          {
            abbr: "ES&T",
            title: "Environmental Science & Technology",
            kind: "journal",
            issn: "0013-936X",
            verified: true,
            evidence: "catalog",
            enabled: true,
          },
        ],
        onPatch: () => {},
        onBulkSelect: () => {},
      }),
      "en-US",
    );
    expect(html).toContain("General examples (1)");
    expect(html).toContain("Built-in catalog");
    expect(html).not.toContain("内置目录");
    expect(HAN_RE.test(html)).toBe(false);
  });

  it("renders FirstPaperFinder cleanly in zh-CN and en-US with zero shortcuts", () => {
    const zhHtml = renderLocalized(
      createElement(FirstPaperFinder, {
        initialQuery: "气候建模 / Climate modeling",
        compact: true,
      }),
      "zh-CN",
    );
    expect(zhHtml).toContain("直接找你的第一篇可读论文");
    expect(zhHtml).toContain("Climate modeling");
    expect(zhHtml).not.toContain("<kbd");

    const enHtml = renderLocalized(
      createElement(FirstPaperFinder, {
        initialQuery: "Marine microplastics ecology",
        compact: true,
      }),
      "en-US",
    );
    expect(enHtml).toContain("Find your first paper to read now");
    expect(enHtml).toContain("Marine microplastics ecology");
    expect(enHtml).not.toContain("<kbd");
    expect(HAN_RE.test(enHtml)).toBe(false);
  });
});
