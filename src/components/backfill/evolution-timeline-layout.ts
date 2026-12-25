import { minYear, maxYear } from "@/shared/backfill-range";
export const TIMELINE_MIN_YEAR = minYear;
export const TIMELINE_MAX_YEAR = maxYear();
export const TIMELINE_YEARS = Array.from(
  { length: TIMELINE_MAX_YEAR - TIMELINE_MIN_YEAR + 1 },
  (_, i) => TIMELINE_MIN_YEAR + i,
);
export const TIMELINE_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
export const TIMELINE_CITATION_TICKS = [0, 10, 50, 200, 1000] as const;
export const TIMELINE_MAX_LOG_CITATIONS = 2500;

export const TIMELINE_MAX_NODES_PER_BUCKET = 48;
export const TIMELINE_MAX_TOTAL_NODES = 340;

export const TIMELINE_SVG_W = 1040;
export const TIMELINE_SVG_H = 386;
export const TIMELINE_PAD_LEFT = 58;
export const TIMELINE_PAD_RIGHT = 38;
export const TIMELINE_PAD_TOP = 64;
export const TIMELINE_PAD_BOTTOM = 38;
export const TIMELINE_PLOT_W = TIMELINE_SVG_W - TIMELINE_PAD_LEFT - TIMELINE_PAD_RIGHT;
export const TIMELINE_PLOT_H = TIMELINE_SVG_H - TIMELINE_PAD_TOP - TIMELINE_PAD_BOTTOM;

export type TimelineOverviewColumnStat = {
  key: number;
  total: number;
  shown?: number;
  overflow?: number;
};

export type TimelineOverviewPrecomputedNode<T> = {
  item: T;
  x: number;
  y: number;
  r: number;
  year: number;
  month: number;
  priority: number;
  hasFollowedAuthor: boolean;
};

export type ParsedTimelinePayload<T> = {
  mode: "overview" | "legacy";
  items: T[];
  totalItems: number | null;
  directionCounts: Record<string, number> | null;
  columnStats: TimelineOverviewColumnStat[] | null;
  axisMode?: TimelineAxisMode;
  nodes?: Array<TimelineOverviewPrecomputedNode<T>>;
};

function parseDirectionCounts(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  let validCount = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[k] = v;
      validCount += 1;
    }
  }
  return validCount > 0 || Object.keys(raw).length === 0 ? out : null;
}

function parseColumnStats(raw: unknown): TimelineOverviewColumnStat[] | null {
  if (!Array.isArray(raw)) return null;
  const stats: TimelineOverviewColumnStat[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const key =
      typeof rec.key === "number"
        ? rec.key
        : typeof rec.year === "number"
          ? rec.year
          : typeof rec.month === "number"
            ? rec.month
            : null;
    const total = typeof rec.total === "number" ? rec.total : null;
    if (key === null || total === null || !Number.isFinite(total) || total < 0)
      continue;
    const shown =
      typeof rec.shown === "number" && Number.isFinite(rec.shown)
        ? rec.shown
        : undefined;
    const overflow =
      typeof rec.overflow === "number" && Number.isFinite(rec.overflow)
        ? rec.overflow
        : undefined;
    stats.push({ key, total, shown, overflow });
  }
  return stats.length > 0 ? stats : null;
}

function parseAxisMode(raw: unknown): TimelineAxisMode | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (
    rec.kind === "multi_year" &&
    Array.isArray(rec.years) &&
    rec.years.every((y) => typeof y === "number" && Number.isFinite(y))
  ) {
    return { kind: "multi_year", years: rec.years as number[] };
  }
  if (
    rec.kind === "single_year" &&
    typeof rec.year === "number" &&
    Number.isFinite(rec.year) &&
    Array.isArray(rec.months) &&
    rec.months.every((m) => typeof m === "number" && Number.isFinite(m))
  ) {
    return {
      kind: "single_year",
      year: rec.year,
      months: rec.months as number[],
    };
  }
  return undefined;
}

