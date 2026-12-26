import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { quoteRange, type Citation } from "@/shared/reader-source";
import type { PageRect } from "./types";

export type OutlineItem = {
  title: string;
  page: number | null;
  children: OutlineItem[];
};
export type OutlineResult = {
  items: OutlineItem[];
  source: "embedded" | "extracted";
};
export type SearchMatch = {
  page: number;
  offset: number;
  snippet: string;
  rects: PageRect[];
};
export type PageText = Awaited<ReturnType<typeof extractPageText>>;
const textCache = new WeakMap<PDFPageProxy, Promise<PageText>>();

const STANDARD_HEADINGS = new Set([
  "abstract",
  "introduction",
  "related work",
  "related works",
  "background",
  "background and related work",
  "preliminaries",
  "problem formulation",
  "problem definition",
  "method",
  "methods",
  "methodology",
  "proposed method",
  "approach",
  "framework",
  "model",
  "experiments",
  "experimental setup",
  "experimental results",
  "evaluation",
  "results",
  "results and discussion",
  "discussion",
  "ablation study",
  "limitations",
  "conclusion",
  "conclusions",
  "conclusion and future work",
  "acknowledgments",
  "acknowledgements",
  "references",
  "appendix",
  "摘要",
  "引言",
  "相关工作",
  "研究背景",
  "问题定义",
  "研究方法",
  "方法",
  "实验",
  "实验设置",
  "实验结果",
  "结果与分析",
  "讨论",
  "局限性",
  "结论",
  "结论与展望",
  "致谢",
  "参考文献",
  "附录",
]);

function parseHeadingCandidate(
  rawLine: string,
): { title: string; level: 1 | 2 | 3 } | null {
  const line = rawLine.replace(/\s+/g, " ").trim();
  if (line.length < 2 || line.length > 92) return null;
  // Reject sentence-like lines ending with punctuation or starting with bullets
  if (/[,;:。；，]$/.test(line)) return null;
  if (/^[•·▪\-–—*]/.test(line)) return null;
  // Reject figure/table captions or page numbers
  if (/^(?:fig(?:ure)?|table|tab|eq|equation|algorithm)\s*\.?\s*\d+/i.test(line))
    return null;
  if (/^\d+$/.test(line)) return null;

  // Numbered academic headings: "1 Introduction", "2.1 Methods", "3.2.1 Ablation"
  const numbered =
    /^(\d+(?:\.\d+){0,2})\.?\s+([A-Za-z\u4e00-\u9fff][^\n]{1,80})$/.exec(line);
  if (numbered) {
    const [, num, body] = numbered;
    const parts = num.split(".");
    const top = Number(parts[0]);
    if (top < 1 || top > 30) return null;
    if (body.length > 82 || /[.。?!]$/.test(body)) return null;
    if (!/[A-Za-z\u4e00-\u9fff]{2,}/.test(body)) return null;
    // Filter out obvious years/dates like "2024 Conference on..."
    if (parts.length === 1 && top > 20) return null;
    const level = Math.min(3, parts.length) as 1 | 2 | 3;
    return { title: `${num} ${body.trim()}`, level };
  }

  // Roman numeral headings: "I. INTRODUCTION", "II. Related Work"
  const roman =
    /^([IVX]{1,4})\.\s+([A-Za-z][A-Za-z0-9\s\-:&/]{2,70})$/.exec(line);
  if (roman) {
    const [, numeral, body] = roman;
    if (/[.?!]$/.test(body)) return null;
    return { title: `${numeral}. ${body.trim()}`, level: 1 };
  }

  // Appendix headings: "Appendix A: Proofs" / "Appendix A Proofs"
  const appendix =
    /^(Appendix\s+[A-Z](?:\.\d+)?(?:\s*[:.\-—]\s*|\s+)[^\n]{2,70})$/i.exec(line);
  if (appendix && !/[.?!]$/.test(appendix[1])) {
    return { title: appendix[1].trim(), level: 1 };
  }

  // Standard top-level unnumbered section titles
  const normalized = line.toLowerCase().replace(/[:：]+$/, "").trim();
  if (STANDARD_HEADINGS.has(normalized)) {
    return { title: line.replace(/[:：]+$/, "").trim(), level: 1 };
  }

  return null;
}

