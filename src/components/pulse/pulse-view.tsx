"use client";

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
  RefreshCw,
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
import { ToolbarPortal } from "../layout/toolbar-portal";
import { libraryFetch } from "../api";
import { Empty, Loading, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import styles from "./pulse.module.css";

const CATEGORY_ORDER = [
  "学术圈热议",
  "模型与架构",
  "大厂与产业",
  "算力与芯片",
  "应用与实践",
  "开源社区",
];

type NewsKindFilter = "all" | NewsKind;

const NEWS_KIND_FILTERS: Array<{ id: NewsKindFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "community", label: "社区热议" },
  { id: "conference", label: "顶会 & Best Paper" },
  { id: "industry", label: "行业动态" },
  { id: "official", label: "官方发布" },
];

const NEWS_KIND_BADGE_LABELS: Record<NewsKind, string> = {
  community: "社区热议",
  conference: "顶会动态",
  industry: "行业动态",
  official: "官方发布",
};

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

// V6-compatible permissive parser so UI seamlessly accepts both V5 and V6 Wave 2B payloads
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
    summaryZh: z.string().nullable().optional().default(null),
    commentaryZh: z.string().nullish(),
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
  z.object({
    paper: serendipityPaper.nullable(),
    reading: readingSchema.optional(),
  }).transform(({ paper, reading }) => paper && { ...paper, reading }),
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

