import type { Direction, Paper } from "@/shared";
import type { ImportanceFilter, LibraryCriteria } from "@/shared/library-views";

export type PaperSortField = LibraryCriteria["sortField"];
export type SortDirection = LibraryCriteria["sortDir"];
export type PdfFilterValue = LibraryCriteria["pdfFilter"];

export const SORT_FIELD_OPTIONS: ReadonlyArray<
  readonly [PaperSortField, string]
> = [
  ["saved", "收藏时间"],
  ["importance", "星级"],
  ["year", "发表年份"],
  ["direction", "研究类别"],
  ["title", "标题"],
];

export const PDF_FILTER_OPTIONS: ReadonlyArray<
  readonly [PdfFilterValue, string]
> = [
  ["all", "全部 PDF"],
  ["ready", "已有 PDF"],
  ["none", "未下载"],
];

const titleCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

const directionCollator = new Intl.Collator("zh-CN", {
  sensitivity: "base",
  numeric: true,
});

export function defaultSortDirection(field: PaperSortField): SortDirection {
  switch (field) {
    case "saved":
    case "importance":
    case "year":
      return "desc";
    case "direction":
    case "title":
      return "asc";
  }
}

export function toggleTableSort(
  currentField: PaperSortField,
  currentDir: SortDirection,
  clickedField: PaperSortField,
): { field: PaperSortField; dir: SortDirection } {
  if (currentField === clickedField) {
    return {
      field: clickedField,
      dir: currentDir === "desc" ? "asc" : "desc",
    };
  }
  return {
    field: clickedField,
    dir: defaultSortDirection(clickedField),
  };
}

export function matchedDirectionsOf(
  item: Paper,
  explicitlyEditedIds: ReadonlySet<string>,
): string[] {
  if (item.directionIds && item.directionIds.length > 0) {
    return item.directionIds;
  }
  if (explicitlyEditedIds.has(item.id)) {
    return [];
  }
  const raw = item.metadata.matchedDirectionIds;
  return Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : [];
}

export function paperYearOf(item: Paper): string | null {
  const raw = item.publishedAt?.trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})/);
  return match ? match[1]! : null;
}

export function primaryDirectionOf(
  item: Paper,
  directionMap: ReadonlyMap<string, Direction>,
  explicitlyEditedIds: ReadonlySet<string>,
): Direction | null {
  const ids = matchedDirectionsOf(item, explicitlyEditedIds);
  for (const id of ids) {
    const dir = directionMap.get(id);
    if (dir) return dir;
  }
  return null;
}

export interface LibraryFilterCriteria {
  statusFilter: string;
  collectionPaperIds: ReadonlySet<string> | null;
  directionFilter: string;
  importanceFilter: ImportanceFilter;
  yearFilter: string;
  pdfFilter: PdfFilterValue;
  explicitlyEditedIds: ReadonlySet<string>;
}

export function matchesLibraryFilters(
  item: Paper,
  criteria: LibraryFilterCriteria,
  omit?: Partial<
    Record<"direction" | "importance" | "year" | "pdf", boolean>
  >,
): boolean {
  if (
    criteria.statusFilter !== "all" &&
    item.readStatus !== criteria.statusFilter
  ) {
    return false;
  }
  if (
    criteria.collectionPaperIds &&
    !criteria.collectionPaperIds.has(item.id)
  ) {
    return false;
  }
  if (!omit?.pdf) {
    if (criteria.pdfFilter === "ready" && item.pdfStatus !== "ready") {
      return false;
    }
    if (criteria.pdfFilter === "none" && item.pdfStatus === "ready") {
      return false;
    }
  }
  if (!omit?.direction && criteria.directionFilter) {
    const dirs = matchedDirectionsOf(item, criteria.explicitlyEditedIds);
    if (!dirs.includes(criteria.directionFilter)) {
      return false;
    }
  }
  if (
    !omit?.importance &&
    criteria.importanceFilter !== "all" &&
    (criteria.importanceFilter === "2+"
      ? item.importance < 2
      : item.importance !== criteria.importanceFilter)
  ) {
    return false;
  }
  if (!omit?.year && criteria.yearFilter !== "all") {
    if (paperYearOf(item) !== criteria.yearFilter) {
      return false;
    }
  }
  return true;
}

export function computeAvailableYears(
  papers: readonly Paper[],
  criteria: LibraryFilterCriteria,
): Array<{ year: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of papers) {
    if (!matchesLibraryFilters(item, criteria, { year: true })) continue;
    const year = paperYearOf(item);
    if (!year) continue;
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  if (criteria.yearFilter !== "all" && !counts.has(criteria.yearFilter)) {
    counts.set(criteria.yearFilter, 0);
  }
  return [...counts.entries()]
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .map(([year, count]) => ({ year, count }));
}

