"use client";

import { useLocale } from "@/i18n/client/provider";
import type { Locale } from "@/i18n/core/locale";
import { createT } from "@/i18n/core/translate";
import type { Assert, Catalog, Exact, Translator } from "@/i18n/core/types";

export const FEED_PERSPECTIVES = [
  "overview",
  "model",
  "experiment",
  "formula",
  "inspiration",
] as const;

export type FeedPerspective = (typeof FEED_PERSPECTIVES)[number];

type Plain = Record<never, never>;

export type FeedSpec = {
  // Navigation & layout hierarchy
  navGroupDaily: Plain;
  navGroupResearch: Plain;
  navGroupTools: Plain;

  // Source switcher (Inbox vs Library/PDF回刷)
  sourceLibraryTab: Plain;
  sourceLibraryCountTitle: Plain;
  sourceLibraryFilterAll: Plain;
  sourceLibraryFilterVisual: Plain;
  sourceLibraryFilterClips: Plain;
  switchToLibraryVisuals: { count: number };
  librarySourceBadge: Plain;
  targetMissing: Plain;
  targetMissingHint: Plain;
  targetMoved: Plain;
  showQueue: Plain;
  libraryEmptyTitle: Plain;
  libraryEmptyDesc: Plain;
  libraryEmptyGoImport: Plain;

  // 5 perspectives bar
  perspectiveGroupAria: Plain;
  perspectiveOverview: Plain;
  perspectiveModel: Plain;
  perspectiveExperiment: Plain;
  perspectiveFormula: Plain;
  perspectiveInspiration: Plain;

  // Material provenance & readiness badges
  materialPdfReady: { pages: number };
  materialLocalPdf: Plain;
  materialPdfDiscovering: Plain;
  materialPdfDiscovered: { count: number };
  materialGalleryClips: { count: number };
  materialAbstractOnly: Plain;
  materialNoPdfNotice: Plain;
  materialAttachmentUnverified: Plain;

  // Provenance labels (strict separation of Original vs AI Inference)
  provenanceOriginalFigure: Plain;
  provenanceGalleryClip: Plain;
  provenanceAutoDiscovered: Plain;
  provenanceOriginalText: Plain;
  provenanceAiExplanation: Plain;
  provenanceProfileMatch: Plain;
  provenanceRuleClue: Plain;

  // Horizontal content deck (same paper, same perspective)
  deckRegionAria: Plain;
  deckPrevItem: Plain;
  deckNextItem: Plain;
  deckItemCounter: { current: number; total: number };
  deckSwipeHint: Plain;
  deckZoomIn: Plain;
  deckZoomReset: Plain;
  deckZoomedHint: Plain;
  deckBoundarySingle: Plain;
  deckBoundaryEnd: Plain;

  // Overview perspective
  overviewContributionLabel: Plain;
  overviewApproachLabel: Plain;
  overviewFindingLabel: Plain;
  overviewFindingsSpotlightLabel: Plain;
  overviewContextSectionLabel: Plain;
  overviewModelPreview: Plain;
  overviewTablePreview: Plain;
  overviewChartPreview: Plain;
  overviewFormulaPreview: Plain;
  overviewPdfOpeningLabel: Plain;
  overviewJumpModel: Plain;
  overviewJumpExperiment: Plain;
  overviewJumpFormula: Plain;
  overviewRecommendationLabel: Plain;

  // Model perspective
  modelSectionTitle: Plain;
  modelCaptionLabel: Plain;
  modelExplainZhLabel: Plain;
  modelExplainEnLabel: Plain;
  modelExplainLangAria: Plain;
  modelExplainOriginal: Plain;
  modelExplainBilingual: Plain;
  modelAbstractOnlyTitle: Plain;
  modelAbstractOnlyBody: Plain;
  modelAbstractClueLabel: Plain;
  modelNoStructureTitle: Plain;
  modelNoStructureBody: { scanned: number };
  modelErrorTitle: Plain;
  modelErrorBody: Plain;
  modelRetryDiscovery: Plain;
  resumeDiscovery: Plain;
  slideNotFound: { index: number; scanned: number };
  showFirstSlide: Plain;

  // Experiment perspective
  expSectionTitle: Plain;
  expDatasetsLabel: Plain;
  expMetricsLabel: Plain;
  expAblationLabel: Plain;
  expParsedTableLabel: Plain;
  expFindingsLabel: Plain;
  expAbstractOnlyTitle: Plain;
  expAbstractOnlyBody: Plain;
  expNoMetricsInAbstract: Plain;
  expNoStructureTitle: Plain;
  expNoStructureBody: { scanned: number };

  // Formula perspective
  formulaSectionTitle: Plain;
  formulaOriginalLabel: Plain;
  formulaSymbolsLabel: Plain;
  formulaIntuitionLabel: Plain;
  formulaAbstractOnlyTitle: Plain;
  formulaAbstractOnlyBody: Plain;
  formulaAbstractExprLabel: Plain;
  formulaNoStructureTitle: Plain;
  formulaNoStructureBody: { scanned: number };

  // Inspiration perspective
  inspSectionTitle: Plain;
  inspBasisLabel: Plain;
  inspProfileOverlapLabel: Plain;
  inspMatchedDirectionsLabel: Plain;
  inspTransferPathLabel: Plain;
  inspValidationLabel: Plain;
  inspNoAiYetTitle: Plain;
  inspNoAiYetBody: Plain;
  inspNoProfileHint: Plain;
  inspEditProfileLink: Plain;
  inspAskDeepDive: Plain;

  // Actions on discovered figures / items
  jumpOriginalPage: { page: number };
  jumpOriginalPageShort: { page: number };
  jumpUnavailableNoAttachment: Plain;
  putFigureOnDesk: Plain;
  putTableOnDesk: Plain;
  putFormulaOnDesk: Plain;
  putPaperOnDesk: Plain;
  exploreThisFigure: Plain;
  exploreThisTable: Plain;
  exploreThisFormula: Plain;
  exploreThisClue: Plain;
  openReaderManualCrop: Plain;
  openReaderGetPdf: Plain;
  pageTag: { page: number };
  moreActionsAria: Plain;
  discoverElapsedNote: { pages: number; ms: number };
};

