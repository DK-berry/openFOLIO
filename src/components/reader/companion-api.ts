import type { Locale } from "@/i18n/core/locale";
import type {
  ParallelCompareRequestV1,
  ParallelCompareResponseV1,
  QuickExplainRequestV1,
  QuickExplainResponseV1,
  ReaderEchoItemV1,
  ReaderEchoResponseV1,
  ReaderGlanceRequestV1,
  ReaderGlanceResponseV1,
} from "@/shared/reader-companion-v1";
import { libraryFetch } from "../api";

export const QUICK_EXPLAIN_MODE_LABELS: Record<
  QuickExplainResponseV1["mode"],
  string
> = {
  term: "术语速解",
  formula: "公式拆解",
  translate: "精准译文",
  passage: "段落速解",
};

export const QUICK_EXPLAIN_MODE_LABELS_EN: Record<
  QuickExplainResponseV1["mode"],
  string
> = {
  term: "Term explain",
  formula: "Formula breakdown",
  translate: "Translation",
  passage: "Passage explain",
};

export const ECHO_KIND_LABELS: Record<ReaderEchoItemV1["kind"], string> = {
  highlight: "历史高亮",
  note: "精读笔记",
  paper_snippet: "库内片段",
};

export const READ_STATUS_LABELS: Record<string, string> = {
  unread: "未读",
  reading: "精读中",
  read: "已读",
  archived: "归档",
};

const BRACKET_CITATION_RE = /\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]/;
const PAREN_AUTHOR_YEAR_RE =
  /\([A-Z][A-Za-z-]+(?:\s+et\s+al\.|\s+(?:&|and)\s+[A-Z][A-Za-z-]+)?,?\s*(?:19|20)\d{2}[a-z]?(?:;\s*[^)]{3,80})?\)/;
const DOI_RE = /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+\b/;
const ARXIV_RE = /\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?\b/i;

/**
 * Pure-click citation detector for PDF text layer tokens.
 * Extracts a citation marker or identifier when the user clicks directly on a citation span.
 */
export function extractCitationHintFromText(
  rawText: string,
  hit?: (start: number, end: number) => boolean,
  { before, after } = { before: "", after: "" },
): { citationText: string; doi?: string } | null {
  // PDF.js may place a whole line, including several references, in one
  // span, or split one marker across fonts. Only hit-test the intersection
  // with the clicked span, in the original UTF-16 offsets of its text node.
  const line = before + rawText + after;
  for (const pattern of [DOI_RE, ARXIV_RE, BRACKET_CITATION_RE, PAREN_AUTHOR_YEAR_RE]) {
    for (const match of line.matchAll(new RegExp(pattern.source, pattern.flags + "g"))) {
      const offset = match.index - before.length;
      const start = Math.max(0, offset);
      const end = Math.min(rawText.length, offset + match[0].length);
      if (start >= end || (hit && !hit(start, end))) continue;
      const citationText = match[0].replace(/\s+/g, " ");
      return pattern === DOI_RE ? { citationText, doi: citationText } : { citationText };
    }
  }

  return null;
}

export function buildOfflineQuickExplainFallback(
  selectedText: string,
  mode: QuickExplainRequestV1["mode"] = "auto",
  locale: Locale = "zh-CN",
): QuickExplainResponseV1 {
  const trimmed = selectedText.replace(/\s+/g, " ").trim();
  const looksFormula = /[=∑∫√λθσμ∈∀∃≤≥≈±^_]/.test(trimmed);
  const resolvedMode: QuickExplainResponseV1["mode"] =
    mode === "formula"
      ? "formula"
      : mode === "term"
        ? "term"
        : mode === "translate"
          ? "translate"
          : looksFormula
            ? "formula"
            : "passage";
  const snippet = trimmed.length > 72 ? `${trimmed.slice(0, 72)}…` : trimmed;
  if (locale === "en-US") {
    return {
      mode: resolvedMode,
      headline: "Local offline fallback",
      explanation: `No fast model is connected yet. Kept your selection “${snippet}” so you can save it to notes or click Ask Steward once a model is configured.`,
      offlineFallback: true,
    };
  }
  return {
    mode: resolvedMode,
    headline: "当前处于本地离线兜底模式",
    explanation: `暂未连接可用快速模型，已保留所选原文「${snippet}」。你可直接摘入笔记留存，或在配置模型后点击「继续问管家」深入解读。`,
    offlineFallback: true,
  };
}

