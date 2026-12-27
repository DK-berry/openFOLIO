import type { Locale } from "@/i18n/core/locale";
import type { Highlight } from "@/shared";

export type HighlightCategoryId =
  | "finding"
  | "method"
  | "data"
  | "question"
  | "clip";

export const HIGHLIGHT_COLORS = [
  { id: "finding", hex: "#FDE047", label: "核心结论", labelEn: "Key finding", legacy: "#facc15" },
  { id: "method", hex: "#86EFAC", label: "方法设计", labelEn: "Method", legacy: "#4ade80" },
  { id: "data", hex: "#93C5FD", label: "实验数据", labelEn: "Results", legacy: "#38bdf8" },
  { id: "question", hex: "#FCA5A5", label: "局限与疑问", labelEn: "Limitations", legacy: "#fb7185" },
] as const;

export function highlightCategoryId(
  h: Pick<Highlight, "kind" | "color">,
): HighlightCategoryId {
  if (h.kind === "area") return "clip";
  const color = h.color.toLowerCase();
  return (
    HIGHLIGHT_COLORS.find(
      ({ hex, legacy }) => color === hex.toLowerCase() || color === legacy,
    )?.id ?? "finding"
  );
}

export function highlightCategory(
  h: Pick<Highlight, "kind" | "color">,
  locale: Locale = "zh-CN",
): string {
  const id = highlightCategoryId(h);
  if (id === "clip") {
    return locale === "en-US" ? "Figure / Equation" : "图表与公式剪藏";
  }
  const entry = HIGHLIGHT_COLORS.find((c) => c.id === id) ?? HIGHLIGHT_COLORS[0];
  return locale === "en-US" ? entry.labelEn : entry.label;
}

export function clipImageUrl(h: Pick<Highlight, "id" | "paperId">) {
  return `/api/papers/${encodeURIComponent(h.paperId)}/highlights/${encodeURIComponent(h.id)}/image`;
}

export const CLIP_LINE = /^!\[clip:([\w-]+)\|p\.(\d+)\]\(([^\s)]+)\)$/;
export const QUOTE_LINE = /^> \[p\.(\d+) · ([^\]]+)\]\(#hl-([\w-]+)\)\s*(.*)$/;

export function annotationMarkdown(h: Highlight, locale: Locale = "zh-CN") {
  if (h.kind === "area")
    return `![clip:${h.id}|p.${h.page}](${clipImageUrl(h)})`;
  return `> [p.${h.page} · ${highlightCategory(h, locale)}](#hl-${h.id}) ${h.text.replace(/\s+/g, " ").trim()}`;
}