type PrecomputedNodeMeta = Omit<TimelineOverviewPrecomputedNode<unknown>, "item">;

function unwrapTimelineEntry(entry: unknown): {
  rawItem: unknown;
  nodeMeta: PrecomputedNodeMeta | null;
} {
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    if (rec.item && typeof rec.item === "object" && !Array.isArray(rec.item)) {
      const hasCoords =
        typeof rec.x === "number" &&
        Number.isFinite(rec.x) &&
        typeof rec.y === "number" &&
        Number.isFinite(rec.y) &&
        typeof rec.r === "number" &&
        Number.isFinite(rec.r) &&
        typeof rec.year === "number" &&
        Number.isFinite(rec.year) &&
        typeof rec.month === "number" &&
        Number.isFinite(rec.month);
      return {
        rawItem: rec.item,
        nodeMeta: hasCoords
          ? {
              x: rec.x as number,
              y: rec.y as number,
              r: rec.r as number,
              year: rec.year as number,
              month: rec.month as number,
              priority:
                typeof rec.priority === "number" && Number.isFinite(rec.priority)
                  ? rec.priority
                  : 0,
              hasFollowedAuthor: Boolean(rec.hasFollowedAuthor),
            }
          : null,
      };
    }
  }
  return { rawItem: entry, nodeMeta: null };
}

export function parseBackfillTimelinePayload<T>(
  raw: unknown,
  parseItem: (item: unknown) => T,
): ParsedTimelinePayload<T> {
  if (Array.isArray(raw)) {
    return {
      mode: "legacy",
      items: raw.map((entry) => parseItem(unwrapTimelineEntry(entry).rawItem)),
      totalItems: null,
      directionCounts: null,
      columnStats: null,
    };
  }
  if (!raw || typeof raw !== "object") {
    throw new Error("时间线响应格式无效");
  }
  const obj = raw as Record<string, unknown>;
  const overviewObj =
    obj.overview && typeof obj.overview === "object" && !Array.isArray(obj.overview)
      ? (obj.overview as Record<string, unknown>)
      : null;
  const source = overviewObj ?? obj;
  const rawItems = Array.isArray(source.items)
    ? source.items
    : Array.isArray(source.nodes)
      ? source.nodes
      : Array.isArray(obj.items)
        ? obj.items
        : null;
  if (!rawItems) {
    throw new Error("时间线响应缺少 items 字段");
  }

  const items: T[] = [];
  const precomputedNodes: Array<TimelineOverviewPrecomputedNode<T>> = [];
  for (const entry of rawItems) {
    const { rawItem, nodeMeta } = unwrapTimelineEntry(entry);
    const parsedItem = parseItem(rawItem);
    items.push(parsedItem);
    if (nodeMeta) {
      precomputedNodes.push({ item: parsedItem, ...nodeMeta });
    }
  }

  const directionCounts = parseDirectionCounts(source.directionCounts);
  const columnStats = parseColumnStats(source.columnStats);
  const axisMode = parseAxisMode(source.axisMode);
  const explicitTotal =
    typeof source.totalItems === "number" && Number.isFinite(source.totalItems)
      ? source.totalItems
      : typeof source.total === "number" && Number.isFinite(source.total)
        ? source.total
        : typeof source.totalCount === "number" && Number.isFinite(source.totalCount)
          ? source.totalCount
          : null;
  const totalItems =
    explicitTotal !== null
      ? explicitTotal
      : columnStats
        ? columnStats.reduce((sum, stat) => sum + stat.total, 0)
        : null;
  const isOverview =
    Boolean(overviewObj) ||
    obj.mode === "overview" ||
    source.mode === "overview" ||
    Boolean(axisMode) ||
    precomputedNodes.length > 0 ||
    totalItems !== null ||
    directionCounts !== null ||
    columnStats !== null;

  return {
    mode: isOverview ? "overview" : "legacy",
    items,
    totalItems,
    directionCounts,
    columnStats,
    ...(axisMode ? { axisMode } : {}),
    ...(precomputedNodes.length === items.length && items.length > 0
      ? { nodes: precomputedNodes }
      : {}),
  };
}