export function buildOfflineCompareFallback(
  leftPaperId: string,
  rightPaperId: string,
  leftTitle: string,
  rightTitle: string,
  locale: Locale = "zh-CN",
): ParallelCompareResponseV1 {
  if (locale === "en-US") {
    return {
      leftPaperId,
      rightPaperId,
      leftTitle,
      rightTitle,
      rows: [
        {
          dimension: "problem",
          label: "Core problem",
          leftSummary: "No model summary yet. Compare the introduction and abstract on the left.",
          rightSummary: "No model summary yet. Compare the introduction and abstract on the right.",
          keyDelta: "Offline fallback view. Configure a model to summarize differences automatically.",
        },
        {
          dimension: "method",
          label: "Core method",
          leftSummary: "Compare the method section and figures directly on the left.",
          rightSummary: "Compare the method section and figures directly on the right.",
          keyDelta: "Scroll each pane independently to compare method sections side by side.",
        },
        {
          dimension: "findings",
          label: "Key findings",
          leftSummary: "Review the experiments and conclusion sections on the left.",
          rightSummary: "Review the experiments and conclusion sections on the right.",
          keyDelta: "Offline mode makes no external calls; side-by-side reading and notes work as usual.",
        },
      ],
      offlineFallback: true,
      cached: false,
    };
  }
  return {
    leftPaperId,
    rightPaperId,
    leftTitle,
    rightTitle,
    rows: [
      {
        dimension: "problem",
        label: "核心问题",
        leftSummary: "暂未获取到模型摘要，建议对照左侧引言与摘要部分。",
        rightSummary: "暂未获取到模型摘要，建议对照右侧引言与摘要部分。",
        keyDelta: "当前为离线兜底视图，配置模型后可自动提炼两篇问题定义差异。",
      },
      {
        dimension: "method",
        label: "核心方法",
        leftSummary: "请直接对照左侧方法章节与图表。",
        rightSummary: "请直接对照右侧方法章节与图表。",
        keyDelta: "可同步翻至各自方法页进行同屏逐段比对。",
      },
      {
        dimension: "findings",
        label: "关键结论",
        leftSummary: "请结合左侧实验或结论章节查看主要结果。",
        rightSummary: "请结合右侧实验或结论章节查看主要结果。",
        keyDelta: "离线模式不调用外部接口，你的双栏精读与批注完全不受影响。",
      },
    ],
    offlineFallback: true,
    cached: false,
  };
}

export function formatQuickExplainNote(
  selectedText: string,
  page: number,
  result: QuickExplainResponseV1,
  locale: Locale = "zh-CN",
): string {
  const quote = selectedText.replace(/\s+/g, " ").trim();
  const isEn = locale === "en-US";
  const modeLabel = isEn
    ? QUICK_EXPLAIN_MODE_LABELS_EN[result.mode]
    : QUICK_EXPLAIN_MODE_LABELS[result.mode];
  const lines = [
    isEn ? `> ${quote} (p. ${page})` : `> ${quote}（第 ${page} 页）`,
    "",
    `**${modeLabel} · ${result.headline}**`,
    result.explanation,
  ];
  if (result.formulaBreakdown?.length) {
    lines.push(
      "",
      ...result.formulaBreakdown.map((item) =>
        isEn
          ? `- \`${item.symbol}\`: ${item.meaning}`
          : `- \`${item.symbol}\`：${item.meaning}`,
      ),
    );
  }
  return lines.join("\n");
}

export function formatEchoNoteMarkdown(
  item: ReaderEchoItemV1,
  locale: Locale = "zh-CN",
): string {
  const isEn = locale === "en-US";
  const loc = item.page
    ? isEn
      ? ` · p. ${item.page}`
      : ` · 第 ${item.page} 页`
    : "";
  const excerpt = item.excerpt.replace(/\s+/g, " ").trim();
  return isEn
    ? `> ${excerpt}\n>\n> — Related paper: “${item.paperTitle}”${loc}`
    : `> ${excerpt}\n>\n> —— 关联文献：《${item.paperTitle}》${loc}`;
}