const zh = {
  navGroupDaily: "日常",
  navGroupResearch: "研究",
  navGroupTools: "整理",

  sourceLibraryTab: "文库回刷",
  sourceLibraryCountTitle: "文库可回刷论文数量",
  sourceLibraryFilterAll: "全部文库",
  sourceLibraryFilterVisual: "有 PDF / 图鉴",
  sourceLibraryFilterClips: "已有图鉴",
  switchToLibraryVisuals: {
    one: "回刷文库有图论文（{count}）",
    other: "回刷文库有图论文（{count}）",
  },
  librarySourceBadge: "文库回刷",
  targetMissing: "无法定位指定论文",
  targetMissingHint: "论文可能已被移出当前文库。请核对链接，或返回队列选择其他论文。",
  targetMoved: "指定论文已不在当前队列，已返回剩余列表。",
  showQueue: "查看当前队列",
  libraryEmptyTitle: "文库暂无可回刷论文",
  libraryEmptyDesc: "导入本地 PDF 或在待看流中收藏论文后，即可在此按五视角回刷原图、实验表与公式。",
  libraryEmptyGoImport: "前往我的文献导入 PDF",

  perspectiveGroupAria: "论文五视角切换",
  perspectiveOverview: "概览",
  perspectiveModel: "模型",
  perspectiveExperiment: "实验",
  perspectiveFormula: "公式",
  perspectiveInspiration: "灵感",

  materialPdfReady: "本地 PDF · {pages} 页",
  materialLocalPdf: "本地 PDF",
  materialPdfDiscovering: "按需定位原图表与公式…",
  materialPdfDiscovered: {
    one: "已定位 {count} 处原图/表/公式",
    other: "已定位 {count} 处原图/表/公式",
  },
  materialGalleryClips: {
    one: "已有 {count} 张图鉴",
    other: "已有 {count} 张图鉴",
  },
  materialAbstractOnly: "仅摘要 · 无本地 PDF",
  materialNoPdfNotice: "当前条目仅含公开题录与摘要，未载入本地 PDF，不会虚构图表或公式。",
  materialAttachmentUnverified: "当前文献附件版本未就绪，暂不支持原页坐标回跳。",

  provenanceOriginalFigure: "PDF 原页截取",
  provenanceGalleryClip: "图鉴剪藏原图",
  provenanceAutoDiscovered: "按需结构识别",
  provenanceOriginalText: "原文摘录",
  provenanceAiExplanation: "解读与推演 · 请对照原文核验",
  provenanceProfileMatch: "与你研究画像的真实交集",
  provenanceRuleClue: "摘要方法线索 · 非原图",

  deckRegionAria: "同篇当前视角内容横滑区",
  deckPrevItem: "上一张内容",
  deckNextItem: "下一张内容",
  deckItemCounter: "{current} / {total}",
  deckSwipeHint: "左右滑动或点击箭头切换本篇同类内容",
  deckZoomIn: "放大查看原图",
  deckZoomReset: "还原比例",
  deckZoomedHint: "已放大 · 点击还原后再横滑切换",
  deckBoundarySingle: "本视角当前共 1 项内容",
  deckBoundaryEnd: "已到本视角末尾内容",

  overviewContributionLabel: "核心贡献",
  overviewApproachLabel: "研究思路",
  overviewFindingLabel: "关键结果",
  overviewFindingsSpotlightLabel: "核心结果与结论",
  overviewContextSectionLabel: "背景与方法",
  overviewModelPreview: "模型图预览",
  overviewTablePreview: "实验表预览",
  overviewChartPreview: "实验图预览",
  overviewFormulaPreview: "公式预览",
  overviewPdfOpeningLabel: "本地 PDF 原文摘录",
  overviewJumpModel: "进入模型视角",
  overviewJumpExperiment: "进入实验视角",
  overviewJumpFormula: "进入公式视角",
  overviewRecommendationLabel: "推荐依据",

  modelSectionTitle: "研究方法与配图",
  modelCaptionLabel: "原文图注",
  modelExplainZhLabel: "中文讲解",
  modelExplainEnLabel: "English Note",
  modelExplainLangAria: "讲解语言切换",
  modelExplainOriginal: "中文",
  modelExplainBilingual: "中英对照",
  modelAbstractOnlyTitle: "新抓取条目仅有摘要，暂无原图",
  modelAbstractOnlyBody: "获取或上传该论文的本地 PDF 后，将按需定位架构图与流程图并支持点图回跳原页。",
  modelAbstractClueLabel: "摘要中的方法线索",
  modelNoStructureTitle: "未在本地 PDF 中可靠识别到模型图",
  modelNoStructureBody: "已检查本地 PDF 前 {scanned} 页，未发现可确认的模型图或方法配图。可在阅读器中核对原文或手动框选。",
  modelErrorTitle: "原图定位暂时受阻",
  modelErrorBody: "未能读取该 PDF 的页面结构，不影响继续浏览下一篇或直接打开阅读器。",
  modelRetryDiscovery: "重试定位",
  resumeDiscovery: "继续定位",
  slideNotFound: "已检查前 {scanned} 页，尚未定位到本视角的第 {index} 项。",
  showFirstSlide: "查看第一项",

  expSectionTitle: "实验设计、数据集与消融结果",
  expDatasetsLabel: "涉及数据集与基准",
  expMetricsLabel: "原文量化信号",
  expAblationLabel: "消融与对比要点",
  expParsedTableLabel: "原文数据表摘录（未改动数值）",
  expFindingsLabel: "实验结果摘要",
  expAbstractOnlyTitle: "仅有摘要，完整实验表与消融需载入 PDF",
  expAbstractOnlyBody: "下方仅展示摘要中真实出现的量化指标与评测线索；上传或下载 PDF 后可查看原页图表与消融表。",
  expNoMetricsInAbstract: "摘要未报告具体数值指标或数据集名称。",
  expNoStructureTitle: "未在本地 PDF 中可靠识别到实验图表",
  expNoStructureBody: "已检查本地 PDF 前 {scanned} 页，未发现可确认的实验表或结果图。可在阅读器中核对原文或手动框选。",

  formulaSectionTitle: "核心公式与直观解释",
  formulaOriginalLabel: "原文公式区域",
  formulaSymbolsLabel: "原文符号与变量说明",
  formulaIntuitionLabel: "直观理解（推演辅助）",
  formulaAbstractOnlyTitle: "摘要不含完整公式推导",
  formulaAbstractOnlyBody: "载入本地 PDF 后，可按需定位编号公式、原文符号定义并点公式直达原页。",
  formulaAbstractExprLabel: "摘要中出现的数学表达",
  formulaNoStructureTitle: "本篇未检测到独立编号公式",
  formulaNoStructureBody: "已检查本地 PDF 前 {scanned} 页，未发现可确认的独立公式。可在阅读器中核对原文或手动框选。",

  inspSectionTitle: "与你研究的迁移灵感与依据",
  inspBasisLabel: "原文事实依据",
  inspProfileOverlapLabel: "命中你的研究画像",
  inspMatchedDirectionsLabel: "命中追踪方向",
  inspTransferPathLabel: "具体可迁移方式（AI / 启发推演）",
  inspValidationLabel: "建议核验与最小复现边界",
  inspNoAiYetTitle: "尚未生成 AI 迁移推演",
  inspNoAiYetBody: "openFOLIO 不会在未授权时静默调用外部模型。你可以点击生成 AI 速读，或直接参考上方基于本地画像的透明匹配依据。",
  inspNoProfileHint: "尚未配置详细科研画像（研究主线/理论/技术栈），完善后可获得更具体的迁移锚点。",
  inspEditProfileLink: "完善科研画像",
  inspAskDeepDive: "在助手中深挖迁移方案",

  jumpOriginalPage: "跳到原页第 {page} 页",
  jumpOriginalPageShort: "原页 P.{page}",
  jumpUnavailableNoAttachment: "附件版本未校验，暂不可回跳",
  putFigureOnDesk: "此图存手边",
  putTableOnDesk: "此表存手边",
  putFormulaOnDesk: "此式存手边",
  putPaperOnDesk: "放到手边",
  exploreThisFigure: "沿此图探索",
  exploreThisTable: "沿此表探索",
  exploreThisFormula: "沿此公式探索",
  exploreThisClue: "继续探索",
  openReaderManualCrop: "打开阅读器核对",
  openReaderGetPdf: "去阅读器获取或上传 PDF",
  pageTag: "第 {page} 页",
  moreActionsAria: "更多操作",
  discoverElapsedNote: "按需检查 {pages} 页 · {ms}ms",
} as const satisfies Catalog<FeedSpec>;