export function extractOutlineFromPageTexts(
  pages: Array<{ page: number; text: string }>,
): OutlineItem[] {
  const roots: OutlineItem[] = [];
  let currentL1: OutlineItem | null = null;
  let currentL2: OutlineItem | null = null;
  const seen = new Set<string>();

  for (const page of pages) {
    const lines = page.text.split(/\r?\n/);
    for (const rawLine of lines) {
      const parsed = parseHeadingCandidate(rawLine);
      if (!parsed) continue;
      const dedupeKey = `${parsed.title.toLowerCase()}@${page.page}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const node: OutlineItem = {
        title: parsed.title,
        page: page.page,
        children: [],
      };
      if (parsed.level === 1) {
        roots.push(node);
        currentL1 = node;
        currentL2 = null;
      } else if (parsed.level === 2) {
        if (currentL1) {
          currentL1.children.push(node);
        } else {
          roots.push(node);
        }
        currentL2 = node;
      } else {
        if (currentL2) {
          currentL2.children.push(node);
        } else if (currentL1) {
          currentL1.children.push(node);
        } else {
          roots.push(node);
        }
      }
    }
  }

  return roots;
}

export async function readOutlineWithFallback(
  doc: PDFDocumentProxy,
): Promise<OutlineResult> {
  const embedded = await readOutline(doc);
  if (embedded.length > 0) {
    return { items: embedded, source: "embedded" };
  }
  const maxPages = Math.min(doc.numPages, 40);
  const pages: Array<{ page: number; text: string }> = [];
  for (let start = 1; start <= maxPages; start += 4) {
    const batch = await Promise.allSettled(
      Array.from({ length: Math.min(4, maxPages - start + 1) }, (_, idx) =>
        doc.getPage(start + idx).then(readPageText),
      ),
    );
    for (const res of batch) {
      if (res.status === "fulfilled") {
        pages.push({ page: res.value.page, text: res.value.text });
      }
    }
  }
  return {
    items: extractOutlineFromPageTexts(pages),
    source: "extracted",
  };
}

export async function readOutline(
  doc: PDFDocumentProxy,
): Promise<OutlineItem[]> {
  const outline = await doc.getOutline();
  async function resolveItem(
    item: NonNullable<typeof outline>[number],
  ): Promise<OutlineItem> {
    let page = null;
    try {
      const dest =
        typeof item.dest === "string"
          ? await doc.getDestination(item.dest)
          : item.dest;
      const ref = dest?.[0];
      if (typeof ref === "number") page = ref + 1;
      else if (ref && typeof ref === "object")
        page = (await doc.getPageIndex(ref)) + 1;
    } catch {
      // An unresolved entry can still contain navigable children.
    }
    return {
      title: item.title,
      page,
      children: await Promise.all(item.items.map(resolveItem)),
    };
  }
  return Promise.all((outline ?? []).map(resolveItem));
}

async function extractPageText(page: PDFPageProxy) {
  const content = await page.getTextContent();
  let text = "";
  const runs = content.items.flatMap((item) => {
    if (!("str" in item)) return [];
    const offset = text.length;
    text += item.str + (item.hasEOL ? "\n" : "");
    return item.str ? [{ item, offset }] : [];
  });
  return {
    page: page.pageNumber,
    text,
    runs,
    viewport: page.getViewport({ scale: 1 }),
  };
}

export function readPageText(page: PDFPageProxy) {
  const cached = textCache.get(page);
  if (cached) return cached;
  const entry = extractPageText(page).catch((error) => {
    textCache.delete(page);
    throw error;
  });
  textCache.set(page, entry);
  return entry;
}

function runRect(
  { viewport }: PageText,
  { item }: PageText["runs"][number],
  start = 0,
  end = 1,
): PageRect {
  const [a, b, , , x, y] = item.transform;
  const direction = Math.hypot(a, b) || 1;
  const dx = (a / direction) * item.width;
  const dy = (b / direction) * item.width;
  const points = [start, end].flatMap((offset) => [
    viewport.convertToViewportPoint(x + dx * offset, y + dy * offset),
    viewport.convertToViewportPoint(
      x + dx * offset - (b / direction) * item.height,
      y + dy * offset + (a / direction) * item.height,
    ),
  ]);
  const xs = points.map(([left]) => left / viewport.width);
  const ys = points.map(([, top]) => top / viewport.height);
  const left = Math.max(0, Math.min(...xs));
  const top = Math.max(0, Math.min(...ys));
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(1, Math.max(...xs)) - left),
    height: Math.max(0, Math.min(1, Math.max(...ys)) - top),
  };
}

export function areaText(page: PageText, area: PageRect) {
  const margin = 42 / page.viewport.height;
  const nearby = page.runs.filter((run) => {
    const rect = runRect(page, run);
    return (
      rect.x < area.x + area.width + 0.06 &&
      rect.x + rect.width > area.x - 0.06 &&
      rect.y < area.y + area.height + margin &&
      rect.y + rect.height > area.y - margin
    );
  });
  // Send an actual contiguous passage. The question and server retrieval
  // supply the crop instructions and broader page context separately.
  const first = nearby[0];
  const last = nearby.at(-1);
  if (!first || !last) return page.text.trim().slice(0, 4000);
  const end = Math.min(first.offset + 900, last.offset + last.item.str.length);
  return page.text.slice(first.offset, end).trim();
}

export function citationRects(data: PageText, citation: Citation): PageRect[] {
  if (citation.page !== data.page) return [];
  const range = quoteRange(data.text, citation);
  if (!range) return [];
  const lines: PageRect[] = [];
  for (const run of data.runs) {
    const { offset, item } = run;
    if (
      offset >= range.end ||
      offset + item.str.length <= range.start ||
      !item.str.trim()
    )
      continue;
    const start = Math.max(0, range.start - offset) / item.str.length;
    const end = Math.min(item.str.length, range.end - offset) / item.str.length;
    const rect = runRect(data, run, start, end);
    if (!rect.width || !rect.height) continue;
    // PDF.js often separates symbols and subscripts into individual runs.
    // Join neighbors on the same line without spanning columns or line wraps.
    const last = lines.at(-1);
    const gap = last ? rect.x - (last.x + last.width) : Infinity;
    if (
      last &&
      gap >= -0.005 &&
      gap < 0.014 &&
      Math.abs(last.y + last.height / 2 - rect.y - rect.height / 2) <
        Math.max(last.height, rect.height) * 0.65
    ) {
      const bottom = Math.max(last.y + last.height, rect.y + rect.height);
      last.y = Math.min(last.y, rect.y);
      last.height = bottom - last.y;
      last.width = Math.max(last.width, rect.x + rect.width - last.x);
    } else lines.push(rect);
  }
  return lines;
}

export function searchPage(data: PageText, query: string): SearchMatch[] {
  const matches: SearchMatch[] = [];
  const pattern = query
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  if (!pattern) return matches;
  const { text, runs } = data;
  let runIndex = 0;
  for (const match of text.matchAll(new RegExp(pattern, "giu"))) {
    while (
      runIndex + 1 < runs.length &&
      runs[runIndex + 1].offset <= match.index
    )
      runIndex++;
    const after = match.index + match[0].length;
    const rects: PageRect[] = [];
    for (
      let index = runIndex;
      index < runs.length && runs[index].offset < after;
      index++
    ) {
      const run = runs[index];
      const { offset, item } = run;
      const start = Math.max(0, match.index - offset) / item.str.length;
      const end = Math.min(item.str.length, after - offset) / item.str.length;
      if (end > start) rects.push(runRect(data, run, start, end));
    }
    matches.push({
      page: data.page,
      offset: match.index,
      snippet: [
        text.slice(Math.max(0, match.index - 34), match.index),
        match[0],
        text.slice(
          match.index + match[0].length,
          match.index + match[0].length + 54,
        ),
      ]
        .join("")
        .replace(/\s+/g, " ")
        .trim(),
      rects,
    });
  }
  return matches;
}
