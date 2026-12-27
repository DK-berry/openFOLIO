import type { z } from "zod";
import type { Locale } from "@/i18n/core/locale";
import {
  CategorySchema,
  ConferenceDeadlineItemSchema,
  DeadlineListSchema,
  MilestoneSchema,
  ReleaseListSchema,
  ReleaseWatchSchema,
  SyncResultSchema,
} from "@/server/deadlines/schemas";

export {
  CategorySchema,
  ConferenceDeadlineItemSchema,
  DeadlineListSchema,
  MilestoneSchema,
  ReleaseListSchema,
  ReleaseWatchSchema,
  SyncResultSchema,
};

export type ConferenceDeadlineItem = z.infer<
  typeof ConferenceDeadlineItemSchema
>;
export type DeadlineList = z.infer<typeof DeadlineListSchema>;
export type DeadlineMilestone = z.infer<typeof MilestoneSchema>;
export type DeadlineReleaseWatch = z.infer<typeof ReleaseWatchSchema>;
export type ReleaseErrorStage = NonNullable<DeadlineReleaseWatch["errorStage"]>;
export type DeadlineCategory = z.infer<typeof CategorySchema>;
export type DeadlineSyncResult = z.infer<typeof SyncResultSchema>;
export type ReleaseListResult = z.infer<typeof ReleaseListSchema>;

export type DeadlineScope = "tracked" | "all";
export type DeadlineStageFilter =
  | "all"
  | "upcoming"
  | "awaiting_public_list"
  | "synced";
export type DeadlineRankFilter = "all" | "A" | "B" | "priority";
export type DeadlineCategoryFilter = "all" | DeadlineCategory;

export type DeadlineFilters = {
  scope: DeadlineScope;
  stage: DeadlineStageFilter;
  rank: DeadlineRankFilter;
  category: DeadlineCategoryFilter;
  query: string;
};

const DAY_MS = 86_400_000;

const SHANGHAI_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const SHANGHAI_DATETIME_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export const MILESTONE_LABELS: Record<DeadlineMilestone["type"], string> = {
  abstract: "摘要截稿",
  submission: "正文截稿",
  review_release: "审稿发布",
  rebuttal: "Rebuttal",
  notification: "放榜通知",
  camera_ready: "终稿提交",
  conference: "会议召开",
};

const MILESTONE_LABELS_EN: Record<DeadlineMilestone["type"], string> = {
  abstract: "Abstract",
  submission: "Submission",
  review_release: "Reviews",
  rebuttal: "Rebuttal",
  notification: "Notification",
  camera_ready: "Camera-ready",
  conference: "Conference",
};

export const CATEGORY_LABELS: Record<DeadlineCategory, string> = {
  AI: "人工智能",
  DM: "数据挖掘",
  NLP: "自然语言",
  HCI: "人机交互",
  Other: "其他",
  CV: "计算机视觉",
  Systems: "系统方向",
};

const CATEGORY_LABELS_EN: Record<DeadlineCategory, string> = {
  AI: "AI",
  DM: "Data Mining",
  NLP: "NLP",
  HCI: "HCI",
  Other: "Other",
  CV: "Computer Vision",
  Systems: "Systems",
};

export const RELEASE_ERROR_STAGE_LABELS: Record<ReleaseErrorStage, string> = {
  index: "索引拉取",
  primary: "主源查询",
  fallback: "备源查询",
  parse: "数据解析",
  score: "相关性评分",
  import: "入库写入",
};

const RELEASE_ERROR_STAGE_LABELS_EN: Record<ReleaseErrorStage, string> = {
  index: "Index fetch",
  primary: "Primary source",
  fallback: "Fallback source",
  parse: "Parsing",
  score: "Scoring",
  import: "Import",
};

export function formatCategoryLabel(
  cat: DeadlineCategory,
  locale: Locale = "zh-CN",
): string {
  return locale === "en-US" ? CATEGORY_LABELS_EN[cat] : CATEGORY_LABELS[cat];
}

export function formatReleaseErrorStage(
  stage?: ReleaseErrorStage | null,
  locale: Locale = "zh-CN",
): string | null {
  if (!stage) return null;
  return locale === "en-US"
    ? RELEASE_ERROR_STAGE_LABELS_EN[stage]
    : RELEASE_ERROR_STAGE_LABELS[stage];
}

