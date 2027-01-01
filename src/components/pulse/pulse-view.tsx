"use client";
import { RefreshIcon, useDelayedLoading } from "../ui/timing";
import { FloatingPanel } from "../ui/floating-panel";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import useSWR, { useSWRConfig } from "swr";
import {
  ArrowUpRight,
  Award,
  Bookmark,
  Calendar,
  Clock,
  Compass,
  Flame,
  Info,
  LoaderCircle,
  MessageSquareQuote,
  Newspaper,
  Plus,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import { z } from "zod";
import {
  PAPER_COUNT_URL,
  newsArchiveDate,
  newsKindSchema,
  newsPreferenceProfile,
  newsScheduleConfig,
  serendipityPaper,
  type NewsArchiveDate,
  type NewsKind,
  type NewsPreferenceProfile,
  type NewsScheduleConfig,
} from "@/shared";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Locale } from "@/i18n/core/locale";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { libraryFetch } from "../api";
import { Empty, InlineError, ListSkeleton, Loading, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import styles from "./pulse.module.css";

const CATEGORY_ORDER = [
  "跨学科研究",
  "学术圈热议",
  "模型与架构",
  "大厂与产业",
  "算力与芯片",
  "应用与实践",
  "开源社区",
];

const CATEGORY_LABELS_EN: Record<string, string> = {
  学术圈热议: "Academic Buzz",
  模型与架构: "Models & Architecture",
  大厂与产业: "Industry & Labs",
  算力与芯片: "Compute & Chips",
  应用与实践: "Applications",
  跨学科研究: "Interdisciplinary",
  开源社区: "Open Source",
};

const SOURCE_LABELS_EN: Record<string, string> = {
  "Google News 中文科研": "Google News (Chinese Research)",
  "Reddit r/MachineLearning 热议": "Reddit r/MachineLearning",
  "Hacker News 热门讨论": "Hacker News Discussions",
  中文科研热议: "Chinese Research Buzz",
  "X 海外 AI 圈动态": "X AI Community",
  "NeurIPS 官方会讯": "NeurIPS Official",
  "ICML 官方会讯": "ICML Official",
  "ICLR 官方会讯": "ICLR Official",
  "InfoQ 中文": "InfoQ China",
  "IT之家 AI": "ITHome AI",
  量子位: "QbitAI",
};

const ORIGINALITY_LABELS_EN: Record<string, string> = {
  原创机制: "Original Mechanism",
  实证发现: "Empirical Finding",
  理论突破: "Theoretical Breakthrough",
};

function localizeCategory(raw: string, locale: Locale): string {
  if (locale !== "en-US") return raw;
  return CATEGORY_LABELS_EN[raw] ?? raw;
}

function localizeSourceName(raw: string, locale: Locale): string {
  if (locale !== "en-US") return raw;
  return SOURCE_LABELS_EN[raw] ?? raw;
}

type NewsKindFilter = "all" | NewsKind;

const DEFAULT_SCHEDULE: NewsScheduleConfig = {
  enabled: true,
  slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
  timezone: "Asia/Shanghai",
  lastSlotRunAt: null,
  nextSlotAt: null,
};

const EMPTY_PREFS: NewsPreferenceProfile = {
  topCategories: [],
  topKeywords: [],
  totalInteractions: 0,
};

// V6-compatible permissive parser so UI seamlessly accepts both V5, V6, and v0.14 bilingual payloads
const v6NewsItemSchema = z
  .object({
    id: z.string(),
    day: z.string(),
    category: z.string(),
    firstSeenAt: z.string().nullish(),
    batchSlot: z.string().nullish(),
    isNew: z.boolean().optional(),
    userAction: z.enum(["click", "like", "dismiss"]).nullish(),
    personalizedReason: z.string().nullish(),
    headlineZh: z.string(),
    headlineEn: z.string().nullish(),
    summaryZh: z.string().nullable().optional().default(null),
    summaryEn: z.string().nullish(),
    commentaryZh: z.string().nullish(),
    commentaryEn: z.string().nullish(),
    evidence: z
      .object({
        summaryEn: z.string().optional(),
      })
      .passthrough()
      .optional(),
    newsKind: newsKindSchema.nullish(),
    conferenceTag: z.string().nullish(),
    sourceName: z.string(),
    sourceUrl: z.string(),
    publishedAt: z.string().nullable().optional().default(null),
    rank: z.number().optional().default(0),
    createdAt: z.string(),
  })
  .passthrough();

const v6NewsResponseSchema = z
  .object({
    day: z.string(),
    items: z.array(v6NewsItemSchema),
    sourcesChecked: z.array(z.string()).default([]),
    failedSources: z.array(z.string()).default([]),
    lastCheckedAt: z.string().nullable().optional(),
    contentUpdatedAt: z.string().nullable().optional(),
    staleReason: z.string().nullable().optional(),
    generatedAt: z.string(),
  })
  .passthrough();

type V6NewsItem = z.infer<typeof v6NewsItemSchema>;
type V6NewsResponse = z.infer<typeof v6NewsResponseSchema>;

const readingSchema = z.object({
  originalityType: z.enum(["原创机制", "实证发现", "理论突破"]),
  breakthroughMechanism: z.string(),
  transferIdea: z.string(),
  whyNotSurvey: z.string(),
});

type SerendipityPaper = z.infer<typeof serendipityPaper> & {
  reading?: z.infer<typeof readingSchema>;
};

const serendipityEnvelopeSchema = z.union([
  serendipityPaper,
  z
    .object({
      paper: serendipityPaper.nullable(),
      reading: readingSchema.optional(),
    })
    .transform(({ paper, reading }) => paper && { ...paper, reading }),
  z.object({ item: serendipityPaper.nullable() }).transform((v) => v.item),
  z.null(),
]);

const serendipitySaveResponseSchema = z
  .object({
    ok: z.boolean().optional(),
    paperId: z.string().nullable().optional(),
    savedPaperId: z.string().nullable().optional(),
    paper: z
      .object({
        id: z.string().optional(),
        savedPaperId: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const newsArchiveDateList = z.array(newsArchiveDate);
const interactResponseSchema = z.object({
  ok: z.boolean(),
  profile: newsPreferenceProfile.optional(),
});

const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
export const SLOT_SYNC_GRACE_MS = 45_000;
export const VISIBILITY_REVALIDATE_MS = 5 * 60_000;
const FRESHNESS_DIFF_THRESHOLD_MS = 5 * 60_000;
const JUST_CHECKED_WINDOW_MS = 2 * 60_000;
const SLOT_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function getShanghaiDay(now = Date.now()) {
  return new Date(now + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function computeNextSlotRefreshDelayMs(
  slots: readonly string[],
  now = Date.now(),
  graceMs = SLOT_SYNC_GRACE_MS,
): number | null {
  const validSlots = slots.filter((slot) => SLOT_TIME_PATTERN.test(slot));
  if (validSlots.length === 0) return null;

  const today = getShanghaiDay(now);
  const tomorrow = getShanghaiDay(now + DAY_MS);
  let nextTarget: number | null = null;

  for (const day of [today, tomorrow]) {
    for (const slot of validSlots) {
      const target = Date.parse(`${day}T${slot}:00+08:00`) + graceMs;
      if (!Number.isNaN(target) && target > now) {
        if (nextTarget === null || target < nextTarget) {
          nextTarget = target;
        }
      }
    }
  }

  return nextTarget === null ? null : Math.max(1_000, nextTarget - now);
}

export function formatNewsFreshness(
  input: {
    generatedAt: string;
    contentUpdatedAt?: string | null;
    lastCheckedAt?: string | null;
    staleReason?: string | null;
    itemCount: number;
  },
  now = Date.now(),
  locale: Locale = "zh-CN",
): {
  summaryText: string;
  staleReason: string | null;
  separated: boolean;
} {
  const en = locale === "en-US";
  const contentIso = input.contentUpdatedAt || input.generatedAt;
  const checkedIso = input.lastCheckedAt || null;
  const contentTs = Date.parse(contentIso);
  const checkedTs = checkedIso ? Date.parse(checkedIso) : Number.NaN;
  const contentTime = formatGeneratedTime(contentIso);
  const staleReason = input.staleReason?.trim() || null;

  if (
    checkedIso &&
    !Number.isNaN(contentTs) &&
    !Number.isNaN(checkedTs) &&
    Math.abs(checkedTs - contentTs) > FRESHNESS_DIFF_THRESHOLD_MS
  ) {
    const elapsedSinceCheck = now - checkedTs;
    const checkedLabel =
      elapsedSinceCheck >= -30_000 &&
      elapsedSinceCheck < JUST_CHECKED_WINDOW_MS
        ? en
          ? "Checked just now"
          : "刚刚检查"
        : en
          ? `Checked ${formatGeneratedTime(checkedIso)}`
          : `${formatGeneratedTime(checkedIso)} 检查`;
    return {
      summaryText: en
        ? `Updated ${contentTime} (UTC+8) · ${checkedLabel} · ${input.itemCount} ${input.itemCount === 1 ? "item" : "items"}`
        : `内容更新 ${contentTime} · ${checkedLabel} · 精选 ${input.itemCount} 条`,
      staleReason,
      separated: true,
    };
  }

  return {
    summaryText: en
      ? `Updated ${contentTime} (UTC+8) · ${input.itemCount} ${input.itemCount === 1 ? "item" : "items"}`
      : `更新于 ${contentTime} · 精选 ${input.itemCount} 条`,
    staleReason,
    separated: false,
  };
}

function subscribeToShanghaiDay(update: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function check() {
    clearTimeout(timer);
    update();
    timer = setTimeout(
      check,
      DAY_MS - ((Date.now() + SHANGHAI_OFFSET_MS) % DAY_MS),
    );
  }
  check();
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", check);
  };
}

function offsetDay(day: string, daysAgo: number) {
  return day
    ? new Date(Date.parse(day) - daysAgo * DAY_MS).toISOString().slice(0, 10)
    : "";
}

const newsKey = (day: string) => `/api/news?day=${encodeURIComponent(day)}`;
const serendipityKey = (day: string) =>
  `/api/news/serendipity?day=${encodeURIComponent(day)}`;

// Per-source timeouts are capped at 7s and run in parallel, so manual refresh
// stays responsive and explicitly cancellable instead of blocking for 90s.
const NEWS_UPDATE_TIMEOUT_MS = 35_000;

export function shouldAutoFetchTodayNews(input: {
  hasCachedItems: boolean;
  scheduleActive: boolean;
}): boolean {
  // Never block cold start (empty cache) or disabled scheduling with a live
  // external network fetch. Users open the actionable empty state immediately
  // and click Refresh on demand.
  return input.hasCachedItems && input.scheduleActive;
}

function allSourcesFailed(payload: V6NewsResponse) {
  return payload.sourcesChecked.length > 0 &&
    payload.failedSources.length === payload.sourcesChecked.length;
}

function sourcesUnavailable(payload: V6NewsResponse) {
  return (
    payload.staleReason === "来源暂不可用" ||
    allSourcesFailed(payload) ||
    (payload.failedSources.length > 0 && payload.items.length === 0)
  );
}

type NewsRead = { payload: V6NewsResponse | null; unavailable: boolean };

// A failed refresh can update the source diagnostics, but cannot replace a
// saved briefing with an empty list. The SWR key already scopes this by day.
function keepBriefing(next: NewsRead, previous?: NewsRead): NewsRead {
  const old = previous?.payload;
  const checked = next.payload;
  if (
    !old?.items.length ||
    !checked ||
    old.day !== checked.day ||
    checked.items.length ||
    !sourcesUnavailable(checked)
  )
    return next;
  return {
    ...next,
    payload: {
      ...old,
      lastCheckedAt: checked.lastCheckedAt ?? old.lastCheckedAt,
      sourcesChecked: checked.sourcesChecked,
      failedSources: checked.failedSources,
      staleReason: checked.staleReason,
    },
  };
}

async function fetchNewsSafe(
  url: string,
  signal?: AbortSignal,
): Promise<NewsRead> {
  const res = await libraryFetch(
    url,
    signal ? { signal, timeoutMs: NEWS_UPDATE_TIMEOUT_MS } : undefined,
  );
  if (res.status === 404 && !signal) {
    return { payload: null, unavailable: true };
  }
  if (!res.ok) {
    throw new Error("NEWS_LOAD_FAILED");
  }
  const parsed = v6NewsResponseSchema.parse(await res.json());
  if (
    parsed.day !== new URL(url, window.location.origin).searchParams.get("day")
  ) {
    throw new Error("NEWS_LOAD_FAILED");
  }
  return { payload: parsed, unavailable: false };
}

async function fetchSerendipitySafe(url: string): Promise<SerendipityPaper | null> {
  try {
    const res = await libraryFetch(url);
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const parsed = serendipityEnvelopeSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function fetchArchiveDatesSafe(): Promise<NewsArchiveDate[]> {
  try {
    const res = await libraryFetch("/api/news/dates");
    if (!res.ok) return [];
    const parsed = newsArchiveDateList.safeParse(await res.json());
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

async function fetchScheduleSafe(): Promise<{
  config: NewsScheduleConfig;
  supported: boolean;
  runtimeDisabled?: boolean;
}> {
  try {
    const res = await libraryFetch("/api/news/schedule");
    if (!res.ok) return { config: DEFAULT_SCHEDULE, supported: false };
    const parsed = newsScheduleConfig.safeParse(await res.json());
    return parsed.success
      ? { config: parsed.data, supported: true, runtimeDisabled: res.headers.get("X-OpenFOLIO-Scheduling") === "disabled" }
      : { config: DEFAULT_SCHEDULE, supported: false };
  } catch {
    return { config: DEFAULT_SCHEDULE, supported: false };
  }
}

async function fetchPrefsSafe(): Promise<{
  profile: NewsPreferenceProfile;
  supported: boolean;
}> {
  try {
    const res = await libraryFetch("/api/news/preferences");
    if (!res.ok) return { profile: EMPTY_PREFS, supported: false };
    const parsed = newsPreferenceProfile.safeParse(await res.json());
    return parsed.success
      ? { profile: parsed.data, supported: true }
      : { profile: EMPTY_PREFS, supported: false };
  } catch {
    return { profile: EMPTY_PREFS, supported: false };
  }
}

function formatGeneratedTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai",
  });
}

function resolveItemKind(item: V6NewsItem): NewsKind {
  if (item.newsKind) return item.newsKind;
  if (item.conferenceTag?.trim()) return "conference";
  if (
    item.category.includes("学术") ||
    item.category.includes("开源") ||
    /reddit|hacker news|x\.com|twitter|bluesky|知乎|小红书/i.test(
      item.sourceName,
    )
  ) {
    return "community";
  }
  if (
    /best paper|icml|neurips|iclr|acl|cvpr|aaai|chi|clim|langx/i.test(
      item.headlineZh,
    )
  ) {
    return "conference";
  }
  if (
    /blog|official|openai|anthropic|deepmind|google|meta/i.test(item.sourceName)
  ) {
    return "official";
  }
  return "industry";
}

export function PulseView() {
  const t = useT("pulse");
  const { locale } = useLocale();
  const en = locale === "en-US";
  const toast = useToast();
  const { mutate: revalidateGlobal } = useSWRConfig();

  const newsKindFilters: Array<{ id: NewsKindFilter; label: string }> = [
    { id: "all", label: t("kindAll") },
    { id: "community", label: t("kindCommunity") },
    { id: "conference", label: t("kindConferenceFilter") },
    { id: "industry", label: t("kindIndustry") },
    { id: "official", label: t("kindOfficial") },
  ];

  const newsKindBadgeLabels: Record<NewsKind, string> = {
    community: t("kindCommunity"),
    conference: t("kindConferenceBadge"),
    industry: t("kindIndustry"),
    official: t("kindOfficial"),
  };

  const todayStr = useSyncExternalStore(
    subscribeToShanghaiDay,
    getShanghaiDay,
    () => "",
  );
  const yesterdayStr = offsetDay(todayStr, 1);
  const twoDaysAgoStr = offsetDay(todayStr, 2);

  const [selectedDay, setSelectedDay] = useState<string>("");
  const [selectedKind, setSelectedKind] = useState<NewsKindFilter>("all");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [refreshing, setRefreshing] = useState(false);

  const [swappingSerendipity, setSwappingSerendipity] = useState(false);
  const [savingSerendipity, setSavingSerendipity] = useState(false);

  const [localActions, setLocalActions] = useState<
    Record<string, "click" | "like" | "dismiss">
  >({});

  const [failedFeedback, setFailedFeedback] = useState<Record<string, "like" | "dismiss">>({});
  const [failedSave, setFailedSave] = useState<string>();
  const [refreshError, setRefreshError] = useState<string>();
  const [swapError, setSwapError] = useState<string>();
  const [resetFailed, setResetFailed] = useState(false);
  const [scheduleError, setScheduleError] = useState<{
    message: string;
    patch?: Partial<Pick<NewsScheduleConfig, "enabled" | "slots">>;
  }>();
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [resettingPrefs, setResettingPrefs] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [newSlot, setNewSlot] = useState("");

  const prefsRef = useRef<HTMLDivElement>(null);
  const scheduleRef = useRef<HTMLDivElement>(null);
  const feedbackBusyRef = useRef<Set<string>>(new Set());
  const refreshAbortRef = useRef<AbortController | null>(null);
  const lastFetchedAtRef = useRef<number>(0);
  const silentSyncingRef = useRef(false);
  const [freshnessClock, setFreshnessClock] = useState<number | null>(null);

  useEffect(() => () => refreshAbortRef.current?.abort(), []);

  const activeDay = selectedDay || todayStr;
  const isViewingToday = activeDay === todayStr;
  const newsUrl = activeDay ? newsKey(activeDay) : null;
  const serendipityUrl = activeDay ? serendipityKey(activeDay) : null;

  // SWR shares these day-keyed reads across mounts. Cancelling on unmount
  // would make a quick return reuse a rejected briefing or an empty pick.
  const { data, error, isLoading, mutate } = useSWR(
    newsUrl,
    (url: string) => fetchNewsSafe(url + "&cachedOnly=1"),
    {
      shouldRetryOnError: false,
      onSuccess: () => {
        const now = Date.now();
        lastFetchedAtRef.current = now;
        setFreshnessClock(now);
      },
    },
  );
  const [bgRefreshing, setBgRefreshing] = useState(false);
  const [failedCheckDay, setFailedCheckDay] = useState<string>();
  const payload = data?.payload?.day === activeDay ? data.payload : null;
  const offline = Boolean(payload && sourcesUnavailable(payload));
  const checking = (isLoading || bgRefreshing) && !payload?.items.length && !offline;
  const showSkeleton = useDelayedLoading(checking);
  const ready = Boolean(data && !data.unavailable);
  const serendipityRes = useSWR(serendipityUrl, fetchSerendipitySafe, {
    shouldRetryOnError: false,
  });
  const datesRes = useSWR("/api/news/dates", fetchArchiveDatesSafe, {
    shouldRetryOnError: false,
  });
  const scheduleRes = useSWR("/api/news/schedule", fetchScheduleSafe, {
    shouldRetryOnError: false,
  });
  const prefsRes = useSWR("/api/news/preferences", fetchPrefsSafe, {
    shouldRetryOnError: false,
  });
  const scheduleConfig = scheduleRes.data?.config ?? DEFAULT_SCHEDULE;
  const scheduleActive = Boolean(
    scheduleRes.data?.supported && !scheduleRes.data.runtimeDisabled && scheduleConfig.enabled,
  );
  const hasCachedItems = Boolean(payload?.items.length);
  const refreshedDay = useRef("");
  useEffect(() => {
    if (
      !newsUrl ||
      !isViewingToday ||
      !ready ||
      !scheduleRes.data ||
      refreshedDay.current === activeDay ||
      !shouldAutoFetchTodayNews({ hasCachedItems, scheduleActive })
    )
      return;
    refreshedDay.current = activeDay;
    const controller = new AbortController();
    void revalidateGlobal(newsUrl, fetchNewsSafe(newsUrl, controller.signal), {
      revalidate: false,
      populateCache: keepBriefing,
    })
      .catch(() => {
        if (!controller.signal.aborted) setFailedCheckDay(activeDay);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBgRefreshing(false);
      });
    return () => {
      controller.abort();
      setBgRefreshing(false);
    };
  }, [
    newsUrl,
    isViewingToday,
    ready,
    scheduleRes.data,
    hasCachedItems,
    scheduleActive,
    activeDay,
    revalidateGlobal,
  ]);

  useEffect(() => {
    function handleStateMutated(event: Event) {
      const scopes =
        event instanceof CustomEvent &&
        Array.isArray((event.detail as { scopes?: unknown } | null)?.scopes)
          ? (event.detail as { scopes: unknown[] }).scopes.filter(
              (s): s is string => typeof s === "string",
            )
          : [];
      if (
        scopes.length === 0 ||
        scopes.includes("pulse") ||
        scopes.includes("news") ||
        scopes.includes("serendipity")
      ) {
        void mutate();
        void serendipityRes.mutate();
        void datesRes.mutate();
      }
    }
    window.addEventListener("folio:state-mutated", handleStateMutated);
    return () =>
      window.removeEventListener("folio:state-mutated", handleStateMutated);
  }, [datesRes, mutate, serendipityRes]);

  const serendipity =
    serendipityRes.data?.day === activeDay ? serendipityRes.data : null;
  const archiveDates = useMemo(() => datesRes.data ?? [], [datesRes.data]);
  const archiveCountMap = useMemo(
    () => new Map(archiveDates.map((d) => [d.day, d.count])),
    [archiveDates],
  );
  const prefsProfile = prefsRes.data?.profile ?? EMPTY_PREFS;
  const scheduleSlotsKey = scheduleConfig.slots.join(",");

  useEffect(() => {
    if (!isViewingToday || !activeDay) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let missedSlotWhileHidden = false;
    let disposed = false;

    const silentRevalidate = async () => {
      if (disposed || silentSyncingRef.current) return;
      silentSyncingRef.current = true;
      try {
        const result = await fetchNewsSafe(
          `${newsKey(activeDay)}&cachedOnly=1`,
        );
        if (disposed) return;
        const now = Date.now();
        lastFetchedAtRef.current = now;
        setFreshnessClock(now);
        if (result.payload && result.payload.day === activeDay) {
          await revalidateGlobal(newsKey(activeDay), result, {
            revalidate: false,
            populateCache: keepBriefing,
          });
        }
      } catch {
        // Silent background refresh never interrupts reading
      } finally {
        silentSyncingRef.current = false;
      }
    };

    const scheduleNext = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!scheduleActive) return;
      const slots = scheduleSlotsKey ? scheduleSlotsKey.split(",") : [];
      const delay = computeNextSlotRefreshDelayMs(slots, Date.now());
      if (delay === null) return;
      timer = setTimeout(() => {
        if (disposed) return;
        if (document.visibilityState === "visible") {
          missedSlotWhileHidden = false;
          void silentRevalidate();
        } else {
          missedSlotWhileHidden = true;
        }
        scheduleNext();
      }, delay);
    };

    scheduleNext();

    const handleVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const elapsed =
        lastFetchedAtRef.current > 0
          ? Date.now() - lastFetchedAtRef.current
          : 0;
      if (missedSlotWhileHidden || elapsed > VISIBILITY_REVALIDATE_MS) {
        missedSlotWhileHidden = false;
        void silentRevalidate();
      }
      scheduleNext();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    activeDay,
    isViewingToday,
    revalidateGlobal,
    scheduleActive,
    scheduleSlotsKey,
  ]);

  const items = useMemo(() => {
    const raw = payload?.items ?? [];
    return [...raw]
      .sort((a, b) => (a.rank || 999) - (b.rank || 999))
      .slice(0, 10);
  }, [payload?.items]);

  const kindCounts = useMemo(() => {
    const counts: Record<NewsKind, number> = {
      community: 0,
      conference: 0,
      industry: 0,
      official: 0,
    };
    for (const item of items) {
      counts[resolveItemKind(item)] += 1;
    }
    return counts;
  }, [items]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const cat = item.category.trim();
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a[0]);
      const ib = CATEGORY_ORDER.indexOf(b[0]);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b[1] - a[1];
    });
  }, [items]);

  const activeCategory =
    selectedCategory === "all" ||
    categories.some(([cat]) => cat === selectedCategory)
      ? selectedCategory
      : "all";

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      if (selectedKind !== "all" && resolveItemKind(item) !== selectedKind) {
        return false;
      }
      if (activeCategory !== "all" && item.category.trim() !== activeCategory) {
        return false;
      }
      return true;
    });
  }, [activeCategory, items, selectedKind]);

  const isSingleInitialNewBatch = useMemo(() => {
    if (items.length <= 1) return false;
    if (!items.every((it) => it.isNew)) return false;
    const distinctSlots = new Set(items.map((it) => it.batchSlot ?? ""));
    return distinctSlots.size <= 1;
  }, [items]);

  const checkingToday = refreshing || bgRefreshing;
  const checkFailed = Boolean(error) || failedCheckDay === activeDay;

  function handleCancelRefresh() {
    if (!refreshAbortRef.current) return;
    refreshAbortRef.current.abort();
    refreshAbortRef.current = null;
    setRefreshing(false);
    toast(t("refreshCancelledToast"));
  }

  async function handleRefresh() {
    if (checkingToday) return;
    setRefreshError(undefined);
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setRefreshing(true);
    try {
      const res = await libraryFetch("/api/news/refresh", {
        method: "POST",
        signal: controller.signal,
        timeoutMs: NEWS_UPDATE_TIMEOUT_MS,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (controller.signal.aborted) return;
      if (res.status === 404) {
        setRefreshError(t("refreshUnavailableToast"));
        return;
      }
      const parsed = v6NewsResponseSchema.safeParse(await res.json());
      if (controller.signal.aborted) return;
      if (
        !parsed.success ||
        parsed.data.day !== todayStr ||
        (!res.ok && !(res.status === 503 && sourcesUnavailable(parsed.data)))
      ) {
        setRefreshError(t("refreshFailedToast"));
        return;
      }
      const fresh = parsed.data;
      const now = Date.now();
      lastFetchedAtRef.current = now;
      setFreshnessClock(now);
      await revalidateGlobal(
        newsKey(fresh.day),
        { payload: fresh, unavailable: false },
        { revalidate: false, populateCache: keepBriefing },
      );
      if (sourcesUnavailable(fresh)) {
        setRefreshError(t("refreshFailedToast"));
        return;
      }
      setFailedCheckDay(undefined);
      void datesRes.mutate();
      if (!fresh.items.length || fresh.staleReason === "暂无新入选文章") {
        toast(t("noNewStories"));
        return;
      }
      toast(
        t("refreshedToast", {
          day: parsed.data.day,
          count: parsed.data.items.length,
        }),
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      setRefreshError(isTimeout ? t("refreshTimeoutToast") : t("refreshFailedToast"));
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
        setRefreshing(false);
      }
    }
  }

  async function handleSwapSerendipity() {
    if (swappingSerendipity || savingSerendipity) return;
    setSwapError(undefined);
    setFailedSave(undefined);
    setSwappingSerendipity(true);
    try {
      const res = await libraryFetch("/api/news/serendipity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
      if (!res.ok) {
        setSwapError(t("swapUnavailableToast"));
        return;
      }
      const parsed = serendipityEnvelopeSchema.safeParse(await res.json());
      if (parsed.success && parsed.data) {
        await revalidateGlobal(serendipityKey(parsed.data.day), parsed.data, {
          revalidate: false,
        });
        toast(
          parsed.data.title === serendipity?.title
            ? t("swapSameToast")
            : t("swapDoneToast"),
        );
      } else {
        await revalidateGlobal(serendipityKey(activeDay));
      }
    } catch {
      setSwapError(t("swapFailedToast"));
    } finally {
      setSwappingSerendipity(false);
    }
  }

  async function handleSaveSerendipity(paper: SerendipityPaper) {
    if (savingSerendipity || paper.savedPaperId) return;
    setFailedSave(undefined);
    setSavingSerendipity(true);
    try {
      const res = await libraryFetch("/api/news/serendipity/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day: paper.day }),
      });
      if (!res.ok) {
        setFailedSave(paper.day);
        return;
      }
      const parsed = serendipitySaveResponseSchema.safeParse(await res.json());
      const nextSavedId =
        (parsed.success
          ? (parsed.data.savedPaperId ??
            parsed.data.paperId ??
            parsed.data.paper?.id ??
            parsed.data.paper?.savedPaperId)
          : null) ?? "saved";
      await revalidateGlobal(
        serendipityKey(paper.day),
        { ...paper, savedPaperId: nextSavedId },
        { revalidate: false },
      );
      void revalidateGlobal(
        (key) =>
          typeof key === "string" &&
          (key === "/api/papers" ||
            key.startsWith("/api/papers?") ||
            key === PAPER_COUNT_URL),
      );
      toast(t("savedToLibraryToast"));
    } catch {
      setFailedSave(paper.day);
    } finally {
      setSavingSerendipity(false);
    }
  }

  function recordClick(itemId: string) {
    try {
      void libraryFetch(`/api/news/${encodeURIComponent(itemId)}/interact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "click" }),
        keepalive: true,
      })
        .then(async (res) => {
          if (!res.ok) return;
          const parsed = interactResponseSchema.safeParse(await res.json());
          if (parsed.success && parsed.data.profile) {
            void prefsRes.mutate(
              { profile: parsed.data.profile, supported: true },
              { revalidate: false },
            );
          }
        })
        .catch(() => undefined);
    } catch {
      // Never block external navigation
    }
  }

  async function handleFeedback(itemId: string, action: "like" | "dismiss") {
    if (feedbackBusyRef.current.has(itemId)) return;
    feedbackBusyRef.current.add(itemId);
    setFailedFeedback((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    const previousAction = localActions[itemId];
    setLocalActions((prev) => ({ ...prev, [itemId]: action }));
    try {
      const res = await libraryFetch(
        `/api/news/${encodeURIComponent(itemId)}/interact`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const parsed = interactResponseSchema.safeParse(
        await res.json().catch(() => null),
      );
      if (!parsed.success || !parsed.data.ok) throw new Error(t("feedbackFailedToast"));
      if (parsed.data.profile) {
        void prefsRes.mutate(
          { profile: parsed.data.profile, supported: true },
          { revalidate: false },
        );
      }
      toast(
        action === "dismiss" ? t("feedbackDismissToast") : t("feedbackLikeToast"),
      );
    } catch {
      setLocalActions((prev) => {
        const next = { ...prev };
        if (previousAction === undefined) delete next[itemId];
        else next[itemId] = previousAction;
        return next;
      });
      setFailedFeedback((prev) => ({ ...prev, [itemId]: action }));
    } finally {
      feedbackBusyRef.current.delete(itemId);
    }
  }

  async function handleResetPreferences() {
    if (resettingPrefs) return;
    setResetFailed(false);
    setResettingPrefs(true);
    try {
      const res = await libraryFetch("/api/news/preferences", {
        method: "DELETE",
      });
      if (res.ok) {
        const parsed = newsPreferenceProfile.safeParse(await res.json());
        await prefsRes.mutate(
          {
            profile: parsed.success ? parsed.data : EMPTY_PREFS,
            supported: true,
          },
          { revalidate: false },
        );
        setLocalActions({});
        toast(t("prefsResetToast"));
      } else if (res.status === 404) {
        await prefsRes.mutate(
          { profile: EMPTY_PREFS, supported: false },
          { revalidate: false },
        );
        toast(t("prefsResetLocalToast"));
      } else {
        setResetFailed(true);
      }
    } catch {
      setResetFailed(true);
    } finally {
      setResettingPrefs(false);
    }
  }

  async function saveSchedule(
    patch: Partial<Pick<NewsScheduleConfig, "enabled" | "slots">>,
  ) {
    if (savingSchedule) return;
    setScheduleError(undefined);
    setSavingSchedule(true);
    const nextPayload = {
      enabled: patch.enabled ?? scheduleConfig.enabled,
      slots: patch.slots ?? scheduleConfig.slots,
    };
    try {
      const res = await libraryFetch("/api/news/schedule", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextPayload),
      });
      if (!res.ok) throw new Error(t("scheduleSaveFailedToast"));
      const config = newsScheduleConfig.parse(await res.json());
      const runtimeDisabled = res.headers.get("X-OpenFOLIO-Scheduling") === "disabled";
      await scheduleRes.mutate(
        { config, supported: true, runtimeDisabled },
        { revalidate: false },
      );
      toast(
        patch.enabled !== undefined
          ? nextPayload.enabled
            ? t(runtimeDisabled ? "scheduleRuntimePaused" : "scheduleEnabledToast")
            : t("schedulePausedToast")
          : t("scheduleSavedToast"),
      );
    } catch {
      setScheduleError({ message: t("scheduleSaveFailedToast"), patch });
    } finally {
      setSavingSchedule(false);
    }
  }

  function addScheduleSlot() {
    const cleaned = newSlot.trim();
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cleaned)) {
      setScheduleError({ message: t("scheduleInvalidTimeToast") });
      return;
    }
    if (scheduleConfig.slots.includes(cleaned)) {
      setNewSlot("");
      return;
    }
    if (scheduleConfig.slots.length >= 8) {
      setScheduleError({ message: t("scheduleMaxSlotsToast") });
      return;
    }
    const nextSlots = [...scheduleConfig.slots, cleaned].sort();
    setNewSlot("");
    void saveSchedule({ slots: nextSlots });
  }

  function removeScheduleSlot(slot: string) {
    if (scheduleConfig.slots.length <= 1) {
      setScheduleError({ message: t("scheduleMinSlotsToast") });
      return;
    }
    const nextSlots = scheduleConfig.slots.filter((s) => s !== slot);
    void saveSchedule({ slots: nextSlots });
  }

  const maxCatWeight = useMemo(() => {
    const weights = prefsProfile.topCategories.map((c) => Math.abs(c.weight));
    return Math.max(1, ...weights);
  }, [prefsProfile.topCategories]);

  const otherArchiveDays = useMemo(
    () =>
      archiveDates.filter(
        (d) =>
          d.day !== todayStr &&
          d.day !== yesterdayStr &&
          d.day !== twoDaysAgoStr,
      ),
    [archiveDates, todayStr, yesterdayStr, twoDaysAgoStr],
  );

  const archiveBar = (
    <div
      className={styles.archiveBar}
      role="group"
      aria-label={t("archiveBarAria")}
      data-news-archive-bar="true"
    >
      <div className={styles.archivePills}>
        {[
          { day: "", realDay: todayStr, label: t("dayToday") },
          { day: yesterdayStr, realDay: yesterdayStr, label: t("dayYesterday") },
          {
            day: twoDaysAgoStr,
            realDay: twoDaysAgoStr,
            label: t("dayTwoDaysAgo"),
          },
        ].map((opt) => {
          const active =
            opt.day === "" ? isViewingToday : selectedDay === opt.day;
          const cnt = archiveCountMap.get(opt.realDay);
          return (
            <button
              key={opt.realDay || "today"}
              type="button"
              className={styles.archivePill}
              aria-pressed={active}
              data-archive-day={opt.realDay}
              onClick={() => {
                setSelectedDay(opt.day);
                setSelectedKind("all");
                setSelectedCategory("all");
              }}
            >
              <span>{opt.label}</span>
              {typeof cnt === "number" && (
                <span className={styles.archiveCount}>{cnt}</span>
              )}
            </button>
          );
        })}

        {otherArchiveDays.length > 0 && (
          <Select
            size="md"
            variant="pill"
            active={otherArchiveDays.some((d) => d.day === selectedDay)}
            aria-label={t("archiveSelectAria")}
            data-archive-select="true"
            value={
              otherArchiveDays.some((d) => d.day === selectedDay)
                ? selectedDay
                : ""
            }
            onChange={(e) => {
              if (e.target.value) {
                setSelectedDay(e.target.value);
                setSelectedKind("all");
                setSelectedCategory("all");
              }
            }}
          >
            <option value="">
              {t("archiveSelectPlaceholder", { count: otherArchiveDays.length })}
            </option>
            {otherArchiveDays.map((d) => (
              <option key={d.day} value={d.day}>
                {t("archiveOptionItem", { day: d.day, count: d.count })}
              </option>
            ))}
          </Select>
        )}

        <label className={styles.datePickerWrap} title={t("datePickerTitle")}>
          <Calendar size={13} aria-hidden="true" />
          <span className={styles.dateDisplay} data-date-display="true">
            {activeDay}
          </span>
          <input
            type="date"
            aria-label={t("datePickerAria")}
            className={styles.dateInputOverlay}
            max={todayStr}
            value={activeDay}
            onClick={(e) => {
              try {
                e.currentTarget.showPicker?.();
              } catch {
                // Ignore browsers that disallow programmatic showPicker
              }
            }}
            onChange={(e) => {
              const picked = e.target.value;
              if (!picked || picked === todayStr) {
                setSelectedDay("");
              } else {
                setSelectedDay(picked);
              }
              setSelectedKind("all");
              setSelectedCategory("all");
            }}
          />
        </label>
      </div>
    </div>
  );

  return (
    <>
      <ToolbarPortal>
        <div className={styles.toolbarControls}>
          <div ref={prefsRef} className="popover-wrap">
            <button
              type="button"
              className="popover-btn"
              aria-expanded={prefsOpen}
              aria-haspopup="true"
              data-active={prefsProfile.totalInteractions > 0}
              data-news-prefs-btn="true"
              onClick={() => {
                const next = !prefsOpen;
                setPrefsOpen(next);
                if (next) void prefsRes.mutate();
              }}
            >
              <SlidersHorizontal />
              {t("prefsBtn")}
              {prefsProfile.totalInteractions > 0 && (
                <span className={styles.prefBadgeCount}>
                  {prefsProfile.totalInteractions}
                </span>
              )}
            </button>

            {prefsOpen && (
              <FloatingPanel
                anchor={prefsRef}
                align="end"
                onDismiss={() => setPrefsOpen(false)}
                className={styles.prefsPopover}
                role="region"
                aria-label={t("prefsBtn")}
                data-news-prefs-popover="true"
              >
                <div className={styles.prefsHeader}>
                  <div>
                    <strong>{t("prefsBtn")}</strong>
                    <small>
                      {prefsProfile.totalInteractions > 0
                        ? t("prefsLearnedCount", {
                            count: prefsProfile.totalInteractions,
                          })
                        : t("prefsNoFeedbackYet")}
                    </small>
                  </div>
                  <button
                    type="button"
                    className={styles.resetPrefsBtn}
                    disabled={
                      resettingPrefs || prefsProfile.totalInteractions === 0
                    }
                    data-reset-prefs-btn="true"
                    onClick={() => void handleResetPreferences()}
                  >
                    <RotateCcw size={12} />
                    {t("resetPrefsBtn")}
                  </button>
                </div>

                {resetFailed && (
                  <InlineError message={t("prefsResetFailedToast")} retry={handleResetPreferences} disabled={resettingPrefs} />
                )}
                {prefsProfile.topCategories.length === 0 &&
                prefsProfile.topKeywords.length === 0 ? (
                  <p className={styles.prefsEmpty}>{t("prefsEmptyDesc")}</p>
                ) : (
                  <>
                    {prefsProfile.topCategories.length > 0 && (
                      <div className={styles.prefsSection}>
                        <span className={styles.prefsSectionTitle}>
                          {t("prefsCategoryWeights")}
                        </span>
                        <div className={styles.weightList}>
                          {prefsProfile.topCategories.slice(0, 6).map((cat) => {
                            const pct = Math.max(
                              12,
                              Math.min(
                                100,
                                Math.round(
                                  (Math.abs(cat.weight) / maxCatWeight) * 100,
                                ),
                              ),
                            );
                            const negative = cat.weight < 0;
                            return (
                              <div
                                key={cat.category}
                                className={styles.weightRow}
                              >
                                <div className={styles.weightMeta}>
                                  <span>
                                    {localizeCategory(cat.category, locale)}
                                  </span>
                                  <span className={styles.weightScore}>
                                    {cat.weight > 0
                                      ? `+${cat.weight.toFixed(1)}`
                                      : cat.weight.toFixed(1)}
                                  </span>
                                </div>
                                <div className={styles.weightTrack}>
                                  <div
                                    className={styles.weightFill}
                                    data-negative={
                                      negative ? "true" : undefined
                                    }
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {prefsProfile.topKeywords.length > 0 && (
                      <div className={styles.prefsSection}>
                        <span className={styles.prefsSectionTitle}>
                          {t("prefsKeywords")}
                        </span>
                        <div className={styles.keywordChips}>
                          {prefsProfile.topKeywords.slice(0, 10).map((kw) => (
                            <span
                              key={kw.keyword}
                              className={styles.keywordChip}
                            >
                              <span>{kw.keyword}</span>
                              <span className={styles.keywordWeight}>
                                {kw.weight > 0
                                  ? `+${kw.weight.toFixed(1)}`
                                  : kw.weight.toFixed(1)}
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </FloatingPanel>
            )}
          </div>

          {refreshing ? (
            <button
              type="button"
              className="secondary"
              data-news-cancel-refresh="true"
              onClick={handleCancelRefresh}
            >
              <X size={13} aria-hidden="true" />
              {t("cancelRefreshBtn")}
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={checkingToday || data?.unavailable}
              onClick={() => void handleRefresh()}
            >
              <RefreshIcon pending={checkingToday} />
              {t("refreshBtn")}
            </button>
          )}
        </div>
      </ToolbarPortal>

      {refreshError && <InlineError message={refreshError} retry={handleRefresh} disabled={checkingToday} />}
      {!todayStr ? (
        <Loading />
      ) : error && !serendipity && !payload ? (
        <Empty
          icon={<Flame size={36} className="accent" />}
          title={t("errorEmptyTitle")}
          description={t("errorEmptyDesc")}
        >
          <button
            type="button"
            className="secondary"
            onClick={() => void mutate()}
          >
            {t("retry")}
          </button>
        </Empty>
      ) : data?.unavailable && !serendipity ? (
        <Empty
          icon={<Newspaper size={38} className="accent" />}
          title={t("unavailableTitle")}
          description={t("unavailableDesc")}
        />
      ) : (
        <div className={styles.scroll}>
          <div className={styles.container}>
            {archiveBar}

            {serendipity && (
              <section
                className={styles.serendipityCard}
                aria-label={
                  isViewingToday
                    ? t("serendipityTodayLabel")
                    : t("serendipityArchiveLabel")
                }
                data-serendipity-card="true"
              >
                <div className={styles.serendipityTop}>
                  <div className={styles.serendipityEyebrowGroup}>
                    <span className={styles.serendipityEyebrow}>
                      <Compass size={13} aria-hidden="true" />
                      {isViewingToday
                        ? t("serendipityTodayLabel")
                        : t("serendipityArchiveLabel")}
                    </span>
                    <span
                      className={styles.disciplinePill}
                      data-serendipity-discipline="true"
                    >
                      {serendipity.discipline}
                    </span>
                    {serendipity.reading && (
                      <span
                        className={styles.originalityType}
                        title={serendipity.reading.whyNotSurvey}
                        data-originality-type
                      >
                        {en
                          ? (ORIGINALITY_LABELS_EN[
                              serendipity.reading.originalityType
                            ] ?? serendipity.reading.originalityType)
                          : serendipity.reading.originalityType}
                      </span>
                    )}
                  </div>

                  {isViewingToday && (
                    <button
                      type="button"
                      className={styles.serendipitySwapBtn}
                      disabled={swappingSerendipity || savingSerendipity}
                      aria-busy={swappingSerendipity}
                      data-serendipity-swap-btn="true"
                      onClick={() => void handleSwapSerendipity()}
                    >
                      {swappingSerendipity ? (
                        <LoaderCircle size={12} className="animate-spin" />
                      ) : (
                        <Shuffle size={12} aria-hidden="true" />
                      )}
                      {swappingSerendipity ? t("swappingBtn") : t("swapBtn")}
                    </button>
                  )}
                </div>

                <div className={styles.serendipityHead}>
                  <h3 className={styles.serendipityTitle}>
                    {serendipity.title}
                  </h3>
                  <div className={styles.serendipityMeta}>
                    {serendipity.authors.length > 0 && (
                      <span>
                        {serendipity.authors.slice(0, 4).join(", ")}
                        {serendipity.authors.length > 4 ? " et al." : ""}
                      </span>
                    )}
                    {(serendipity.venue || serendipity.year) && (
                      <span className={styles.serendipityVenue}>
                        {[
                          serendipity.venue.trim(),
                          serendipity.year ? String(serendipity.year) : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </div>
                </div>

                <div className={styles.serendipityGrid}>
                  {serendipity.whyReadZh.trim() && (
                    <div className={styles.serendipityBlock}>
                      <span className={styles.serendipityBlockLabel}>
                        {serendipity.reading
                          ? t("labelCoreMechanism")
                          : t("labelWhyRead")}
                      </span>
                      <p>
                        {serendipity.reading?.breakthroughMechanism ??
                          serendipity.whyReadZh}
                      </p>
                    </div>
                  )}
                  {serendipity.crossDomainInsightZh.trim() && (
                    <div className={styles.serendipityBlock}>
                      <span className={styles.serendipityBlockLabel}>
                        {serendipity.reading
                          ? t("labelTransferIdea")
                          : t("labelCrossDomain")}
                      </span>
                      <p>
                        {serendipity.reading?.transferIdea ??
                          serendipity.crossDomainInsightZh}
                      </p>
                    </div>
                  )}
                  {!serendipity.reading && serendipity.sharpTakeZh.trim() && (
                    <div
                      className={`${styles.serendipityBlock} ${styles.serendipityBlockSharp}`}
                    >
                      <span className={styles.serendipityBlockLabel}>
                        {t("labelSharpTake")}
                      </span>
                      <p>{serendipity.sharpTakeZh}</p>
                    </div>
                  )}
                </div>

                {swapError && (
                  <InlineError message={swapError} retry={handleSwapSerendipity} disabled={swappingSerendipity || savingSerendipity} />
                )}
                {failedSave === serendipity.day && (
                  <InlineError message={t("saveSerendipityFailedToast")} retry={() => void handleSaveSerendipity(serendipity)} />
                )}
                <div className={styles.serendipityActions}>
                  <button
                    type="button"
                    className={
                      serendipity.savedPaperId ? "secondary" : "primary"
                    }
                    disabled={
                      savingSerendipity ||
                      swappingSerendipity ||
                      Boolean(serendipity.savedPaperId)
                    }
                    data-serendipity-save-btn="true"
                    data-saved={serendipity.savedPaperId ? "true" : "false"}
                    onClick={() => void handleSaveSerendipity(serendipity)}
                  >
                    {savingSerendipity ? (
                      <LoaderCircle size={13} className="animate-spin" />
                    ) : serendipity.savedPaperId ? null : (
                      <Bookmark size={13} />
                    )}
                    {serendipity.savedPaperId
                      ? t("savedCheckBtn")
                      : t("saveToLibraryBtn")}
                  </button>

                  <a
                    href={serendipity.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="secondary"
                    data-serendipity-ext-link="true"
                  >
                    {t("readOriginalBtn")}
                  </a>
                </div>
              </section>
            )}

            <section
              className={styles.newsSection}
              aria-label={
                isViewingToday ? t("newsSectionToday") : t("newsSectionArchive")
              }
              data-news-section="true"
            >
              <header className={styles.masthead} data-news-masthead="true">
                <h2 className={styles.title}>
                  {isViewingToday
                    ? t("newsSectionToday")
                    : t("newsSectionArchive")}
                </h2>
                <div className={styles.mastheadTop}>
                  {isViewingToday && isSingleInitialNewBatch && (
                    <span
                      className={styles.freshBatchTag}
                      data-news-fresh-batch="true"
                    >
                      {t("freshTodayTag")}
                    </span>
                  )}
                  {isViewingToday &&
                    items.length > 0 &&
                    payload?.generatedAt &&
                    (() => {
                      const fallbackNow =
                        freshnessClock ??
                        Date.parse(payload.lastCheckedAt || payload.generatedAt);
                      const freshness = formatNewsFreshness(
                        {
                          generatedAt: payload.generatedAt,
                          contentUpdatedAt: payload.contentUpdatedAt,
                          lastCheckedAt: payload.lastCheckedAt,
                          staleReason: payload.staleReason,
                          itemCount: items.length,
                        },
                        fallbackNow,
                        locale,
                      );
                      return (
                        <>
                          <span
                            className={styles.generatedText}
                            data-news-freshness="true"
                            data-freshness-separated={
                              freshness.separated ? "true" : "false"
                            }
                          >
                            {freshness.summaryText}
                          </span>
                          {(offline || freshness.staleReason || checkFailed) && (
                            <span
                              className={styles.staleHint}
                              data-news-stale-reason="true"
                            >
                              {offline || checkFailed
                                ? t("showingCached")
                                : freshness.staleReason === "暂无新入选文章"
                                  ? t("noNewStories")
                                  : freshness.staleReason}
                            </span>
                          )}
                        </>
                      );
                    })()}

                  {isViewingToday && (
                    <div ref={scheduleRef} className={styles.scheduleWrap}>
                      <button
                        type="button"
                        className={styles.schedulePill}
                        aria-expanded={scheduleOpen}
                        data-news-schedule-pill="true"
                        data-enabled={scheduleActive ? "true" : "false"}
                        disabled={!scheduleRes.data}
                        onClick={() => {
                          if (!scheduleRes.data?.supported) void scheduleRes.mutate();
                          else setScheduleOpen((v) => !v);
                        }}
                      >
                        <Clock size={12} aria-hidden="true" />
                        <span>
                          {!scheduleRes.data
                            ? t("scheduleLoading")
                            : !scheduleRes.data.supported
                              ? t("scheduleRetry")
                              : scheduleActive
                                ? t("scheduleActiveLabel", {
                                    slots: scheduleConfig.slots.join(" · "),
                                  })
                                : t(scheduleConfig.enabled ? "scheduleRuntimePaused" : "schedulePausedLabel")}
                        </span>
                      </button>

                      {scheduleOpen && scheduleRes.data?.supported && (
                        <FloatingPanel
                          anchor={scheduleRef}
                          align="end"
                          onDismiss={() => setScheduleOpen(false)}
                          className={styles.schedulePopover}
                          role="region"
                          aria-label={t("schedulePopoverAria")}
                          data-news-schedule-popover="true"
                        >
                          <div className={styles.schedulePopoverHead}>
                            <div>
                              <strong>{t("schedulePopoverTitle")}</strong>
                              <small>{t(scheduleRes.data.runtimeDisabled ? "scheduleRuntimePaused" : "schedulePopoverSub")}</small>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-label={t("scheduleToggleAria")}
                              aria-checked={scheduleConfig.enabled}
                              disabled={savingSchedule}
                              className="switch"
                              onClick={() =>
                                void saveSchedule({
                                  enabled: !scheduleConfig.enabled,
                                })
                              }
                            />
                          </div>

                          <div className={styles.slotChips}>
                            {scheduleConfig.slots.map((slot) => (
                              <span key={slot} className={styles.slotChip}>
                                <span>{slot}</span>
                                <button
                                  type="button"
                                  className={styles.slotRemoveBtn}
                                  aria-label={t("removeSlotAria", { slot })}
                                  disabled={savingSchedule}
                                  onClick={() => removeScheduleSlot(slot)}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            ))}
                          </div>

                          <div className={styles.slotAddRow}>
                            <input
                              type="time"
                              aria-label={t("addSlotAria")}
                              value={newSlot}
                              onChange={(e) => {
                                setNewSlot(e.target.value);
                                setScheduleError(undefined);
                              }}
                              className={styles.slotTimeInput}
                            />
                            <button
                              type="button"
                              className="secondary"
                              disabled={savingSchedule || !newSlot}
                              onClick={addScheduleSlot}
                            >
                              <Plus size={13} />
                              {t("addSlotBtn")}
                            </button>
                          </div>
                          {scheduleError?.patch ? (
                            <InlineError
                              message={scheduleError.message}
                              retry={() => scheduleError.patch && void saveSchedule(scheduleError.patch)}
                              disabled={savingSchedule}
                            />
                          ) : scheduleError && <small role="alert">{scheduleError.message}</small>}
                        </FloatingPanel>
                      )}
                    </div>
                  )}
                </div>
              </header>

              {isViewingToday && payload && payload.failedSources.length > 0 && (
                <details className={styles.partialNote}>
                  <summary>
                    <Info size={14} aria-hidden="true" />
                    {t(
                      allSourcesFailed(payload)
                        ? "allSourcesSummary"
                        : "partialSourcesSummary",
                      { count: payload.failedSources.length },
                    )}
                  </summary>
                  <ul>
                    {payload.failedSources.map((source) => (
                      <li key={source}>{localizeSourceName(source, locale)}</li>
                    ))}
                  </ul>
                </details>
              )}

              {checking || (showSkeleton && !offline && !checkFailed && items.length === 0) ? (
                <div className={styles.emptyArchiveCard}>
                  {showSkeleton && <ListSkeleton />}
                </div>
              ) : !payload || items.length === 0 ? (
                <div className={styles.emptyArchiveCard}>
                  <Empty
                    variant="compact"
                    icon={<Newspaper size={36} className="accent" />}
                    title={
                      isViewingToday
                        ? offline
                          ? t("sourcesUnavailable")
                          : checkFailed ? t("errorEmptyTitle") : t("emptyTodayTitle")
                        : t("emptyArchiveTitle", { day: activeDay })
                    }
                    description={
                      isViewingToday
                        ? offline
                          ? t("noSavedBriefing")
                          : checkFailed ? t("errorEmptyDesc") : t("emptyTodayDesc")
                        : t("emptyArchiveDesc")
                    }
                  >
                    {isViewingToday ? (
                      refreshing ? (
                        <button
                          type="button"
                          className="secondary"
                          data-news-cancel-refresh="true"
                          onClick={handleCancelRefresh}
                        >
                          <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
                          <span>{t("refreshingStatus")}</span>
                          <span>· {t("cancelRefreshBtn")}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="primary"
                          disabled={checkingToday}
                          onClick={() => void handleRefresh()}
                        >
                          <RefreshIcon pending={checkingToday} />
                          {t("refreshBtn")}
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setSelectedDay("")}
                      >
                        {t("backToTodayBtn")}
                      </button>
                    )}
                  </Empty>
                </div>
              ) : (
                <>
                  <div
                    className={styles.kindStrip}
                    role="group"
                    aria-label={t("kindFilterAria")}
                    data-news-kind-strip="true"
                  >
                    {newsKindFilters.map((kind) => {
                      const count =
                        kind.id === "all" ? items.length : kindCounts[kind.id];
                      return (
                        <button
                          key={kind.id}
                          type="button"
                          className={styles.kindPill}
                          aria-pressed={selectedKind === kind.id}
                          data-news-kind-filter={kind.id}
                          onClick={() => {
                            setSelectedKind(kind.id);
                            if (kind.id === "all") setSelectedCategory("all");
                          }}
                        >
                          <span>{kind.label}</span>
                          <span className={styles.catCount}>{count}</span>
                        </button>
                      );
                    })}
                    {categories.length > 1 && (
                      <Select
                        size="md"
                        variant="pill"
                        active={activeCategory !== "all"}
                        aria-label={t("categoryFilterAria")}
                        value={activeCategory}
                        onChange={(event) =>
                          setSelectedCategory(event.target.value)
                        }
                      >
                        <option value="all">{t("allChannelsOption")}</option>
                        {categories.map(([category, count]) => (
                          <option key={category} value={category}>
                            {t("categoryOptionItem", {
                              category: localizeCategory(category, locale),
                              count,
                            })}
                          </option>
                        ))}
                      </Select>
                    )}
                  </div>

                  {visibleItems.length === 0 ? (
                    <div className={styles.emptyArchiveCard}>
                      <Empty
                        icon={<Newspaper size={32} className="accent" />}
                        title={t("emptyFilteredTitle")}
                        description={t("emptyFilteredDesc")}
                      >
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            setSelectedKind("all");
                            setSelectedCategory("all");
                          }}
                        >
                          {t("resetFiltersBtn")}
                        </button>
                      </Empty>
                    </div>
                  ) : (
                    <ol
                      className={styles.newsList + " folio-reveal"}
                      aria-label={
                        isViewingToday
                          ? t("newsListTodayAria")
                          : t("newsListArchiveAria")
                      }
                      data-news-list="true"
                    >
                      {visibleItems.map((item) => {
                        const dateLabel =
                          item.publishedAt?.slice(0, 10) ?? payload.day;
                        const effectiveAction =
                          localActions[item.id] ?? item.userAction ?? null;
                        const isLiked = effectiveAction === "like";
                        const isDismissed = effectiveAction === "dismiss";
                        const resolvedKind = item.newsKind ?? null;
                        const showUnreadDot =
                          isViewingToday &&
                          item.isNew &&
                          !isSingleInitialNewBatch;
                        const primaryTag =
                          item.conferenceTag?.trim() ||
                          (item.category?.trim()
                            ? localizeCategory(item.category.trim(), locale)
                            : null) ||
                          (resolvedKind
                            ? newsKindBadgeLabels[resolvedKind]
                            : null);
                        const isConferencePrimary = Boolean(
                          item.conferenceTag?.trim(),
                        );
                        const metaLine = [
                          localizeSourceName(item.sourceName, locale),
                          item.batchSlot
                            ? t("batchSupplement", { slot: item.batchSlot })
                            : null,
                          dateLabel,
                        ]
                          .filter(Boolean)
                          .join(" · ");

                        const displayHeadline = en
                          ? (item.headlineEn?.trim() || item.headlineZh)
                          : item.headlineZh;
                        const displaySummary = en
                          ? (item.summaryEn?.trim() ||
                            item.evidence?.summaryEn?.trim() ||
                            item.summaryZh?.trim() ||
                            null)
                          : item.summaryZh?.trim() || null;
                        const displayCommentary = en
                          ? (item.commentaryEn?.trim() ||
                            item.commentaryZh?.trim() ||
                            null)
                          : item.commentaryZh?.trim() || null;

                        return (
                          <li
                            key={item.id}
                            className={styles.newsItem}
                            data-news-card="true"
                            data-news-id={item.id}
                            data-news-kind={
                              resolvedKind ?? resolveItemKind(item)
                            }
                            data-dismissed={isDismissed ? "true" : undefined}
                          >
                            <div className={styles.newsBody}>
                              {failedFeedback[item.id] && (
                                <InlineError message={t("feedbackFailedToast")} retry={() => void handleFeedback(item.id, failedFeedback[item.id])} />
                              )}
                              <div className={styles.newsTopRow}>
                                {primaryTag && (
                                  <span
                                    className={styles.metaTag}
                                    data-news-meta-tag="true"
                                    data-conference-tag={
                                      isConferencePrimary ? "true" : undefined
                                    }
                                  >
                                    {isConferencePrimary && (
                                      <Award size={11} aria-hidden="true" />
                                    )}
                                    {primaryTag}
                                  </span>
                                )}
                                <span className={styles.metaLine}>
                                  {metaLine}
                                </span>
                                {item.personalizedReason?.trim() && (
                                  <span
                                    className={styles.metaReason}
                                    data-personalized-reason="true"
                                  >
                                    · {item.personalizedReason}
                                  </span>
                                )}
                              </div>

                              <h3 className={styles.headline}>
                                {showUnreadDot && (
                                  <span
                                    className={styles.newDot}
                                    data-news-new-badge="true"
                                    aria-label={t("newTodayAria")}
                                    title={t("newTodayAria")}
                                  />
                                )}
                                <span>{displayHeadline}</span>
                              </h3>

                              {displaySummary && (
                                <p className={styles.summary}>
                                  {displaySummary}
                                </p>
                              )}

                              {displayCommentary && (
                                <div
                                  className={styles.commentaryStrip}
                                  data-news-commentary="true"
                                >
                                  <span className={styles.commentaryBadge}>
                                    <MessageSquareQuote
                                      size={11}
                                      aria-hidden="true"
                                    />
                                    {t("commentaryBadge")}
                                  </span>
                                  <p className={styles.commentaryText}>
                                    {displayCommentary}
                                  </p>
                                </div>
                              )}
                            </div>

                            <div className={styles.itemActions}>
                              <div
                                className={styles.feedbackGroup}
                                role="group"
                                aria-label={t("feedbackGroupAria")}
                              >
                                <button
                                  type="button"
                                  className={styles.feedbackBtn}
                                  aria-label={t("likeAria", {
                                    title: displayHeadline,
                                  })}
                                  aria-pressed={isLiked}
                                  data-news-like={item.id}
                                  data-active={isLiked ? "true" : undefined}
                                  title={t("likeTitle")}
                                  onClick={() =>
                                    void handleFeedback(item.id, "like")
                                  }
                                >
                                  <ThumbsUp size={13} />
                                </button>
                                <button
                                  type="button"
                                  className={styles.feedbackBtn}
                                  aria-label={t("dismissAria", {
                                    title: displayHeadline,
                                  })}
                                  aria-pressed={isDismissed}
                                  data-news-dismiss={item.id}
                                  data-active={isDismissed ? "true" : undefined}
                                  title={t("dismissTitle")}
                                  onClick={() =>
                                    void handleFeedback(item.id, "dismiss")
                                  }
                                >
                                  <ThumbsDown size={13} />
                                </button>
                              </div>

                              <a
                                href={item.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className={styles.extLink}
                                data-news-source-link={item.id}
                                aria-label={t("sourceLinkAria", {
                                  title: displayHeadline,
                                })}
                                onClick={() => recordClick(item.id)}
                              >
                                {t("sourceLinkText")}
                                <ArrowUpRight size={13} />
                              </a>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </>
              )}
            </section>
          </div>
        </div>
      )}
    </>
  );
}