export type TimelineAxisMode =
  | { kind: "multi_year"; years: number[] }
  | { kind: "single_year"; year: number; months: number[] };

export type TimelineInputItem = {
  id: string;
  publicationDate?: string | null;
  publishedAt?: string | null;
  citationCount?: number | null;
  entryScore?: number | null;
  aiScore?: number | null;
  triageStatus?: string;
  classic?: boolean;
  matchedDirectionIds: string[];
};

export type TimelineColumnStat = {
  key: number;
  label: string;
  x: number;
  total: number;
  shown: number;
  overflow: number;
  compactCount: string;
};

export type TimelinePlottedNode<T extends TimelineInputItem> = {
  item: T;
  x: number;
  y: number;
  r: number;
  directionIds: string[];
  primaryDirectionId: string | null;
  year: number;
  month: number;
  citations: number;
  priority: number;
  hasFollowedAuthor: boolean;
  isSaved: boolean;
};

export function hashUnit(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export function formatCompactCount(count: number): string {
  if (count >= 1000) {
    return `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k`;
  }
  return String(count);
}

export function resolveTimelineAxisMode(
  yearFilter?: string,
  yearRange?: [number, number],
): TimelineAxisMode {
  const currentMaxYear = maxYear();
  if (yearRange && Number.isInteger(yearRange[0]) && yearRange[0] === yearRange[1]) {
    return {
      kind: "single_year",
      year: yearRange[0],
      months: TIMELINE_MONTHS,
    };
  }
  if (yearFilter && /^\d{4}$/.test(yearFilter.trim())) {
    const parsed = Number.parseInt(yearFilter.trim(), 10);
    if (parsed >= minYear && parsed <= currentMaxYear) {
      return {
        kind: "single_year",
        year: parsed,
        months: TIMELINE_MONTHS,
      };
    }
  }
  if (
    yearFilter !== "all" &&
    yearRange &&
    Number.isInteger(yearRange[0]) &&
    Number.isInteger(yearRange[1]) &&
    yearRange[0] < yearRange[1]
  ) {
    const from = Math.max(minYear, Math.min(currentMaxYear, yearRange[0]));
    const to = Math.max(from, Math.min(currentMaxYear, yearRange[1]));
    return {
      kind: "multi_year",
      years: Array.from({ length: to - from + 1 }, (_, i) => from + i),
    };
  }
  return {
    kind: "multi_year",
    years: Array.from({ length: currentMaxYear - minYear + 1 }, (_, i) => minYear + i),
  };
}

export function parseTimelineDate(item: {
  id: string;
  publicationDate?: string | null;
  publishedAt?: string | null;
}): { year: number; month: number; monthFrac: number; hasExplicitMonth: boolean } {
  const raw = item.publicationDate ?? item.publishedAt ?? "";
  const m = raw.match(/^(\d{4})(?:-(\d{2}))?/);
  if (!m) {
    const fallbackMonth = Math.min(
      12,
      Math.max(1, Math.floor(hashUnit(`${item.id}:m`) * 12) + 1),
    );
    return {
      year: maxYear(),
      month: fallbackMonth,
      monthFrac: (fallbackMonth - 0.5) / 12,
      hasExplicitMonth: false,
    };
  }
  const parsedYear = Number.parseInt(m[1]!, 10);
  const clampedYear = Math.max(TIMELINE_MIN_YEAR, Math.min(maxYear(), parsedYear));
  const parsedMonth = m[2] ? Number.parseInt(m[2], 10) : null;
  if (parsedMonth && parsedMonth >= 1 && parsedMonth <= 12) {
    return {
      year: clampedYear,
      month: parsedMonth,
      monthFrac: (parsedMonth - 0.5) / 12,
      hasExplicitMonth: true,
    };
  }
  const fallbackMonth = Math.min(
    12,
    Math.max(1, Math.floor(hashUnit(`${item.id}:m`) * 12) + 1),
  );
  return {
    year: clampedYear,
    month: fallbackMonth,
    monthFrac: (fallbackMonth - 0.5) / 12,
    hasExplicitMonth: false,
  };
}

export function columnIndexToX(index: number, totalColumns: number): number {
  if (totalColumns <= 1) {
    return TIMELINE_PAD_LEFT + TIMELINE_PLOT_W / 2;
  }
  const ratio = index / (totalColumns - 1);
  return TIMELINE_PAD_LEFT + Math.max(0, Math.min(1, ratio)) * TIMELINE_PLOT_W;
}

export function citationsToTimelineY(citations: number): number {
  const clamped = Math.max(0, Math.min(TIMELINE_MAX_LOG_CITATIONS, citations));
  const norm = Math.log10(clamped + 1) / Math.log10(TIMELINE_MAX_LOG_CITATIONS + 1);
  return TIMELINE_PAD_TOP + (1 - norm) * TIMELINE_PLOT_H;
}

export function computeTimelineNodeRadius(item: TimelineInputItem): number {
  const score = item.entryScore ?? item.aiScore ?? 60;
  const cites = item.citationCount ?? 0;
  const scoreBonus = Math.max(0, Math.min(1, (score - 40) / 60)) * 1.9;
  const citeBonus = (Math.log10(Math.min(cites, 2000) + 1) / Math.log10(2001)) * 2.9;
  return Number((3.6 + scoreBonus + citeBonus).toFixed(2));
}

function computePriority(item: TimelineInputItem, hasFollowedAuthor: boolean): number {
  const score = item.entryScore ?? item.aiScore ?? 50;
  const cites = item.citationCount ?? 0;
  const citeWeight = Math.log10(Math.min(cites, 5000) + 1) * 18;
  const followedBonus = hasFollowedAuthor ? 28 : 0;
  const savedBonus = item.triageStatus === "saved" ? 16 : 0;
  const classicBonus = item.classic ? 12 : 0;
  return score + citeWeight + followedBonus + savedBonus + classicBonus;
}

export function buildEvolutionTimelineLayout<T extends TimelineInputItem>({
  items,
  axisMode,
  isFollowed,
}: {
  items: T[];
  axisMode: TimelineAxisMode;
  isFollowed: (item: T) => boolean;
}): {
  plottedNodes: Array<TimelinePlottedNode<T>>;
  columnStats: TimelineColumnStat[];
  columnStep: number;
} {
  const keys = axisMode.kind === "single_year" ? axisMode.months : axisMode.years;
  const keyToIndex = new Map<number, number>();
  keys.forEach((k, idx) => keyToIndex.set(k, idx));
  const columnStep =
    keys.length > 1 ? TIMELINE_PLOT_W / (keys.length - 1) : TIMELINE_PLOT_W;

  type BucketEntry = {
    item: T;
    year: number;
    month: number;
    monthFrac: number;
    citations: number;
    hasFollowedAuthor: boolean;
    priority: number;
  };

  const byBucket = new Map<number, BucketEntry[]>();
  for (const item of items) {
    const parsed = parseTimelineDate(item);
    const bucketKey = axisMode.kind === "single_year" ? parsed.month : parsed.year;
    if (!keyToIndex.has(bucketKey)) continue;
    const citations = item.citationCount ?? 0;
    const hasFollowedAuthor = isFollowed(item);
    const priority = computePriority(item, hasFollowedAuthor);
    const entry: BucketEntry = {
      item,
      year: parsed.year,
      month: parsed.month,
      monthFrac: parsed.monthFrac,
      citations,
      hasFollowedAuthor,
      priority,
    };
    const list = byBucket.get(bucketKey);
    if (list) list.push(entry);
    else byBucket.set(bucketKey, [entry]);
  }

  const keptByBucket = new Map<number, BucketEntry[]>();
  let totalKept = 0;
  for (const [key, list] of byBucket.entries()) {
    list.sort((a, b) => b.priority - a.priority);
    const kept = list.slice(0, TIMELINE_MAX_NODES_PER_BUCKET);
    keptByBucket.set(key, kept);
    totalKept += kept.length;
  }

  if (totalKept > TIMELINE_MAX_TOTAL_NODES) {
    const bucketsDesc = [...keptByBucket.entries()].sort(
      (a, b) => b[1].length - a[1].length,
    );
    let excess = totalKept - TIMELINE_MAX_TOTAL_NODES;
    while (excess > 0) {
      let trimmedAny = false;
      for (const [k, list] of bucketsDesc) {
        if (excess <= 0) break;
        if (list.length > 10) {
          list.pop();
          keptByBucket.set(k, list);
          excess -= 1;
          trimmedAny = true;
        }
      }
      if (!trimmedAny) break;
    }
  }

  const columnStats: TimelineColumnStat[] = keys.map((key, idx) => {
    const total = byBucket.get(key)?.length ?? 0;
    const shown = keptByBucket.get(key)?.length ?? 0;
    return {
      key,
      label: axisMode.kind === "single_year" ? `${key}月` : String(key),
      x: columnIndexToX(idx, keys.length),
      total,
      shown,
      overflow: Math.max(0, total - shown),
      compactCount: formatCompactCount(total),
    };
  });

  const nodes: Array<TimelinePlottedNode<T>> = [];
  const maxColHalfW = Math.min(26, columnStep * 0.34);

  for (const [bucketKey, list] of keptByBucket.entries()) {
    const idx = keyToIndex.get(bucketKey)!;
    const colCenterX = columnIndexToX(idx, keys.length);
    const placed: Array<{ x: number; y: number; r: number }> = [];

    for (const entry of list) {
      const { item, year, month, monthFrac, citations, hasFollowedAuthor, priority } =
        entry;
      const r = computeTimelineNodeRadius(item);
      const jitterFrac =
        axisMode.kind === "single_year"
          ? hashUnit(`${item.id}:sx`) - 0.5
          : monthFrac - 0.5;
      const baseX = colCenterX + jitterFrac * (maxColHalfW * 1.1);
      const baseY = citationsToTimelineY(citations);

      let bestX = baseX;
      let bestY = baseY;

      for (let attempt = 0; attempt < 26; attempt += 1) {
        const angle = attempt * 2.3999632 + hashUnit(`${item.id}:ang`) * Math.PI * 2;
        const dist = attempt === 0 ? 0 : Math.sqrt(attempt) * (r * 0.95 + 1.6);
        const dx = Math.max(
          -maxColHalfW,
          Math.min(maxColHalfW, Math.cos(angle) * dist),
        );
        const dy = Math.sin(angle) * dist * 0.78;
        const candX = Math.max(
          TIMELINE_PAD_LEFT + r + 2,
          Math.min(TIMELINE_SVG_W - TIMELINE_PAD_RIGHT - r - 2, baseX + dx),
        );
        const candY = Math.max(
          TIMELINE_PAD_TOP + r + 2,
          Math.min(TIMELINE_SVG_H - TIMELINE_PAD_BOTTOM - r - 2, baseY + dy),
        );

        let collides = false;
        for (const prev of placed) {
          const minD = prev.r + r + 1.4;
          const ddx = candX - prev.x;
          const ddy = candY - prev.y;
          if (ddx * ddx + ddy * ddy < minD * minD) {
            collides = true;
            break;
          }
        }
        bestX = candX;
        bestY = candY;
        if (!collides) break;
      }

      placed.push({ x: bestX, y: bestY, r });

      nodes.push({
        item,
        x: Number(bestX.toFixed(1)),
        y: Number(bestY.toFixed(1)),
        r,
        directionIds: item.matchedDirectionIds,
        primaryDirectionId: item.matchedDirectionIds[0] ?? null,
        year,
        month,
        citations,
        priority,
        hasFollowedAuthor,
        isSaved: item.triageStatus === "saved",
      });
    }
  }

  nodes.sort((a, b) => a.priority - b.priority);

  return { plottedNodes: nodes, columnStats, columnStep };
}
