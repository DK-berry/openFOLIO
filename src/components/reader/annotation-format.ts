import type { Highlight } from "@/shared";

export const HIGHLIGHT_COLORS = [
  { hex: "#FDE047", label: "核心结论", legacy: "#facc15" },
  { hex: "#86EFAC", label: "方法设计", legacy: "#4ade80" },
  { hex: "#93C5FD", label: "实验数据", legacy: "#38bdf8" },
  { hex: "#FCA5A5", label: "局限与疑问", legacy: "#fb7185" },
] as const;

export function highlightCategory(h: Pick<Highlight, "kind" | "color">) {
  if (h.kind === "area") return "图表与公式剪藏";
  const color = h.color.toLowerCase();
  return (
    HIGHLIGHT_COLORS.find(
      ({ hex, legacy }) => color === hex.toLowerCase() || color === legacy,
    )?.label ?? "核心结论"
  );
}

export function clipImageUrl(h: Pick<Highlight, "id" | "paperId">) {
  return `/api/papers/${encodeURIComponent(h.paperId)}/highlights/${encodeURIComponent(h.id)}/image`;
}

export const CLIP_LINE = /^!\[clip:([\w-]+)\|p\.(\d+)\]\(([^\s)]+)\)$/;
export const QUOTE_LINE = /^> \[p\.(\d+) · ([^\]]+)\]\(#hl-([\w-]+)\)\s*(.*)$/;

export function annotationMarkdown(h: Highlight) {
  if (h.kind === "area")
    return `![clip:${h.id}|p.${h.page}](${clipImageUrl(h)})`;
  return `> [p.${h.page} · ${highlightCategory(h)}](#hl-${h.id}) ${h.text.replace(/\s+/g, " ").trim()}`;
}
