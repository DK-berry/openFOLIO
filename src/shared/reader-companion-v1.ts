import type { ReaderSource } from "./reader-source";

export interface ReaderGlanceRequestV1 {
  sourcePaperId: string;
  targetPaperId?: string;
  citationText?: string; // 正文引文标记或标题片段
  doi?: string;
}

export interface ReaderGlanceResponseV1 {
  found: boolean;
  inLibrary: boolean;
  paper?: {
    id: string;
    title: string;
    authors: string[];
    venue?: string;
    year?: number;
    tldrZh?: string;
    tldrEn?: string;
    abstractSnippet?: string;
    hasLocalPdf: boolean;
    starRating?: number;
    readStatus?: string;
  };
  externalHint?: {
    citationText: string;
    matchedTitle?: string;
    searchQuery: string;
  };
}

export interface ReaderEchoItemV1 {
  id: string;
  paperId: string;
  paperTitle: string;
  venue?: string;
  year?: number;
  kind: "highlight" | "note" | "paper_snippet";
  excerpt: string;
  page?: number;
  // Only versioned body hits can supply a location. Legacy cards remain readable.
  source?: ReaderSource;
  quote?: string;
  hasLocalPdf: boolean;
  score: number;
  matchedTerms: string[];
}

export interface ReaderEchoResponseV1 {
  paperId: string;
  page: number;
  warming?: boolean; // 索引正在预热，当前命中可能不完整。
  items: ReaderEchoItemV1[]; // 最多 4 条，严格排除当前 paperId，纯本地 FTS5
  elapsedMs: number;
}

export interface QuickExplainRequestV1 {
  paperId: string;
  page?: number;
  selectedText: string;
  surroundingContext?: string;
  mode?: "auto" | "term" | "formula" | "translate";
}

export interface QuickExplainResponseV1 {
  mode: "term" | "formula" | "translate" | "passage";
  headline: string;       // 一句话精炼点睛（<= 40 字）
  explanation: string;    // 2-3 句白话解释（直奔主题，无 AI 套话）
  formulaBreakdown?: Array<{ symbol: string; meaning: string }>;
  offlineFallback: boolean;
  modelUsed?: string;
}

export interface ParallelCompareRequestV1 {
  leftPaperId: string;
  rightPaperId: string;
}

export interface ParallelCompareRowV1 {
  dimension: "problem" | "method" | "findings";
  label: string;
  leftSummary: string;
  rightSummary: string;
  keyDelta: string;
}

export interface ParallelCompareResponseV1 {
  leftPaperId: string;
  rightPaperId: string;
  leftTitle: string;
  rightTitle: string;
  rows: ParallelCompareRowV1[]; // 固定 3 行：核心问题 / 核心方法 / 关键结论
  offlineFallback: boolean;
  cached: boolean;
}