export function formatDeferredCountText(
  deferredCount?: number | null,
  locale: Locale = "zh-CN",
): string | null {
  if (typeof deferredCount !== "number" || deferredCount <= 0) return null;
  return locale === "en-US"
    ? `${deferredCount} more high-relevance queued for next pass`
    : `另有 ${deferredCount} 篇高相关待下轮自动推送`;
}

export function formatMilestoneLabel(
  type: DeadlineMilestone["type"],
  locale: Locale = "zh-CN",
): string {
  return locale === "en-US"
    ? MILESTONE_LABELS_EN[type]
    : MILESTONE_LABELS[type];
}

export function formatBeijingDate(
  dateIso: string,
  milestoneType?: DeadlineMilestone["type"],
): string {
  if (
    milestoneType === "conference" &&
    /^\d{4}-\d{2}-\d{2}T00:00:00/.test(dateIso)
  ) {
    return dateIso.slice(0, 10);
  }
  const ts = Date.parse(dateIso);
  if (Number.isNaN(ts)) return dateIso.slice(0, 10);
  return SHANGHAI_DATE_FMT.format(new Date(ts));
}

export function formatBeijingDateTime(
  dateIso: string,
  milestoneType?: DeadlineMilestone["type"],
  locale: Locale = "zh-CN",
): string {
  const en = locale === "en-US";
  if (
    milestoneType === "conference" &&
    /^\d{4}-\d{2}-\d{2}T00:00:00/.test(dateIso)
  ) {
    return en
      ? `${dateIso.slice(0, 10)} (first day)`
      : `${dateIso.slice(0, 10)}（会期首日）`;
  }
  const ts = Date.parse(dateIso);
  if (Number.isNaN(ts)) return dateIso;
  const formatted = SHANGHAI_DATETIME_FMT.format(new Date(ts)).replace(
    ", ",
    " ",
  );
  return en ? `${formatted} Beijing time (UTC+8)` : `北京时间 ${formatted}`;
}

export type TimelineNode = {
  key: string;
  type: DeadlineMilestone["type"];
  label: string;
  beijingDate: string;
  tooltip: string;
  state: "past" | "next" | "future";
};

export function buildTimelineNodes(
  milestones: readonly DeadlineMilestone[],
  now = Date.now(),
  locale: Locale = "zh-CN",
): TimelineNode[] {
  if (milestones.length === 0) return [];
  const en = locale === "en-US";

  const sorted = [...milestones].sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso),
  );
  const nextMilestone =
    sorted.find((m) => Date.parse(m.dateIso) >= now) ?? null;

  const byType = new Map<DeadlineMilestone["type"], DeadlineMilestone>();
  for (const m of sorted) {
    const existing = byType.get(m.type);
    if (!existing) {
      byType.set(m.type, m);
      continue;
    }
    const existingUpcoming = Date.parse(existing.dateIso) >= now;
    const currentUpcoming = Date.parse(m.dateIso) >= now;
    if (!existingUpcoming && currentUpcoming) {
      byType.set(m.type, m);
    } else if (!existingUpcoming && !currentUpcoming) {
      byType.set(m.type, m);
    }
  }

  let selected = Array.from(byType.values()).sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso),
  );

  if (selected.length > 6) {
    selected = selected.filter(
      (m) => m.type !== "camera_ready" || m === nextMilestone,
    );
  }

  return selected.map((m, idx) => {
    const ts = Date.parse(m.dateIso);
    const isNext =
      nextMilestone !== null &&
      m.type === nextMilestone.type &&
      m.dateIso === nextMilestone.dateIso;
    const state: TimelineNode["state"] = isNext
      ? "next"
      : ts < now
        ? "past"
        : "future";
    const label = formatMilestoneLabel(m.type, locale);
    const beijingDate = formatBeijingDate(m.dateIso, m.type);
    const tooltipParts = [
      en
        ? `${label}: ${formatBeijingDateTime(m.dateIso, m.type, locale)}`
        : `${label}：${formatBeijingDateTime(m.dateIso, m.type, locale)}`,
      m.rawDate
        ? `${en ? "Original: " : "原始："}${m.rawDate} ${m.timezone}`.trim()
        : null,
      m.comment ? m.comment : null,
    ].filter(Boolean);
    return {
      key: `${m.type}-${m.dateIso}-${idx}`,
      type: m.type,
      label,
      beijingDate,
      tooltip: tooltipParts.join(" · "),
      state,
    };
  });
}