const en = {
  navGroupDaily: "Daily",
  navGroupResearch: "Research",
  navGroupTools: "Organize",

  sourceLibraryTab: "Library",
  sourceLibraryCountTitle: "Library papers available to browse",
  sourceLibraryFilterAll: "All library",
  sourceLibraryFilterVisual: "PDF or clips",
  sourceLibraryFilterClips: "With clips",
  switchToLibraryVisuals: {
    one: "Browse library PDF & figures ({count})",
    other: "Browse library PDFs & figures ({count})",
  },
  librarySourceBadge: "Library feed",
  targetMissing: "Could not find the linked paper",
  targetMissingHint: "The paper may have been removed from this library. Check the link or choose a paper from the queue.",
  targetMoved: "The linked paper left this queue. Showing the remaining papers.",
  showQueue: "View current queue",
  libraryEmptyTitle: "No library papers to browse yet",
  libraryEmptyDesc: "Import a local PDF or save papers from your inbox to browse original figures, tables, and equations across all five perspectives.",
  libraryEmptyGoImport: "Import PDF in My Library",

  perspectiveGroupAria: "Five reading perspectives",
  perspectiveOverview: "Overview",
  perspectiveModel: "Model",
  perspectiveExperiment: "Experiments",
  perspectiveFormula: "Formulas",
  perspectiveInspiration: "Inspiration",

  materialPdfReady: "Local PDF · {pages} pp",
  materialLocalPdf: "Local PDF",
  materialPdfDiscovering: "Locating figures & formulas on demand…",
  materialPdfDiscovered: {
    one: "{count} source region located",
    other: "{count} source regions located",
  },
  materialGalleryClips: {
    one: "{count} gallery clip",
    other: "{count} gallery clips",
  },
  materialAbstractOnly: "Abstract only · No local PDF",
  materialNoPdfNotice: "This entry has only public metadata and abstract. Figures and formulas are never fabricated.",
  materialAttachmentUnverified: "Attachment version is not verified yet; source page jump is disabled.",

  provenanceOriginalFigure: "PDF source crop",
  provenanceGalleryClip: "Gallery clip",
  provenanceAutoDiscovered: "On-demand detection",
  provenanceOriginalText: "Verbatim excerpt",
  provenanceAiExplanation: "Explanation & inference · Verify against source",
  provenanceProfileMatch: "Matched with your research profile",
  provenanceRuleClue: "Abstract method cue · Not a figure",

  deckRegionAria: "Horizontal media deck for this paper and perspective",
  deckPrevItem: "Previous item",
  deckNextItem: "Next item",
  deckItemCounter: "{current} / {total}",
  deckSwipeHint: "Swipe horizontally or use arrows to browse items in this view",
  deckZoomIn: "Zoom original",
  deckZoomReset: "Reset zoom",
  deckZoomedHint: "Zoomed · Reset zoom before swiping horizontally",
  deckBoundarySingle: "1 item in this perspective",
  deckBoundaryEnd: "End of items in this perspective",

  overviewContributionLabel: "Core contribution",
  overviewApproachLabel: "Approach",
  overviewFindingLabel: "Key finding",
  overviewFindingsSpotlightLabel: "Results & conclusions",
  overviewContextSectionLabel: "Context & methods",
  overviewModelPreview: "Model figure preview",
  overviewTablePreview: "Experimental table preview",
  overviewChartPreview: "Experimental chart preview",
  overviewFormulaPreview: "Formula preview",
  overviewPdfOpeningLabel: "Local PDF opening excerpt",
  overviewJumpModel: "Open Model view",
  overviewJumpExperiment: "Open Experiment view",
  overviewJumpFormula: "Open Formula view",
  overviewRecommendationLabel: "Why surfaced",

  modelSectionTitle: "Methods & illustrations",
  modelCaptionLabel: "Original caption",
  modelExplainZhLabel: "Chinese explanation",
  modelExplainEnLabel: "English explanation",
  modelExplainLangAria: "Explanation language",
  modelExplainOriginal: "English",
  modelExplainBilingual: "EN + ZH",
  modelAbstractOnlyTitle: "Freshly fetched entry has abstract only",
  modelAbstractOnlyBody: "Download or upload the local PDF to automatically locate architecture diagrams and jump directly to the source page.",
  modelAbstractClueLabel: "Method cues from abstract",
  modelNoStructureTitle: "No reliable model diagram located in PDF",
  modelNoStructureBody: "Checked the first {scanned} pages of the local PDF and found no clear method diagrams. Open the reader to verify or select a region manually.",
  modelErrorTitle: "Figure detection paused",
  modelErrorBody: "Could not inspect this PDF layout right now. You can continue swiping or open the reader directly.",
  modelRetryDiscovery: "Retry detection",
  resumeDiscovery: "Continue scanning",
  slideNotFound: "Checked the first {scanned} pages. Item {index} in this view has not been located.",
  showFirstSlide: "Show the first item",

  expSectionTitle: "Experimental design, datasets & ablations",
  expDatasetsLabel: "Datasets & benchmarks",
  expMetricsLabel: "Verbatim quantitative signals",
  expAblationLabel: "Ablation & comparison cues",
  expParsedTableLabel: "Verbatim table extract (unmodified values)",
  expFindingsLabel: "Experimental summary",
  expAbstractOnlyTitle: "Abstract only — full tables require local PDF",
  expAbstractOnlyBody: "Only quantitative signals actually present in the abstract are shown below. Load the local PDF to inspect result charts and ablation tables.",
  expNoMetricsInAbstract: "No explicit quantitative metrics or dataset names appear in the abstract.",
  expNoStructureTitle: "No reliable result chart or table located",
  expNoStructureBody: "Checked the first {scanned} pages of the local PDF and found no clear result tables or charts. Open the reader to verify or select a region manually.",

  formulaSectionTitle: "Core formulas & intuitive guide",
  formulaOriginalLabel: "Original equation crop",
  formulaSymbolsLabel: "Source symbol definitions",
  formulaIntuitionLabel: "Intuitive guide (assisted inference)",
  formulaAbstractOnlyTitle: "Abstracts rarely include full derivations",
  formulaAbstractOnlyBody: "Load the local PDF to locate numbered equations, source symbol definitions, and jump straight to the source page.",
  formulaAbstractExprLabel: "Mathematical expressions in abstract",
  formulaNoStructureTitle: "No standalone numbered equations detected",
  formulaNoStructureBody: "Checked the first {scanned} pages of the local PDF and found no clear standalone equations. Open the reader to verify or select a region manually.",

  inspSectionTitle: "Transferable inspiration & evidence",
  inspBasisLabel: "Paper factual basis",
  inspProfileOverlapLabel: "Overlap with your profile",
  inspMatchedDirectionsLabel: "Matched research directions",
  inspTransferPathLabel: "Concrete transfer path (AI / heuristic inference)",
  inspValidationLabel: "Suggested validation & replication boundary",
  inspNoAiYetTitle: "No AI transfer note generated yet",
  inspNoAiYetBody: "openFOLIO never invokes external models without explicit authorization. Generate an AI digest on demand, or review the local profile match above.",
  inspNoProfileHint: "Add your research lines, theories, and tech stack in Research Profile for more concrete transfer suggestions.",
  inspEditProfileLink: "Edit research profile",
  inspAskDeepDive: "Deep-dive transfer in Assistant",

  jumpOriginalPage: "Jump to source p. {page}",
  jumpOriginalPageShort: "Source p. {page}",
  jumpUnavailableNoAttachment: "Attachment version unverified; jump disabled",
  putFigureOnDesk: "Clip to desk",
  putTableOnDesk: "Clip to desk",
  putFormulaOnDesk: "Clip to desk",
  putPaperOnDesk: "Add paper to desk",
  exploreThisFigure: "Explore figure",
  exploreThisTable: "Explore table",
  exploreThisFormula: "Explore formula",
  exploreThisClue: "Keep exploring",
  openReaderManualCrop: "Open reader to inspect",
  openReaderGetPdf: "Get or upload the PDF in the reader",
  pageTag: "p. {page}",
  moreActionsAria: "More actions",
  discoverElapsedNote: "Checked {pages} pp · {ms}ms",
} as const satisfies Catalog<FeedSpec>;

export type CheckZh = Assert<Exact<FeedSpec, typeof zh>>;
export type CheckEn = Assert<Exact<FeedSpec, typeof en>>;

const translators: Record<Locale, Translator<FeedSpec>> = {
  "zh-CN": createT<FeedSpec>("zh-CN", zh),
  "en-US": createT<FeedSpec>("en-US", en),
};

export function getFeedTranslator(locale: Locale): Translator<FeedSpec> {
  return translators[locale];
}

export function useFeedT(overrideLocale?: Locale): {
  locale: Locale;
  t: Translator<FeedSpec>;
} {
  const ctx = useLocale();
  const locale = overrideLocale ?? ctx.locale;
  return { locale, t: translators[locale] };
}