/**
 * Compute milliseconds until the next scheduled Shanghai slot + grace delay
 * (default 45s after the slot so the backend cache write finishes first).
 */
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
): {
  summaryText: string;
  staleReason: string | null;
  separated: boolean;
} {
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
      elapsedSinceCheck >= -30_000 && elapsedSinceCheck < JUST_CHECKED_WINDOW_MS
        ? "刚刚检查"
        : `${formatGeneratedTime(checkedIso)} 检查`;
    return {
      summaryText: `内容更新 ${contentTime} · ${checkedLabel} · 精选 ${input.itemCount} 条`,
      staleReason,
      separated: true,
    };
  }

  return {
    summaryText: `更新于 ${contentTime} · 精选 ${input.itemCount} 条`,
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

async function fetchNewsSafe(
  url: string,
  signal?: AbortSignal,
): Promise<{
  payload: V6NewsResponse | null;
  unavailable: boolean;
}> {
  const res = await libraryFetch(url, signal ? { signal } : undefined);
  if (res.status === 404) {
    return { payload: null, unavailable: true };
  }
  if (!res.ok) {
    throw new Error("无法加载学术与 AI 圈热点快报");
  }
  const parsed = v6NewsResponseSchema.parse(await res.json());
  return { payload: parsed, unavailable: false };
}

async function fetchSerendipitySafe(
  url: string,
  signal?: AbortSignal,
): Promise<SerendipityPaper | null> {
  try {
    const res = await libraryFetch(url, signal ? { signal } : undefined);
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
}> {
  try {
    const res = await libraryFetch("/api/news/schedule");
    if (!res.ok) return { config: DEFAULT_SCHEDULE, supported: false };
    const parsed = newsScheduleConfig.safeParse(await res.json());
    return parsed.success
      ? { config: parsed.data, supported: true }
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
  const toast = useToast();
  const { mutate: revalidateGlobal } = useSWRConfig();

  const todayStr = useSyncExternalStore(
    subscribeToShanghaiDay,
    getShanghaiDay,
    () => "",
  );
  const yesterdayStr = offsetDay(todayStr, 1);
  const twoDaysAgoStr = offsetDay(todayStr, 2);

  // Empty string means "default / today"
  const [selectedDay, setSelectedDay] = useState<string>("");
  const [selectedKind, setSelectedKind] = useState<NewsKindFilter>("all");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [refreshing, setRefreshing] = useState(false);

  // Serendipity action states
  const [swappingSerendipity, setSwappingSerendipity] = useState(false);
  const [savingSerendipity, setSavingSerendipity] = useState(false);

  // Optimistic local interaction states (like / dismiss)
  const [localActions, setLocalActions] = useState<
    Record<string, "click" | "like" | "dismiss">
  >({});

  // Popover states
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [resettingPrefs, setResettingPrefs] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [newSlot, setNewSlot] = useState("");

  const prefsRef = useRef<HTMLDivElement>(null);
  const scheduleRef = useRef<HTMLDivElement>(null);
  const feedbackBusyRef = useRef<Set<string>>(new Set());
  const lastFetchedAtRef = useRef<number>(0);
  const silentSyncingRef = useRef(false);
  const [freshnessClock, setFreshnessClock] = useState<number | null>(null);

  const activeDay = selectedDay || todayStr;
  const isViewingToday = activeDay === todayStr;
  const newsUrl = activeDay ? newsKey(activeDay) : null;
  const serendipityUrl = activeDay ? serendipityKey(activeDay) : null;

  const newsAbortRef = useRef<AbortController | null>(null);
  const serendipityAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      newsAbortRef.current?.abort();
      serendipityAbortRef.current?.abort();
    };
  }, []);

  const { data, error, isLoading, mutate } = useSWR(
    newsUrl,
    (url: string) => {
      newsAbortRef.current?.abort();
      const controller = new AbortController();
      newsAbortRef.current = controller;
      return fetchNewsSafe(url + "&cachedOnly=1", controller.signal);
    },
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
  const refreshedDay = useRef("");
  useEffect(() => {
    if (
      !newsUrl ||
      !isViewingToday ||
      !data ||
      data.unavailable ||
      refreshedDay.current === activeDay
    )
      return;
    const needsFresh =
      !data.payload ||
      data.payload.day !== activeDay ||
      data.payload.items.length === 0;
    refreshedDay.current = activeDay;
    const controller = new AbortController();
    if (needsFresh) {
      let active = true;
      const startFrame = requestAnimationFrame(() => {
        if (active) setBgRefreshing(true);
      });
      void revalidateGlobal(newsUrl, fetchNewsSafe(newsUrl, controller.signal), {
        revalidate: false,
      })
        .catch(() => {})
        .finally(() => {
          cancelAnimationFrame(startFrame);
          if (active) setBgRefreshing(false);
        });
      return () => {
        active = false;
        controller.abort();
        cancelAnimationFrame(startFrame);
        // Changing days or receiving new data can dispose this effect
        // before the request's finally handler gets to hide the spinner.
        setBgRefreshing(false);
      };
    }
    void revalidateGlobal(newsUrl, fetchNewsSafe(newsUrl, controller.signal), {
      revalidate: false,
    }).catch(() => {});
    return () => controller.abort();
  }, [newsUrl, isViewingToday, data, activeDay, revalidateGlobal]);
  const serendipityRes = useSWR(
    serendipityUrl,
    (url: string) => {
      serendipityAbortRef.current?.abort();
      const controller = new AbortController();
      serendipityAbortRef.current = controller;
      return fetchSerendipitySafe(url, controller.signal);
    },
    {
      shouldRetryOnError: false,
    },
  );
  const datesRes = useSWR("/api/news/dates", fetchArchiveDatesSafe, {
    shouldRetryOnError: false,
  });
  const scheduleRes = useSWR("/api/news/schedule", fetchScheduleSafe, {
    shouldRetryOnError: false,
  });
  const prefsRes = useSWR("/api/news/preferences", fetchPrefsSafe, {
    shouldRetryOnError: false,
  });

  // Live refresh when the Harness Assistant mutates news/pulse state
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

  useEffect(() => {
    if (!prefsOpen) return;
    function onDown(e: MouseEvent) {
      if (!prefsRef.current?.contains(e.target as Node)) setPrefsOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setPrefsOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [prefsOpen]);

  useEffect(() => {
    if (!scheduleOpen) return;
    function onDown(e: MouseEvent) {
      if (!scheduleRef.current?.contains(e.target as Node)) {
        setScheduleOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setScheduleOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [scheduleOpen]);

  const payload = data?.payload?.day === activeDay ? data.payload : null;
  const serendipity =
    serendipityRes.data?.day === activeDay ? serendipityRes.data : null;
  const archiveDates = useMemo(() => datesRes.data ?? [], [datesRes.data]);
  const archiveCountMap = useMemo(
    () => new Map(archiveDates.map((d) => [d.day, d.count])),
    [archiveDates],
  );
  const scheduleConfig = scheduleRes.data?.config ?? DEFAULT_SCHEDULE;
  const prefsProfile = prefsRes.data?.profile ?? EMPTY_PREFS;
  const scheduleSlotsKey = scheduleConfig.slots.join(",");

  // Same-day slot-aligned silent read-only sync (`cachedOnly=1`) + visibility revalidation (>5 min)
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
      if (!scheduleConfig.enabled) return;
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
    scheduleConfig.enabled,
    scheduleSlotsKey,
  ]);

  // Clean editorial cap <= 10 items sorted by rank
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

  // If every item on the page came from a single initial batch (same batchSlot),
  // show a calm masthead badge instead of 10 loud identical red NEW stickers.
  const isSingleInitialNewBatch = useMemo(() => {
    if (items.length <= 1) return false;
    if (!items.every((it) => it.isNew)) return false;
    const distinctSlots = new Set(items.map((it) => it.batchSlot ?? ""));
    return distinctSlots.size <= 1;
  }, [items]);

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await libraryFetch("/api/news/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.status === 404) {
        toast("学术圈快报接口尚未就绪，请稍后再试", true);
        return;
      }
      const parsed = v6NewsResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        const fresh = parsed.data;
        const now = Date.now();
        lastFetchedAtRef.current = now;
        setFreshnessClock(now);
        // The user can change dates while the request is pending. Only a view
        // subscribed to the response day receives its data.
        await revalidateGlobal(
          newsKey(fresh.day),
          { payload: fresh, unavailable: false },
          { revalidate: false },
        );
      }
      if (!res.ok || !parsed.success) {
        toast("更新快报失败，请稍后重试", true);
        return;
      }
      void datesRes.mutate();
      toast(
        `已更新 ${parsed.data.day} 快报（精选 ${parsed.data.items.length} 条）`,
      );
    } catch {
      toast("更新快报失败，请稍后重试", true);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSwapSerendipity() {
    if (swappingSerendipity || savingSerendipity) return;
    setSwappingSerendipity(true);
    try {
      const res = await libraryFetch("/api/news/serendipity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
      if (!res.ok) {
        toast("换一篇破茧文章暂时不可用，请稍后重试", true);
        return;
      }
      const parsed = serendipityEnvelopeSchema.safeParse(await res.json());
      if (parsed.success && parsed.data) {
        await revalidateGlobal(serendipityKey(parsed.data.day), parsed.data, {
          revalidate: false,
        });
        toast(parsed.data.title === serendipity?.title
          ? "暂时没有新的原创研究，已保留当前文章"
          : "已为你更换今日破茧一文");
      } else {
        await revalidateGlobal(serendipityKey(activeDay));
      }
    } catch {
      toast("换一篇破茧文章失败，请稍后重试", true);
    } finally {
      setSwappingSerendipity(false);
    }
  }

  async function handleSaveSerendipity(paper: SerendipityPaper) {
    if (savingSerendipity || paper.savedPaperId) return;
    setSavingSerendipity(true);
    try {
      const res = await libraryFetch("/api/news/serendipity/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day: paper.day }),
      });
      if (!res.ok) {
        toast("收藏破茧文章失败，请稍后重试", true);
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
      toast("已收藏到我的文献");
    } catch {
      toast("收藏破茧文章失败，请稍后重试", true);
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
      if (parsed.success && parsed.data.profile) {
        void prefsRes.mutate(
          { profile: parsed.data.profile, supported: true },
          { revalidate: false },
        );
      }
      if (action === "dismiss") {
        toast("以后少推此类热点");
      } else {
        toast("已记录偏好，后续将优先推送此类热点");
      }
    } catch {
      setLocalActions((prev) => {
        const next = { ...prev };
        if (previousAction === undefined) delete next[itemId];
        else next[itemId] = previousAction;
        return next;
      });
      toast("记录偏好失败，请稍后重试", true);
    } finally {
      feedbackBusyRef.current.delete(itemId);
    }
  }

  async function handleResetPreferences() {
    if (resettingPrefs) return;
    setResettingPrefs(true);
    try {
      const res = await libraryFetch("/api/news/preferences", { method: "DELETE" });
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
        toast("已重置热点阅读偏好");
      } else if (res.status === 404) {
        await prefsRes.mutate(
          { profile: EMPTY_PREFS, supported: false },
          { revalidate: false },
        );
        toast("已重置本地偏好状态");
      } else {
        toast("重置偏好失败，请稍后重试", true);
      }
    } catch {
      toast("重置偏好失败，请稍后重试", true);
    } finally {
      setResettingPrefs(false);
    }
  }

  async function saveSchedule(
    patch: Partial<Pick<NewsScheduleConfig, "enabled" | "slots">>,
  ) {
    if (savingSchedule) return;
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
      if (res.status === 404) {
        await scheduleRes.mutate(
          {
            config: { ...scheduleConfig, ...nextPayload },
            supported: false,
          },
          { revalidate: false },
        );
        toast("定时更新计划已暂存");
        return;
      }
      if (!res.ok) {
        toast("保存定时更新计划失败，请稍后重试", true);
        return;
      }
      const parsed = newsScheduleConfig.safeParse(await res.json());
      if (parsed.success) {
        await scheduleRes.mutate(
          { config: parsed.data, supported: true },
          { revalidate: false },
        );
      }
      toast(
        patch.enabled !== undefined
          ? nextPayload.enabled
            ? "每日多时段快报定时更新已开启"
            : "每日多时段快报定时更新已暂停"
          : "每日快报更新时段已保存",
      );
    } catch {
      toast("保存定时更新计划失败，请稍后重试", true);
    } finally {
      setSavingSchedule(false);
    }
  }

  function addScheduleSlot() {
    const cleaned = newSlot.trim();
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cleaned)) {
      toast("请输入有效时段（如 09:00 或 21:00）", true);
      return;
    }
    if (scheduleConfig.slots.includes(cleaned)) {
      setNewSlot("");
      return;
    }
    if (scheduleConfig.slots.length >= 8) {
      toast("最多可设置 8 个每日更新时段", true);
      return;
    }
    const nextSlots = [...scheduleConfig.slots, cleaned].sort();
    setNewSlot("");
    void saveSchedule({ slots: nextSlots });
  }

  function removeScheduleSlot(slot: string) {
    if (scheduleConfig.slots.length <= 1) {
      toast("至少保留一个每日更新时段", true);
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
      aria-label="每日热点归档切换"
      data-news-archive-bar="true"
    >
      <div className={styles.archivePills}>
        {[
          { day: "", realDay: todayStr, label: "今天" },
          { day: yesterdayStr, realDay: yesterdayStr, label: "昨天" },
          { day: twoDaysAgoStr, realDay: twoDaysAgoStr, label: "前天" },
        ].map((opt) => {
          const active =
            opt.day === "" ? isViewingToday : selectedDay === opt.day;
          const cnt = archiveCountMap.get(opt.realDay);
          return (
            <button
              key={opt.label}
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
            aria-label="选择历史归档日期"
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
            <option value="">历史归档 ({otherArchiveDays.length} 天)</option>
            {otherArchiveDays.map((d) => (
              <option key={d.day} value={d.day}>
                {d.day}（{d.count} 条）
              </option>
            ))}
          </Select>
        )}

        <label className={styles.datePickerWrap} title="按日期查看历史归档">
          <Calendar size={13} aria-hidden="true" />
          <span className={styles.dateDisplay} data-date-display="true">
            {activeDay}
          </span>
          <input
            type="date"
            aria-label="按日期查看热点归档"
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
              我的热点偏好
              {prefsProfile.totalInteractions > 0 && (
                <span className={styles.prefBadgeCount}>
                  {prefsProfile.totalInteractions}
                </span>
              )}
            </button>

            {prefsOpen && (
              <div
                className={styles.prefsPopover}
                role="region"
                aria-label="我的热点偏好"
                data-news-prefs-popover="true"
              >
                <div className={styles.prefsHeader}>
                  <div>
                    <strong>我的热点偏好</strong>
                    <small>
                      {prefsProfile.totalInteractions > 0
                        ? `已学习 ${prefsProfile.totalInteractions} 次点击与反馈`
                        : "尚未积累足够阅读反馈"}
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
                    重置偏好
                  </button>
                </div>

                {prefsProfile.topCategories.length === 0 &&
                prefsProfile.topKeywords.length === 0 ? (
                  <p className={styles.prefsEmpty}>
                    点击「原文」或使用卡片右侧的点赞 / 减少推荐，openFOLIO
                    会自动学习你最关心的学术与 AI 领域。
                  </p>
                ) : (
                  <>
                    {prefsProfile.topCategories.length > 0 && (
                      <div className={styles.prefsSection}>
                        <span className={styles.prefsSectionTitle}>
                          偏好频道权重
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
                                  <span>{cat.category}</span>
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
                          高频关注关键词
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
              </div>
            )}
          </div>

          <button
            type="button"
            className="secondary"
            disabled={refreshing || data?.unavailable}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw className={refreshing ? "animate-spin" : ""} />
            更新快报
          </button>
        </div>
      </ToolbarPortal>

      {!todayStr ? (
        <Loading />
      ) : error && !serendipity ? (
        <Empty
          icon={<Flame size={36} className="accent" />}
          title="暂时无法加载学术热点快报"
          description="请稍后点击重试或更新快报。"
        >
          <button
            type="button"
            className="secondary"
            onClick={() => void mutate()}
          >
            重试
          </button>
        </Empty>
      ) : data?.unavailable && !serendipity ? (
        <Empty
          icon={<Newspaper size={38} className="accent" />}
          title="今日学术与前沿快报正在准备中"
          description="每日精选 ≤ 10 条一句话学术与前沿动态，快报服务就绪后自动呈现。"
        />
      ) : (
        <div className={styles.scroll}>
          <div className={styles.container}>
            {/* Daily Archive Date Switcher */}
            {archiveBar}

            {/* Daily Serendipity Feature Card («今日破茧一文») above Academic News */}
            {serendipity && (
              <section
                className={styles.serendipityCard}
                aria-label={isViewingToday ? "今日破茧一文" : "当日破茧一文"}
                data-serendipity-card="true"
              >
                <div className={styles.serendipityTop}>
                  <div className={styles.serendipityEyebrowGroup}>
                    <span className={styles.serendipityEyebrow}>
                      <Compass size={13} aria-hidden="true" />
                      {isViewingToday ? "今日破茧一文" : "当日破茧一文"}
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
                        {serendipity.reading.originalityType}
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
                      {swappingSerendipity ? "筛选中…" : "换一篇"}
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
                        {serendipity.reading ? "核心原创机制" : "破茧理由"}
                      </span>
                      <p>{serendipity.reading?.breakthroughMechanism ?? serendipity.whyReadZh}</p>
                    </div>
                  )}
                  {serendipity.crossDomainInsightZh.trim() && (
                    <div className={styles.serendipityBlock}>
                      <span className={styles.serendipityBlockLabel}>
                        {serendipity.reading ? "给你的研究启发" : "跨界启发"}
                      </span>
                      <p>{serendipity.reading?.transferIdea ?? serendipity.crossDomainInsightZh}</p>
                    </div>
                  )}
                  {!serendipity.reading && serendipity.sharpTakeZh.trim() && (
                    <div
                      className={`${styles.serendipityBlock} ${styles.serendipityBlockSharp}`}
                    >
                      <span className={styles.serendipityBlockLabel}>锐评</span>
                      <p>{serendipity.sharpTakeZh}</p>
                    </div>
                  )}
                </div>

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
                    {serendipity.savedPaperId ? "已入库 ✓" : "收藏入库"}
                  </button>

                  <a
                    href={serendipity.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="secondary"
                    data-serendipity-ext-link="true"
                  >
                    看原文 ↗
                  </a>
                </div>
              </section>
            )}

            <section
              className={styles.newsSection}
              aria-label={isViewingToday ? "今日学术与前沿热点" : "学术与前沿热点归档"}
              data-news-section="true"
            >
              <header className={styles.masthead} data-news-masthead="true">
              <h2 className={styles.title}>
                {isViewingToday ? "今日学术与前沿热点" : "学术与前沿热点归档"}
              </h2>
              <div className={styles.mastheadTop}>
                {isViewingToday && isSingleInitialNewBatch && (
                  <span
                    className={styles.freshBatchTag}
                    data-news-fresh-batch="true"
                  >
                    今日最新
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
                        {freshness.staleReason && (
                          <span
                            className={styles.staleHint}
                            data-news-stale-reason="true"
                          >
                            {freshness.staleReason}
                          </span>
                        )}
                      </>
                    );
                  })()}

                {/* Multi-Slot Schedule Pill & Inline Editor */}
                {isViewingToday && (
                  <div ref={scheduleRef} className={styles.scheduleWrap}>
                    <button
                      type="button"
                      className={styles.schedulePill}
                      aria-expanded={scheduleOpen}
                      data-news-schedule-pill="true"
                      data-enabled={scheduleConfig.enabled ? "true" : "false"}
                      onClick={() => setScheduleOpen((v) => !v)}
                    >
                      <Clock size={12} aria-hidden="true" />
                      <span>
                        {scheduleConfig.enabled
                          ? `定时更新：${scheduleConfig.slots.join(" · ")}`
                          : "定时更新已暂停"}
                      </span>
                    </button>

                    {scheduleOpen && (
                      <div
                        className={styles.schedulePopover}
                        role="region"
                        aria-label="快报定时更新计划"
                        data-news-schedule-popover="true"
                      >
                        <div className={styles.schedulePopoverHead}>
                          <div>
                            <strong>每日多时段增量补更</strong>
                            <small>按所选时段更新今日要闻</small>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-label="开关每日快报定时更新"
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
                                aria-label={`移除更新时段 ${slot}`}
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
                            aria-label="新增快报更新时段"
                            value={newSlot}
                            onChange={(e) => setNewSlot(e.target.value)}
                            className={styles.slotTimeInput}
                          />
                          <button
                            type="button"
                            className="secondary"
                            disabled={savingSchedule || !newSlot}
                            onClick={addScheduleSlot}
                          >
                            <Plus size={13} />
                            添加时段
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </header>

            {isViewingToday && payload && payload.failedSources.length > 0 && (
              <details className={styles.partialNote}>
                <summary>
                  <Info size={14} aria-hidden="true" />
                  部分快报源暂未响应（{payload.failedSources.length} 个）
                </summary>
                <ul>
                  {payload.failedSources.map((source) => (
                    <li key={source}>{source}</li>
                  ))}
                </ul>
              </details>
            )}

            {isLoading || bgRefreshing ? (
              <div className={styles.emptyArchiveCard}>
                <Loading />
              </div>
            ) : !payload || items.length === 0 ? (
              <div className={styles.emptyArchiveCard}>
                <Empty
                  icon={<Newspaper size={36} className="accent" />}
                  title={
                    isViewingToday
                      ? "今日快报尚未生成"
                      : `${activeDay} 暂无归档快报`
                  }
                  description={
                    isViewingToday
                      ? "点击「更新快报」立即拉取今日精选学术与前沿动态。"
                      : "该日期尚未存档快报，可切换回「今天」或选择其他归档日期。"
                  }
                >
                  {isViewingToday ? (
                    <button
                      type="button"
                      className="primary"
                      disabled={refreshing}
                      onClick={() => void handleRefresh()}
                    >
                      <RefreshCw className={refreshing ? "animate-spin" : ""} />
                      更新快报
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setSelectedDay("")}
                    >
                      回到今天
                    </button>
                  )}
                </Empty>
              </div>
            ) : (
              <>
                {/* News Kind Filter Pills (Community / Conference / Industry / Official) */}
                <div
                  className={styles.kindStrip}
                  role="group"
                  aria-label="新闻来源类型筛选"
                  data-news-kind-strip="true"
                >
                  {NEWS_KIND_FILTERS.map((kind) => {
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
                      aria-label="热点分类筛选"
                      value={activeCategory}
                      onChange={(event) =>
                        setSelectedCategory(event.target.value)
                      }
                    >
                      <option value="all">不限频道</option>
                      {categories.map(([category, count]) => (
                        <option key={category} value={category}>
                          {category}（{count}）
                        </option>
                      ))}
                    </Select>
                  )}
                </div>

                {visibleItems.length === 0 ? (
                  <div className={styles.emptyArchiveCard}>
                    <Empty
                      icon={<Newspaper size={32} className="accent" />}
                      title="当前筛选条件下暂无要闻"
                      description="试试切换回「全部」查看当日完整快报。"
                    >
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setSelectedKind("all");
                          setSelectedCategory("all");
                        }}
                      >
                        重置筛选
                      </button>
                    </Empty>
                  </div>
                ) : (
                  <ol
                    className={styles.newsList}
                    aria-label={
                      isViewingToday ? "今日学术与 AI 圈要闻" : "归档要闻"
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
                        item.category?.trim() ||
                        (resolvedKind
                          ? NEWS_KIND_BADGE_LABELS[resolvedKind]
                          : null);
                      const isConferencePrimary = Boolean(
                        item.conferenceTag?.trim(),
                      );
                      const metaLine = [
                        item.sourceName,
                        item.batchSlot ? `${item.batchSlot} 补充` : null,
                        dateLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ");

                      return (
                        <li
                          key={item.id}
                          className={styles.newsItem}
                          data-news-card="true"
                          data-news-id={item.id}
                          data-news-kind={resolvedKind ?? resolveItemKind(item)}
                          data-dismissed={isDismissed ? "true" : undefined}
                        >
                          <div className={styles.newsBody}>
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
                                  aria-label="今日新增"
                                  title="今日新增"
                                />
                              )}
                              <span>{item.headlineZh}</span>
                            </h3>

                            {item.summaryZh?.trim() && (
                              <p className={styles.summary}>{item.summaryZh}</p>
                            )}

                            {item.commentaryZh?.trim() && (
                              <div
                                className={styles.commentaryStrip}
                                data-news-commentary="true"
                              >
                                <span className={styles.commentaryBadge}>
                                  <MessageSquareQuote
                                    size={11}
                                    aria-hidden="true"
                                  />
                                  锐评
                                </span>
                                <p className={styles.commentaryText}>
                                  {item.commentaryZh}
                                </p>
                              </div>
                            )}
                          </div>

                          <div className={styles.itemActions}>
                            <div
                              className={styles.feedbackGroup}
                              role="group"
                              aria-label="热点偏好反馈"
                            >
                              <button
                                type="button"
                                className={styles.feedbackBtn}
                                aria-label={`喜欢这条热点：${item.headlineZh}`}
                                aria-pressed={isLiked}
                                data-news-like={item.id}
                                data-active={isLiked ? "true" : undefined}
                                title="多看此类热点"
                                onClick={() =>
                                  void handleFeedback(item.id, "like")
                                }
                              >
                                <ThumbsUp size={13} />
                              </button>
                              <button
                                type="button"
                                className={styles.feedbackBtn}
                                aria-label={`少推此类热点：${item.headlineZh}`}
                                aria-pressed={isDismissed}
                                data-news-dismiss={item.id}
                                data-active={isDismissed ? "true" : undefined}
                                title="少推此类热点"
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
                              aria-label={`查看原文：${item.headlineZh}`}
                              onClick={() => recordClick(item.id)}
                            >
                              原文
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