export function hasUpcomingSubmission(
  item: Pick<ConferenceDeadlineItem, "milestones">,
  now = Date.now(),
): boolean {
  return item.milestones.some(
    (m) =>
      (m.type === "abstract" || m.type === "submission") &&
      Date.parse(m.dateIso) >= now,
  );
}

export function latestPassedNotification(
  item: Pick<ConferenceDeadlineItem, "milestones">,
  now = Date.now(),
): { milestone: DeadlineMilestone; daysAgo: number } | null {
  const passed = item.milestones
    .filter((m) => m.type === "notification" && Date.parse(m.dateIso) <= now)
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso));
  const latest = passed[0];
  if (!latest) return null;
  const daysAgo = Math.max(
    0,
    Math.floor((now - Date.parse(latest.dateIso)) / DAY_MS),
  );
  return { milestone: latest, daysAgo };
}

export function formatCountdownBadge(
  item: ConferenceDeadlineItem,
  now = Date.now(),
  locale: Locale = "zh-CN",
): {
  text: string;
  tone: "imminent" | "upcoming" | "awaiting" | "muted";
} {
  const en = locale === "en-US";
  const passedNotif = latestPassedNotification(item, now);

  if (
    item.releaseWatch.status === "awaiting_public_list" &&
    passedNotif !== null
  ) {
    return {
      text:
        passedNotif.daysAgo === 0
          ? en
            ? "Decisions today"
            : "今日放榜"
          : en
            ? `Decisions ${passedNotif.daysAgo}d ago`
            : `放榜已过 ${passedNotif.daysAgo} 天`,
      tone: "awaiting",
    };
  }

  const nextSubmission = item.milestones
    .filter(
      (m) =>
        (m.type === "abstract" || m.type === "submission") &&
        Date.parse(m.dateIso) >= now,
    )
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso))[0];

  if (nextSubmission) {
    const days = Math.max(
      0,
      Math.ceil((Date.parse(nextSubmission.dateIso) - now) / DAY_MS),
    );
    const label = formatMilestoneLabel(nextSubmission.type, locale);
    const countdown =
      days === 0
        ? en
          ? "Due today"
          : "今日截止"
        : en
          ? `in ${days}d`
          : `还有 ${days} 天`;
    return {
      text: `${label} · ${countdown}`,
      tone: days <= 14 ? "imminent" : "upcoming",
    };
  }

  if (passedNotif !== null && passedNotif.daysAgo <= 30) {
    return {
      text:
        passedNotif.daysAgo === 0
          ? en
            ? "Decisions today"
            : "今日放榜"
          : en
            ? `Decisions ${passedNotif.daysAgo}d ago`
            : `放榜已过 ${passedNotif.daysAgo} 天`,
      tone: item.releaseWatch.status === "synced" ? "muted" : "awaiting",
    };
  }

  if (item.nextMilestone) {
    const days = Math.max(
      0,
      Math.ceil((Date.parse(item.nextMilestone.dateIso) - now) / DAY_MS),
    );
    const label = formatMilestoneLabel(item.nextMilestone.type, locale);
    const countdown =
      days === 0
        ? en
          ? "Today"
          : "就是今天"
        : en
          ? `in ${days}d`
          : `还有 ${days} 天`;
    return {
      text: `${label} · ${countdown}`,
      tone: days <= 14 ? "imminent" : "upcoming",
    };
  }

  if (item.milestones.length === 0) {
    return { text: en ? "Dates TBA" : "日期待公布", tone: "muted" };
  }
  return { text: en ? "Edition ended" : "本届已结束", tone: "muted" };
}

export function formatRankBadge(
  item: Pick<ConferenceDeadlineItem, "ccfRank" | "domainCore" | "ccfNote">,
  locale: Locale = "zh-CN",
): {
  label: string;
  tone: "ccf-a" | "ccf-b" | "priority" | "neutral";
  title: string | null;
} | null {
  const en = locale === "en-US";
  if (item.domainCore) {
    return {
      label: en ? "Priority" : "优先来源",
      tone: "priority",
      title: item.ccfNote ?? (en ? "Priority venue" : "用户优先来源"),
    };
  }
  if (item.ccfRank === "A") {
    return {
      label: "CCF A",
      tone: "ccf-a",
      title: item.ccfNote ?? (en ? "CCF 7th Edition (2026-03)" : "CCF 第七版（2026-03）"),
    };
  }
  if (item.ccfRank === "B") {
    return {
      label: "CCF B",
      tone: "ccf-b",
      title: item.ccfNote ?? (en ? "CCF 7th Edition (2026-03)" : "CCF 第七版（2026-03）"),
    };
  }
  if (item.ccfRank === "C") {
    return {
      label: "CCF C",
      tone: "neutral",
      title: item.ccfNote,
    };
  }
  return null;
}