export function computeDirectionCounts(
  papers: readonly Paper[],
  criteria: LibraryFilterCriteria,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of papers) {
    if (!matchesLibraryFilters(item, criteria, { direction: true })) continue;
    const dirs = matchedDirectionsOf(item, criteria.explicitlyEditedIds);
    for (const id of new Set(dirs)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

export function computeImportanceCounts(
  papers: readonly Paper[],
  criteria: LibraryFilterCriteria,
): { 1: number; 2: number; 3: number } {
  const counts = { 1: 0, 2: 0, 3: 0 };
  for (const item of papers) {
    if (!matchesLibraryFilters(item, criteria, { importance: true })) continue;
    counts[item.importance]++;
  }
  return counts;
}

export function sortLibraryPapers(
  papers: readonly Paper[],
  sortField: PaperSortField,
  sortDir: SortDirection,
  directionMap: ReadonlyMap<string, Direction>,
  explicitlyEditedIds: ReadonlySet<string>,
): Paper[] {
  const factor = sortDir === "asc" ? 1 : -1;

  if (sortField === "saved") {
    return sortDir === "desc" ? [...papers] : [...papers].reverse();
  }

  return papers.toSorted((a, b) => {
    if (sortField === "importance") {
      if (a.importance !== b.importance) {
        return (a.importance - b.importance) * factor;
      }
      const yearA = Number(paperYearOf(a) ?? 0);
      const yearB = Number(paperYearOf(b) ?? 0);
      if (yearA !== yearB) return yearB - yearA;
      return titleCollator.compare(a.title, b.title);
    }

    if (sortField === "year") {
      const yA = paperYearOf(a);
      const yB = paperYearOf(b);
      if (yA && yB && yA !== yB) {
        return (Number(yA) - Number(yB)) * factor;
      }
      if (yA && !yB) return -1;
      if (!yA && yB) return 1;
      if (a.importance !== b.importance) return b.importance - a.importance;
      return titleCollator.compare(a.title, b.title);
    }

    if (sortField === "direction") {
      const dirA =
        primaryDirectionOf(a, directionMap, explicitlyEditedIds)?.name ?? "";
      const dirB =
        primaryDirectionOf(b, directionMap, explicitlyEditedIds)?.name ?? "";
      if (dirA && !dirB) return -1;
      if (!dirA && dirB) return 1;
      if (dirA !== dirB) {
        return directionCollator.compare(dirA, dirB) * factor;
      }
      if (a.importance !== b.importance) return b.importance - a.importance;
      return titleCollator.compare(a.title, b.title);
    }

    // sortField === "title"
    return titleCollator.compare(a.title, b.title) * factor;
  });
}

export function filterAndSortLibraryPapers(
  papers: readonly Paper[],
  criteria: LibraryFilterCriteria,
  sortField: PaperSortField,
  sortDir: SortDirection,
  directionMap: ReadonlyMap<string, Direction>,
): Paper[] {
  const filtered = papers.filter((item) =>
    matchesLibraryFilters(item, criteria),
  );
  return sortLibraryPapers(
    filtered,
    sortField,
    sortDir,
    directionMap,
    criteria.explicitlyEditedIds,
  );
}

export type BuiltinField =
  | "problemZh"
  | "theoryAnchor"
  | "methodZh"
  | "datasetEval"
  | "limitationZh"
  | "researchGapZh";

const EMPTY_CELL_PLACEHOLDERS = new Set([
  "",
  "-",
  "—",
  "–",
  "n/a",
  "na",
  "none",
  "null",
  "无",
  "暂无",
  "未提及",
  "无显式理论锚点",
  "未明确提及",
]);

export function isEffectivelyEmptyMatrixValue(
  value: string | null | undefined,
): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return EMPTY_CELL_PLACEHOLDERS.has(normalized);
}

export function findEmptyMatrixColumnKeys<
  TRow extends { paperId: string } & Partial<Record<BuiltinField, string>>,
>(
  rows: TRow[],
  builtinKeys: readonly BuiltinField[],
  customCols: readonly string[],
  getCustomVal: (row: TRow, colName: string) => string,
): { emptyBuiltin: BuiltinField[]; emptyCustom: string[] } {
  if (rows.length === 0) {
    return { emptyBuiltin: [], emptyCustom: [] };
  }
  const emptyBuiltin = builtinKeys.filter((key) =>
    rows.every((row) => isEffectivelyEmptyMatrixValue(row[key])),
  );
  const emptyCustom = customCols.filter((colName) =>
    rows.every((row) => isEffectivelyEmptyMatrixValue(getCustomVal(row, colName))),
  );
  return { emptyBuiltin, emptyCustom };
}
