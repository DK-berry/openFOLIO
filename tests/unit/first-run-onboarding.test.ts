import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  deriveDirectionDraft,
  extractRecommendQuery,
  isGenericFallbackRows,
  localizeRecommendEvidence,
  localizeStarterDirection,
  parseKeywordInput,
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

const TWELVE_STARTER_ROWS = [
  { abbr: "CSUR", title: "ACM Computing Surveys" },
  { abbr: "Lancet", title: "The Lancet" },
  { abbr: "PRL", title: "Physical Review Letters" },
  { abbr: "Proc IEEE", title: "Proceedings of the IEEE" },
  { abbr: "AER", title: "American Economic Review" },
  { abbr: "Ann Stat", title: "The Annals of Statistics" },
  { abbr: "AIJ", title: "Artificial Intelligence" },
  { abbr: "Cell", title: "Cell" },
  { abbr: "Science", title: "Science" },
  { abbr: "J Mater Sci", title: "Journal of Materials Science" },
  { abbr: "ASR", title: "American Sociological Review" },
  { abbr: "ES&T", title: "Environmental Science & Technology" },
];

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

  it("detects unrelated generic 12-journal fallback without false positives", () => {
    expect(
      isGenericFallbackRows("zzzzxqkv99123nonexistent", TWELVE_STARTER_ROWS),
    ).toBe(true);
    expect(
      isGenericFallbackRows("Environmental policy", TWELVE_STARTER_ROWS),
    ).toBe(false);
    expect(
      isGenericFallbackRows(
        "zzzzxqkv99123nonexistent",
        TWELVE_STARTER_ROWS.slice(0, 5),
      ),
    ).toBe(false);
  });

  it("localizes venue evidence strings and starter direction preset in en-US", () => {
    expect(localizeRecommendEvidence("内置目录", "en-US")).toBe(
      "Built-in catalog",
    );
    expect(localizeRecommendEvidence("待核验", "en-US")).toBe("Pending check");
    expect(localizeRecommendEvidence("OpenAlex", "en-US")).toBe("OpenAlex");
    expect(localizeRecommendEvidence("内置目录", "zh-CN")).toBe("内置目录");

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
        rows: [
          {
            abbr: "ES&T",
            title: "Environmental Science & Technology",
            kind: "journal",
            issn: "0013-936X",
            verified: true,
            evidence: "内置目录",
            enabled: true,
          },
        ],
        onPatch: () => {},
        onBulkSelect: () => {},
      }),
      "en-US",
    );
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