export function formatReleaseNoteText(
  raw?: string | null,
  locale: Locale = "zh-CN",
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const en = locale === "en-US";
  return trimmed
    .replace(
      /\s*·?\s*openreview_challenge_fallback_papercopilot/gi,
      en
        ? " · OpenReview rate-limited; fell back to public mirror"
        : " · OpenReview 限流已自动回退公开镜像复核",
    )
    .replace(/^\s*·\s*/, "")
    .trim();
}

export function formatReleaseWatchStatus(
  item: ConferenceDeadlineItem,
  now = Date.now(),
  locale: Locale = "zh-CN",
): {
  label: string;
  tone: "upcoming" | "awaiting" | "syncing" | "synced" | "error";
  note: string | null;
  rawNote: string | null;
  linkToTriage: boolean;
  errorStageLabel: string | null;
  deferredHint: string | null;
} {
  const en = locale === "en-US";
  const watch = item.releaseWatch;
  const readableNote = formatReleaseNoteText(watch.note, locale);
  const deferredHint = formatDeferredCountText(watch.deferredCount, locale);

  if (watch.status === "awaiting_public_list") {
    return {
      label: en ? "Awaiting public list" : "等待公开录用名单",
      tone: "awaiting",
      note:
        readableNote ??
        (en
          ? "Notification date passed; accepted list not yet public — rechecking daily"
          : "放榜日已过，公开录用名单尚未发布，系统将每日自动复查"),
      rawNote: watch.note,
      linkToTriage: false,
      errorStageLabel: null,
      deferredHint,
    };
  }

  if (watch.status === "synced") {
    const imported = watch.importedCount;
    const matched = watch.matchedCount;
    const label =
      imported > 0
        ? en
          ? `Synced ${imported} to Triage`
          : `已严筛同步 ${imported} 篇进待审阅`
        : matched > 0
          ? en
            ? `Matched ${matched} to Triage`
            : `已严筛匹配 ${matched} 篇进待审阅`
          : en
            ? "Release verified"
            : "已完成放榜核验";
    const summaryParts = [
      watch.acceptedTotal > 0
        ? en
          ? `${watch.acceptedTotal.toLocaleString("en-US")} accepted publicly`
          : `公开录用 ${watch.acceptedTotal.toLocaleString("en-US")} 篇`
        : null,
      readableNote,
    ].filter(Boolean);
    return {
      label,
      tone: "synced",
      note: summaryParts.length > 0 ? summaryParts.join(" · ") : null,
      rawNote: watch.note,
      linkToTriage: imported > 0 || matched > 0,
      errorStageLabel: null,
      deferredHint,
    };
  }

  if (watch.status === "syncing") {
    return {
      label: en ? "Checking release…" : "放榜核验中…",
      tone: "syncing",
      note:
        readableNote ??
        (en
          ? "Checking public accepted list and screening against your interests"
          : "正在检查公开录用名单并按研究方向严筛"),
      rawNote: watch.note,
      linkToTriage: false,
      errorStageLabel: null,
      deferredHint,
    };
  }

  if (watch.status === "error") {
    return {
      label: en ? "Probe error (retryable)" : "探测异常（可重试）",
      tone: "error",
      note:
        readableNote ??
        (en
          ? "Public source temporarily unavailable; click Check releases to retry"
          : "公开数据源暂不可用，可点击检查放榜重试"),
      rawNote: watch.note,
      linkToTriage: false,
      errorStageLabel: formatReleaseErrorStage(watch.errorStage, locale),
      deferredHint,
    };
  }

  const nextNotif = item.milestones.find(
    (m) => m.type === "notification" && Date.parse(m.dateIso) >= now,
  );
  const passedNotif = latestPassedNotification(item, now);
  const fallbackNote = passedNotif
    ? en
      ? `Notification ${formatBeijingDate(passedNotif.milestone.dateIso)} (Beijing time, UTC+8) · Click Check releases`
      : `放榜日期 ${formatBeijingDate(passedNotif.milestone.dateIso)}（北京时间）· 可点击检查放榜`
    : nextNotif
      ? en
        ? `Expected notification ${formatBeijingDate(nextNotif.dateIso)} (Beijing time, UTC+8)`
        : `预计 ${formatBeijingDate(nextNotif.dateIso)} 放榜（北京时间）`
      : null;

  return {
    label: en ? "Pending release" : "待放榜",
    tone: "upcoming",
    note: readableNote ?? fallbackNote,
    rawNote: watch.note,
    linkToTriage: false,
    errorStageLabel: null,
    deferredHint,
  };
}