export async function fetchQuickExplain(
  payload: QuickExplainRequestV1,
  signal?: AbortSignal,
  locale: Locale = "zh-CN",
): Promise<QuickExplainResponseV1> {
  try {
    const res = await libraryFetch("/api/reader/quick-explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      return buildOfflineQuickExplainFallback(
        payload.selectedText,
        payload.mode,
        locale,
      );
    }
    const json = (await res.json()) as Partial<QuickExplainResponseV1>;
    if (typeof json.headline !== "string" || typeof json.explanation !== "string") {
      return buildOfflineQuickExplainFallback(
        payload.selectedText,
        payload.mode,
        locale,
      );
    }
    return {
      mode: json.mode ?? "passage",
      headline: json.headline,
      explanation: json.explanation,
      formulaBreakdown: Array.isArray(json.formulaBreakdown)
        ? json.formulaBreakdown
        : undefined,
      offlineFallback: Boolean(json.offlineFallback),
      modelUsed: json.modelUsed,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return buildOfflineQuickExplainFallback(
      payload.selectedText,
      payload.mode,
      locale,
    );
  }
}

export async function fetchCitationGlance(
  payload: ReaderGlanceRequestV1,
  signal?: AbortSignal,
): Promise<ReaderGlanceResponseV1> {
  const res = await libraryFetch("/api/reader/glance", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  // Only a successful library lookup can confirm an uncatalogued citation.
  if (!res.ok) throw new Error("glance_unavailable");
  return (await res.json()) as ReaderGlanceResponseV1;
}

export async function fetchLibraryEcho(
  paperId: string,
  page: number,
  query?: string,
  signal?: AbortSignal,
  options?: { throwOnError: boolean },
): Promise<ReaderEchoResponseV1> {
  const params = new URLSearchParams({
    paperId,
    page: String(Math.max(1, Math.trunc(page))),
  });
  if (query?.trim()) params.set("query", query.trim());
  try {
    const res = await libraryFetch(`/api/reader/echo?${params.toString()}`, {
      signal,
    });
    if (!res.ok) throw new Error("echo_unavailable");
    const data = (await res.json()) as Partial<ReaderEchoResponseV1>;
    const safeItems = Array.isArray(data.items)
      ? data.items.filter((item) => item.paperId !== paperId).slice(0, 4)
      : [];
    return {
      paperId,
      page,
      items: safeItems,
      ...(data.warming === true && { warming: true }),
      elapsedMs: typeof data.elapsedMs === "number" ? data.elapsedMs : 0,
    };
  } catch (error) {
    // Background callers may still opt for the original quiet fallback.
    if (options?.throwOnError || (error instanceof DOMException && error.name === "AbortError")) throw error;
    return { paperId, page, items: [], elapsedMs: 0 };
  }
}

export async function fetchParallelCompare(
  payload: ParallelCompareRequestV1,
  fallbackTitles?: { leftTitle: string; rightTitle: string },
  signal?: AbortSignal,
  locale: Locale = "zh-CN",
): Promise<ParallelCompareResponseV1> {
  const defaultLeft = locale === "en-US" ? "Left paper" : "左侧论文";
  const defaultRight = locale === "en-US" ? "Right paper" : "右侧论文";
  try {
    const res = await libraryFetch("/api/reader/compare-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      return buildOfflineCompareFallback(
        payload.leftPaperId,
        payload.rightPaperId,
        fallbackTitles?.leftTitle ?? defaultLeft,
        fallbackTitles?.rightTitle ?? defaultRight,
        locale,
      );
    }
    const data = (await res.json()) as ParallelCompareResponseV1;
    if (!Array.isArray(data.rows) || data.rows.length === 0) {
      return buildOfflineCompareFallback(
        payload.leftPaperId,
        payload.rightPaperId,
        fallbackTitles?.leftTitle ?? defaultLeft,
        fallbackTitles?.rightTitle ?? defaultRight,
        locale,
      );
    }
    return data;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return buildOfflineCompareFallback(
      payload.leftPaperId,
      payload.rightPaperId,
      fallbackTitles?.leftTitle ?? defaultLeft,
      fallbackTitles?.rightTitle ?? defaultRight,
      locale,
    );
  }
}