function sortPriority(
  item: ConferenceDeadlineItem,
  now: number,
): [number, number] {
  const status = item.releaseWatch.status;
  const passedNotif = latestPassedNotification(item, now);

  if (status === "awaiting_public_list") {
    return [0, passedNotif ? passedNotif.daysAgo : 999];
  }

  if (status === "synced" && passedNotif && passedNotif.daysAgo <= 60) {
    return [1, passedNotif.daysAgo];
  }

  if (passedNotif && passedNotif.daysAgo <= 21) {
    return [1, passedNotif.daysAgo + 100];
  }

  const nextSub = item.milestones
    .filter(
      (m) =>
        (m.type === "abstract" || m.type === "submission") &&
        Date.parse(m.dateIso) >= now,
    )
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso))[0];
  if (nextSub) {
    return [2, Date.parse(nextSub.dateIso)];
  }

  if (item.nextMilestone) {
    return [3, Date.parse(item.nextMilestone.dateIso)];
  }

  if (item.milestones.length === 0) {
    return [4, -item.year];
  }

  const latestTs = Date.parse(
    item.milestones[item.milestones.length - 1]?.dateIso ??
      "1970-01-01T00:00:00Z",
  );
  return [5, -latestTs];
}

export function sortDeadlines(
  items: readonly ConferenceDeadlineItem[],
  now = Date.now(),
): ConferenceDeadlineItem[] {
  return [...items].sort((a, b) => {
    const [tierA, keyA] = sortPriority(a, now);
    const [tierB, keyB] = sortPriority(b, now);
    if (tierA !== tierB) return tierA - tierB;
    if (keyA !== keyB) return keyA - keyB;
    return a.id.localeCompare(b.id);
  });
}

export function filterDeadlines(
  items: readonly ConferenceDeadlineItem[],
  filters: DeadlineFilters,
  now = Date.now(),
): ConferenceDeadlineItem[] {
  const q = filters.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.scope === "tracked" && !item.isTracked) return false;

    if (filters.stage === "upcoming" && !hasUpcomingSubmission(item, now)) {
      return false;
    }
    if (
      filters.stage === "awaiting_public_list" &&
      item.releaseWatch.status !== "awaiting_public_list"
    ) {
      return false;
    }
    if (filters.stage === "synced" && item.releaseWatch.status !== "synced") {
      return false;
    }

    if (filters.rank === "priority" && !item.domainCore) return false;
    if (
      (filters.rank === "A" || filters.rank === "B") &&
      (item.domainCore || item.ccfRank !== filters.rank)
    ) {
      return false;
    }

    if (filters.category !== "all" && item.category !== filters.category) {
      return false;
    }

    if (q) {
      const haystack = [
        item.title,
        `${item.title} ${item.year}`,
        item.fullName,
        item.place ?? "",
        item.category,
        CATEGORY_LABELS[item.category],
        CATEGORY_LABELS_EN[item.category],
        item.ccfNote ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

export function summarizeDeadlines(
  items: readonly ConferenceDeadlineItem[],
  scope: DeadlineScope,
  now = Date.now(),
): {
  total: number;
  tracked: number;
  scopedTotal: number;
  upcomingSubmissions: number;
  awaitingPublicList: number;
  synced: number;
} {
  const scoped =
    scope === "tracked" ? items.filter((item) => item.isTracked) : items;
  return {
    total: items.length,
    tracked: items.filter((item) => item.isTracked).length,
    scopedTotal: scoped.length,
    upcomingSubmissions: scoped.filter((item) =>
      hasUpcomingSubmission(item, now),
    ).length,
    awaitingPublicList: scoped.filter(
      (item) => item.releaseWatch.status === "awaiting_public_list",
    ).length,
    synced: scoped.filter((item) => item.releaseWatch.status === "synced")
      .length,
  };
}
