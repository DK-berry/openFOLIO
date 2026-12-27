"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { z } from "zod";
import {
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Download,
  Plus,
  RefreshCw,
  Search,
  X,
  SlidersHorizontal,
} from "lucide-react";
import {
  apiError,
  directionList,
  harvestedScholar,
  id,
  paper,
  PAPER_IMPORTANCE,
  PAPER_COUNT_URL,
  paperList,
  profile,
  radarItem,
  venueList,
  type PaperImportance,
  type RadarFeedItem,
} from "@/shared";
import {
  RADAR_BACKFILL_COUNT,
  RADAR_LATEST_COUNT,
  RADAR_PAGE_SIZE,
  radarCounts,
} from "@/shared/radar-feed-contract";
import { useRadarPages, type TaggedRadarFeedItem } from "./use-radar-pages";
import { scopedRequest } from "../library/library-session";
import { libraryFetch, request, useResource } from "../api";
import { useDesk } from "../desk/provider";
import { readReturnPoint, saveReturnPoint, forgetReturnPoint } from "../reader/return-point";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { useSyncJobs } from "../sync/sync-context";
import { Empty, LoadError, Loading, useToast } from "../ui/feedback";
import { RadarArt } from "../ui/radar-art";
import { Inspector, QueueEntry, type Action } from "./publication";
import { partitionRows, type ScoreMode } from "./feed-filter";
import { parsePaperStory } from "./story-parser";
import { LowRelevance } from "./low-relevance";
import { SwipeFeed } from "./swipe-feed";
import { useDesktop } from "../settings/desktop";
import styles from "./inbox.module.css";

const VIEW_MODE_KEY = "folio:triage-view-mode";

type ViewMode = "swipe" | "list";
const viewModeListeners = new Set<() => void>();

function subscribeViewMode(listener: () => void) {
  viewModeListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    viewModeListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function getViewModeSnapshot(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_KEY) === "list"
      ? "list"
      : "swipe";
  } catch {
    return "swipe";
  }
}

function setStoredViewMode(mode: ViewMode) {
  try {
    window.localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage errors in restricted environments
  }
  for (const listener of viewModeListeners) listener();
}

const tabs = [
  ["new", "待看"],
  ["saved", "已收藏"],
  ["dismissed", "不看了"],
] as const;

type LatestScope = "latest" | "all";

const scoreModes: Array<[ScoreMode, string]> = [
  ["curated", "默认精选（65 分以上）"],
  ["top", "仅高相关必看（80 分以上）"],
  ["all", "全部论文（含低相关）"],
];

const triageResultSchema = z.object({
  item: radarItem,
  paper: paper.optional(),
  undoPaperId: id.optional(),
  addedScholars: z.array(harvestedScholar).optional(),
});

const enrichResultSchema = z.object({
  ok: z.literal(true),
  item: radarItem,
  mode: z.enum(["llm", "rules"]).optional(),
});

const downloadResultSchema = z.strictObject({
  paper,
  pageCount: z.int().positive(),
  parser: z.enum(["mineru", "docling", "pdftotext", "builtin"]),
});

const reverse = {
  new: "restore",
  saved: "save",
  dismissed: "dismiss",
  snoozed: "snooze",
} as const;

type Undo = {
  item: TaggedRadarFeedItem;
  action: "save" | "dismiss";
  message: string;
  source?: "low";
  undoPaperId?: string;
};

const storyCache = new WeakMap<
  TaggedRadarFeedItem,
  ReturnType<typeof parsePaperStory>
>();

function getCachedPaperStory(item: TaggedRadarFeedItem) {
  let cached = storyCache.get(item);
  if (!cached) {
    cached = parsePaperStory(item);
    storyCache.set(item, cached);
  }
  return cached;
}

export type InboxProps = {
  streamMode?: "latest" | "backfill";
  yearFilter?: string;
  yearRange?: [number, number];
  externalDirection?: string;
  externalVenue?: string;
  controlledViewMode?: "swipe" | "list";
  hideViewModeToggle?: boolean;
  toolbarLeftExtra?: ReactNode;
  topSlot?: ReactNode;
  primaryToolbarAction?: ReactNode;
  onSyncOverride?: () => void;
  syncBusyOverride?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  completionTitle?: string;
  refreshLabel?: string;
};

export function Inbox({
  streamMode = "latest",
  yearFilter,
  yearRange,
  externalDirection,
  externalVenue,
  controlledViewMode,
  hideViewModeToggle = false,
  toolbarLeftExtra,
  topSlot,
  primaryToolbarAction,
  onSyncOverride,
  syncBusyOverride,
  emptyTitle,
  emptyDescription,
  emptyAction,
  completionTitle,
  refreshLabel,
}: InboxProps = {}) {
  const router = useRouter();
  const { session } = useDesk();
  const [origin] = useState(() => {
    const saved=readReturnPoint(session);
    if (saved && saved.route === (streamMode === "backfill" ? "backfill" : "triage")) return saved;
  });
  const restored = useRef(false);
  const { mutate } = useSWRConfig();
  const toast = useToast();
  const { startLatestSync, isSyncingLatest } = useSyncJobs();

  const [latestScope, setLatestScope] = useState<LatestScope>("latest");

  const venues = useResource("/api/venues", venueList);
  const directions = useResource("/api/directions", directionList);
  const profileRes = useResource("/api/profile", profile);
  const desktopRes = useDesktop();
  const isDesktop = Boolean(desktopRes.data?.desktop);
  const autoOnboardingRef = useRef(false);
  const routeStorageKey = `openfolio:inbox-state:${streamMode}`;
  const stateHydratedRef = useRef(false);

  const onboardingCompleted =
    desktopRes.data?.onboardingCompleted ?? profileRes.data?.onboardingCompleted;
  const totalPapersCount =
    desktopRes.data?.totalPapersCount ?? profileRes.data?.totalPapersCount;

  useEffect(() => {
    if (
      streamMode !== "latest" ||
      autoOnboardingRef.current ||
      !isDesktop ||
      onboardingCompleted !== false
    ) {
      return;
    }
    autoOnboardingRef.current = true;
    let dismissed = false;
    try {
      dismissed =
        window.localStorage.getItem("openfolio:onboarding-dismissed") === "1";
    } catch {
      dismissed = false;
    }
    if (!dismissed) {
      window.dispatchEvent(new Event("openfolio:open-onboarding"));
    }
  }, [streamMode, isDesktop, onboardingCompleted]);

  const storedViewMode = useSyncExternalStore(
    subscribeViewMode,
    getViewModeSnapshot,
    () => "swipe" as const,
  );
  const viewMode = controlledViewMode ?? storedViewMode;

  const [status, setStatus] = useState<string>("new");
  const [direction, setDirection] = useState("");
  const [scoreMode, setScoreMode] = useState<ScoreMode>("curated");
  const [lowSelection, setLowSelection] = useState<{
    url: string;
    item: TaggedRadarFeedItem;
  }>();
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [listPage, setListPage] = useState({ url: "", index: 0 });
  const [patches, setPatches] = useState<
    Map<string, Partial<TaggedRadarFeedItem>>
  >(() => new Map());
  const [swipeAnchor, setSwipeAnchor] = useState<string | null>(origin?.item ?? null);
  const keepSwipeAnchor = useCallback((id: string | null) => {
    if (id) setSwipeAnchor(id);
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(origin?.item ?? null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(origin?.detail ?? false);
  const [pending, setPending] = useState(false);
  const [busyPdf, setBusyPdf] = useState(false);
  const [enrichingId, setEnrichingId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [undo, setUndo] = useState<Undo>();

  const [sessionStats, setSessionStats] = useState({ saved: 0, dismissed: 0 });
  const [focusItemId, setFocusItemId] = useState<string | null>(null);
  const [directionFade, setDirectionFade] = useState({
    left: false,
    right: false,
  });

  const queueRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const directionBarRef = useRef<HTMLElement>(null);

  const effectiveDirection = externalDirection ?? direction;
  const venueItems = venues.data;
  const directionItems = directions.data;
  const venueMap = useMemo(
    () => new Map(venueItems?.map((v) => [v.id, v])),
    [venueItems],
  );
  const directionMap = useMemo(
    () => new Map(directionItems?.map((d) => [d.id, d.name])),
    [directionItems],
  );
  const search = debouncedQuery.trim();
  const syncing = syncBusyOverride ?? (isSyncingLatest || seeding);
  const stream = streamMode === "backfill" ? "backfill" : latestScope;
  const curated = status === "new" && scoreMode === "curated";
  const params = new URLSearchParams({
    stream,
    status,
    limit: String(RADAR_PAGE_SIZE),
  });
  if (yearFilter && yearFilter !== "all") params.set("year", yearFilter);
  if (yearRange) {
    params.set("yearFrom", String(yearRange[0]));
    params.set("yearTo", String(yearRange[1]));
  }
  if (effectiveDirection) params.set("directionId", effectiveDirection);
  if (externalVenue) params.set("venueId", externalVenue);
  if (search) {
    params.set("q", search);
    params.set("fields", "1");
  }
  const countsParams = new URLSearchParams(params);
  countsParams.delete("status");
  countsParams.delete("limit");
  countsParams.set("groupStatuses", "1");
  const statusCounts = useSWR(
    `/api/radar/counts?${countsParams}`,
    (path:string) => scopedRequest(session, path, radarCounts),
  );

  if (scoreMode === "top") params.set("minScore", "80");
  if (curated) params.set("curated", "1");
  params.set("arrivalTag", "1");
  const radarUrl = `/api/radar?${params}`;
  const radar = useRadarPages(radarUrl, status !== "new");
  params.delete("curated");
  params.set("relevance", "low");
  const lowUrl = `/api/radar?${params}`;
  const directionCounts = useSWR(
    streamMode === "latest"
      ? `/api/radar/counts?stream=${stream}&status=new&groupDirections=1`
      : null,
    (url: string) => scopedRequest(session, url, radarCounts),
  );
  const scopeRef = useRef(radarUrl);
  useEffect(() => {
    scopeRef.current = radarUrl;
  }, [radarUrl]);

  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedQuery(query), 200);
    return () => clearTimeout(timeout);
  }, [query]);

  // Restore & persist route-level filter/search state across tab switches
  useEffect(() => {
    if (typeof window === "undefined") return;
    let frame = 0;
    try {
      const raw = window.sessionStorage.getItem(routeStorageKey);
      if (raw) {
        const saved = JSON.parse(raw) as {
          session?: string;
          status?: string;
          direction?: string;
          scoreMode?: ScoreMode;
          latestScope?: LatestScope;
          query?: string;
        };
        if (session !== saved.session) {
          stateHydratedRef.current = true;
          return;
        }
        frame = requestAnimationFrame(() => {
          if (origin && !controlledViewMode) setStoredViewMode(origin.mode);
          if (saved.status && ["new", "saved", "dismissed"].includes(saved.status)) {
            setStatus(saved.status);
          }
          if (typeof saved.direction === "string" && externalDirection === undefined) {
            setDirection(saved.direction);
          }
          if (saved.scoreMode && ["curated", "top", "all"].includes(saved.scoreMode)) {
            setScoreMode(saved.scoreMode);
          }
          if (saved.latestScope && ["latest", "all"].includes(saved.latestScope)) {
            setLatestScope(saved.latestScope);
          }
          if (typeof saved.query === "string") {
            setQuery(saved.query);
            setDebouncedQuery(saved.query);
          }
          stateHydratedRef.current = true;
        });
      } else {
        stateHydratedRef.current = true;
      }
    } catch {
      stateHydratedRef.current = true;
    }
    return () => cancelAnimationFrame(frame);
  }, [routeStorageKey, externalDirection, session, origin, controlledViewMode]);

  useEffect(() => {
    if (!stateHydratedRef.current || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        routeStorageKey,
        JSON.stringify({ session, status, direction, scoreMode, latestScope, query }),
      );
    } catch {
      // Ignore sessionStorage errors
    }
  }, [routeStorageKey, session, status, direction, scoreMode, latestScope, query]);

  function patchRadar(id: string, patch: Partial<TaggedRadarFeedItem>) {
    setPatches((previous) => {
      const next = new Map(previous);
      next.set(id, { ...previous.get(id), ...patch });
      return next;
    });
  }

  const pages = radar.data ?? [];
  const requestedIndex = listPage.url === radarUrl ? listPage.index : 0;
  const pageIndex = Math.min(requestedIndex, Math.max(0, pages.length - 1));
  const pageLoading = requestedIndex > pageIndex && !radar.error;
  const {
    error: radarError,
    isValidating,
    setSize,
    mutate: refreshFeed,
  } = radar;
  const { mutate: refreshDirectionCounts } = directionCounts;
  const { mutate: refreshStatusCounts } = statusCounts;
  const hasMore = pages.at(-1)?.meta.hasMore ?? false;
  const loadingMore = Boolean(
    radar.data && radar.size > radar.data.length && !radar.error,
  );
  const loadMore = useCallback(() => {
    if (!hasMore || isValidating || loadingMore || radarError) return;
    void setSize((size) => size + 1).catch(() => {});
  }, [hasMore, loadingMore, radarError, isValidating, setSize]);

  function showListPage(index: number) {
    const needsFetch = index >= pages.length;
    if (pageLoading || index < 0 || (needsFetch && !hasMore)) return;
    setListPage({ url: radarUrl, index });
    setLowSelection(undefined);
    if (needsFetch) void setSize(index + 1).catch(() => {});
    else setSelectedId(null);
  }

  useEffect(() => {
    queueRef.current?.scrollTo({
      top: 0,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [pageIndex, radarUrl, viewMode]);

  useEffect(() => {
    const pages = radar.data;
    if (!origin || restored.current || !pages?.length || !stateHydratedRef.current || isValidating) return;
    const found = pages.findIndex(p => p.items.some(i => i.id===origin.item));
    if (found<0 && hasMore && pages.length<=origin.page+1) {
      loadMore();
      return;
    }
    const frame=requestAnimationFrame(()=>{
      if (found>=0 && viewMode==="list" && found!==pageIndex) {
        setListPage({url:radarUrl,index:found});
        return;
      }
      restored.current=true;
      forgetReturnPoint();
      if (found<0) return;
      if (viewMode==="swipe") setFocusItemId(origin.item);
      else {
        setSelectedId(origin.item);
        const host=queueRef.current;
        const row = host?.querySelector<HTMLElement>(`[data-queue-id="${CSS.escape(origin.item)}"]`);
        if (host && row) host.scrollTo({top:host.scrollTop + row.getBoundingClientRect().top - host.getBoundingClientRect().top - origin.top,behavior:"instant"});
      }
      const body=document.querySelector<HTMLElement>(viewMode==="list" ? "[data-detail-body]" : '[data-active-slide=true] [data-card-body]');
      if (body) body.scrollTop=origin.body;
    });
    return ()=>cancelAnimationFrame(frame);
  }, [origin, radar.data, hasMore, loadMore, isValidating, viewMode, pageIndex,radarUrl]);

  const resetSwipeSession = useCallback(() => {
    setSessionStats({ saved: 0, dismissed: 0 });
    setFocusItemId(null);
  }, [setSessionStats, setFocusItemId]);

  // Refresh feed cleanly when background sync completes or user clicks "立即查看"
  useEffect(() => {
    function handleSyncCompleted() {
      resetSwipeSession();
      setSelectedId(null);
      setPatches(new Map());
      void refreshFeed();
      void refreshDirectionCounts();
      void refreshStatusCounts();
    }
    window.addEventListener("folio:sync-completed", handleSyncCompleted);
    window.addEventListener("folio:view-new-sync", handleSyncCompleted);
    return () => {
      window.removeEventListener("folio:sync-completed", handleSyncCompleted);
      window.removeEventListener("folio:view-new-sync", handleSyncCompleted);
    };
  }, [
    refreshFeed,
    refreshDirectionCounts,
    refreshStatusCounts,
    resetSwipeSession,
  ]);

  // Close filter popover on outside click or Escape
  useEffect(() => {
    if (!filterOpen) return;
    function onDown(e: MouseEvent) {
      if (!filterRef.current?.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setFilterOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [filterOpen]);

  const patch = (row: TaggedRadarFeedItem): TaggedRadarFeedItem => ({
    ...row,
    ...patches.get(row.id),
  });
  const pageOffset = pages
    .slice(0, pageIndex)
    .reduce(
      (offset, page) =>
        offset +
        page.items.filter((item) => patch(item).triageStatus === status).length,
      0,
    );
  const baseRows = (pages[pageIndex]?.items ?? [])
    .map(patch)
    .filter((item) => item.triageStatus === status);
  const loadedRows =
    viewMode === "swipe"
      ? Array.from(
          new Map(
            pages.flatMap((page) => page.items).map((item) => [item.id, item]),
          ).values(),
        )
      : [];
  const swipeBaseRows = loadedRows
    .map(patch)
    .filter((item) => item.triageStatus === status);
  const lowCount = pages[0]?.meta.lowCount ?? 0;

  const listPartition = partitionRows(baseRows, status, scoreMode);
  const {
    useCuratedGrouping,
    mustReadRows,
    worthWatchingRows,
    visibleUnscoredRows,
    visibleRows,
  } = listPartition;

  const activeLow =
    viewMode === "list" && lowSelection?.url === radarUrl
      ? patch(lowSelection.item)
      : undefined;
  const activeMain =
    visibleRows.find((item) => item.id === selectedId) ?? visibleRows[0];
  const active = activeLow?.triageStatus === status ? activeLow : activeMain;
  const emptyVenues = venues.data?.length === 0;
  const hasActiveFilter =
    Boolean(direction) ||
    scoreMode !== "curated" ||
    (streamMode === "latest" && latestScope !== "latest");

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(undefined), 6500);
    return () => clearTimeout(timer);
  }, [undo]);

  const handleFocusHandled = useCallback(() => {
    setFocusItemId(null);
  }, [setFocusItemId]);

  async function resolveLibraryPaperId(
    item: RadarFeedItem,
    createdPaperId?: string,
  ): Promise<string | null> {
    if (createdPaperId) return createdPaperId;
    const latest = await request("/api/papers", paperList, "GET");
    const matched = latest.find(
      (p) => p.radarItemId === item.id || p.uniqueKey === item.uniqueKey,
    );
    return matched?.id ?? null;
  }

  async function revalidatePapers() {
    await Promise.all([
      mutate(
        (key) =>
          typeof key === "string" &&
          (key === "/api/papers" || key.startsWith("/api/papers?")),
        undefined,
        { revalidate: true },
      ),
      mutate(PAPER_COUNT_URL),
    ]);
  }

  async function revalidateRadarBadge() {
    await Promise.all([
      mutate(RADAR_LATEST_COUNT),
      mutate(RADAR_BACKFILL_COUNT),
      directionCounts.mutate(),
    ]);
  }

  async function handleEnrichItem(item: RadarFeedItem) {
    if (enrichingId) return;
    setEnrichingId(item.id);
    try {
      const enriched = await request(
        `/api/radar/${item.id}/enrich`,
        enrichResultSchema,
        "POST",
        {},
      );
      patchRadar(item.id, enriched.item);
      const story = parsePaperStory(enriched.item);
      if (story.oneLineZh || story.transfer) toast("已生成 AI 速读");
      else toast("暂未生成可用的 AI 速读");
    } catch {
      toast("生成 AI 解读失败，请稍后重试", true);
    } finally {
      setEnrichingId(null);
    }
  }

  async function sync(seed = false) {
    if (syncing) return;
    setUndo(undefined);
    if (seed) {
      setSeeding(true);
      try {
        await request(
          "/api/seed",
          z.object({ ok: z.literal(true) }),
          "POST",
          {},
        );
        await Promise.all([venues.mutate(), directions.mutate()]);
        window.dispatchEvent(new Event("folio:scholars-updated"));
        toast("已载入推荐会议与期刊，后台将按计划定时巡检");
      } catch {
        toast("暂时无法载入推荐来源，请手动添加", true);
      } finally {
        setSeeding(false);
      }
      return;
    }

    if (onSyncOverride) {
      onSyncOverride();
      return;
    }

    await startLatestSync();
  }

  async function act(
    action: Action,
    revert?: Undo,
    targetItem?: RadarFeedItem,
    options?: { importance?: PaperImportance; source?: "low" },
  ) {
    const item = revert?.item ?? targetItem ?? active;
    const source = revert?.source ?? options?.source;
    if (
      !item ||
      pending ||
      busyPdf ||
      (!revert &&
        ((action === "save" && item.triageStatus === "saved") ||
          (action === "dismiss" && item.triageStatus !== "new")))
    )
      return;
    const sameScope = () => scopeRef.current === radarUrl;
    const targetStatus = (
      {
        save: "saved",
        save_and_queue_pdf: "saved",
        dismiss: "dismissed",
        snooze: "snoozed",
        restore: "new",
      } as const
    )[action];
    const previous =
      revert?.action === "save"
        ? "saved"
        : revert?.action === "dismiss"
          ? "dismissed"
          : item.triageStatus;
    const setCount = (
      from: RadarFeedItem["triageStatus"],
      to: RadarFeedItem["triageStatus"],
    ) =>
      statusCounts.mutate((current) => {
        if (!current?.statuses || from === to) return current;
        return {
          ...current,
          statuses: {
            ...current.statuses,
            [from]: Math.max(0, (current.statuses[from] ?? 0) - 1),
            [to]: (current.statuses[to] ?? 0) + 1,
          },
        };
      }, false);

    setPending(true);
    setUndo(undefined);
    patchRadar(item.id, { triageStatus: targetStatus });
    void setCount(previous, targetStatus);

    if (source === "low") {
      if (activeLow?.id === item.id) setLowSelection(undefined);
    } else if (viewMode === "list" && (revert || item.id === activeMain?.id)) {
      const current = visibleRows.findIndex((row) => row.id === item.id);
      setSelectedId(
        revert
          ? item.id
          : (visibleRows[current + 1]?.id ??
              visibleRows[current - 1]?.id ??
              null),
      );
    } else if (viewMode === "swipe") {
      const index = swipeBaseRows.findIndex((row) => row.id === item.id);
      if (revert) setFocusItemId(item.id);
      else if (index === swipeBaseRows.length - 1 && !hasMore) {
        setFocusItemId(swipeBaseRows[index - 1]?.id ?? null);
      }
    }

    try {
      const updated = await request(
        `/api/radar/${item.id}/triage`,
        triageResultSchema,
        "POST",
        {
          action,
          undoPaperId: revert?.undoPaperId,
          importance: options?.importance,
        },
      );

      patchRadar(item.id, {
        triageStatus: updated.item.triageStatus,
        savedPaper: updated.paper,
      });
      void revalidateRadarBadge();
      void statusCounts.mutate();
      if (action.startsWith("save") || revert?.undoPaperId) {
        void revalidatePapers();
      }
      const harvested = updated.addedScholars ?? [];
      if (harvested.length > 0) {
        window.dispatchEvent(new Event("folio:scholars-updated"));
        void mutate(
          (k) => typeof k === "string" && k.startsWith("/api/scholars"),
        );
      }
      if (revert) {
        if (revert.action === "save") {
          setSessionStats((s) => ({ ...s, saved: Math.max(0, s.saved - 1) }));
        } else if (revert.action === "dismiss") {
          setSessionStats((s) => ({
            ...s,
            dismissed: Math.max(0, s.dismissed - 1),
          }));
        }
        toast("已撤销");
      } else {
        if (
          source !== "low" &&
          viewMode === "list" &&
          visibleRows.length === 1 &&
          sameScope()
        ) {
          if (pageIndex + 1 < pages.length || hasMore)
            void showListPage(pageIndex + 1);
          else if (pageIndex > 0) void showListPage(pageIndex - 1);
        }
        if (action === "save" || action === "dismiss") {
          setSessionStats((s) =>
            action === "save"
              ? { ...s, saved: s.saved + 1 }
              : { ...s, dismissed: s.dismissed + 1 },
          );
          const rating = updated.paper
            ? PAPER_IMPORTANCE[updated.paper.importance]
            : undefined;
          toast("");
          setUndo({
            item,
            action,
            source,
            undoPaperId: updated.undoPaperId,
            message:
              action === "save"
                ? [
                    rating
                      ? `已收藏 · ${rating.stars} ${rating.label}`
                      : "已收藏",
                    previous === "new" ? "已移出待看" : "",
                  ]
                    .filter(Boolean)
                    .join("，")
                : "已移到「不看了」",
          });
        } else {
          toast("已恢复到「待看」");
        }
      }
    } catch {
      patchRadar(item.id, { triageStatus: previous });
      void setCount(targetStatus, previous);
      void statusCounts.mutate();
      if (sameScope() && source !== "low") {
        if (
          viewMode === "swipe" &&
          loadedRows.some((row) => row.id === item.id)
        )
          setFocusItemId(item.id);
        if (viewMode === "list" && !revert) setSelectedId(item.id);
      }
      if (revert) setUndo(revert);
      toast(
        revert
          ? "无法撤销，请检查文库中的论文状态"
          : "未能更新论文状态，请重试",
        true,
      );
    } finally {
      setPending(false);
    }
  }

  async function chooseImportance(
    item: RadarFeedItem,
    importance: PaperImportance,
    source?: "low",
  ) {
    if (item.triageStatus !== "saved") {
      await act("save", undefined, item, { importance, source });
      return;
    }
    if (pending || busyPdf) return;
    setPending(true);
    try {
      const paperId = await resolveLibraryPaperId(item, item.savedPaper?.id);
      if (!paperId) throw new Error("未找到收藏记录");
      const updated = await request(`/api/papers/${paperId}`, paper, "PATCH", {
        importance,
      });
      patchRadar(item.id, { savedPaper: updated });
      await revalidatePapers();
      const rating = PAPER_IMPORTANCE[updated.importance];
      toast(`已更新 · ${rating.stars} ${rating.label}`);
    } catch {
      toast("未能更新重要度，请重试", true);
    } finally {
      setPending(false);
    }
  }

  function readItem(item:RadarFeedItem,paperId:string) {
    const host=queueRef.current;
    const row=host?.querySelector<HTMLElement>(`[data-queue-id="${CSS.escape(item.id)}"]`);
    const body=document.querySelector<HTMLElement>(viewMode==="list" ? "[data-detail-body]" : '[data-active-slide=true] [data-card-body]');
    const route=streamMode==="backfill" ? "backfill" : "triage";
    saveReturnPoint({
      session,route,paper:paperId,item:item.id,mode:viewMode,detail:mobileDetailOpen,
      page:Math.max(0,pages.findIndex(p=>p.items.some(i=>i.id===item.id))),
      scroll:host?.scrollTop ?? 0,
      top:host && row ? row.getBoundingClientRect().top-host.getBoundingClientRect().top:0,
      body:body?.scrollTop ?? 0,
    });
    router.push("/reader/"+encodeURIComponent(paperId));
  }

  async function handleDownloadAndRead(item: RadarFeedItem) {
    if (pending || busyPdf) return;
    setBusyPdf(true);
    setUndo(undefined);
    try {
      const saved = await request(
        `/api/radar/${item.id}/triage`,
        triageResultSchema,
        "POST",
        { action: "save" },
      );
      patchRadar(item.id, {
        triageStatus: saved.item.triageStatus,
        savedPaper: saved.paper,
      });
      if (saved.addedScholars?.length) {
        window.dispatchEvent(new Event("folio:scholars-updated"));
      }
      void revalidateRadarBadge();

      const paperId = await resolveLibraryPaperId(item, saved.paper?.id);
      if (!paperId) {
        toast("论文已收藏，请在「我的文献」中打开阅读");
        await revalidatePapers();
        return;
      }

      try {
        const dl = await request(
          `/api/papers/${paperId}/download`,
          downloadResultSchema,
          "POST",
          {},
        );
        await revalidatePapers();
        toast(`PDF 已就绪（共 ${dl.pageCount} 页），正在打开阅读器`);
      } catch {
        await revalidatePapers();
        toast(
          "已收藏论文，自动下载 PDF 未成功，可在阅读器中上传本地 PDF",
          true,
        );
      }

      readItem(item, paperId);
    } catch {
      toast("收藏或获取 PDF 失败，请重试", true);
    } finally {
      setBusyPdf(false);
    }
  }

  async function handleUploadAndRead(item: RadarFeedItem, file: File) {
    if (pending || busyPdf) return;
    setBusyPdf(true);
    setUndo(undefined);
    try {
      const saved = await request(
        `/api/radar/${item.id}/triage`,
        triageResultSchema,
        "POST",
        { action: "save" },
      );
      patchRadar(item.id, {
        triageStatus: saved.item.triageStatus,
        savedPaper: saved.paper,
      });
      if (saved.addedScholars?.length) {
        window.dispatchEvent(new Event("folio:scholars-updated"));
      }
      void revalidateRadarBadge();

      const paperId = await resolveLibraryPaperId(item, saved.paper?.id);
      if (!paperId) {
        toast("论文已收藏，但未能定位记录，请前往「我的文献」上传 PDF", true);
        await revalidatePapers();
        return;
      }

      const form = new FormData();
      form.append("file", file);
      const response = await libraryFetch(`/api/papers/${paperId}/download`, {
        method: "POST",
        body: form,
      });
      const json = await response.json();
      if (!response.ok) {
        const parsedErr = apiError.safeParse(json);
        throw new Error(
          parsedErr.success ? parsedErr.data.error.message : "上传 PDF 失败",
        );
      }
      const parsed = downloadResultSchema.parse(json);
      await revalidatePapers();
      toast(`PDF 已就绪（共 ${parsed.pageCount} 页），正在打开阅读器`);
      readItem(item, paperId);
    } catch (error) {
      toast(
        error instanceof Error
          ? error.message
          : "上传 PDF 失败，请确认文件是有效的 PDF",
        true,
      );
    } finally {
      setBusyPdf(false);
    }
  }

  async function handleOpenReader(item: RadarFeedItem) {
    if (busyPdf) return;
    setBusyPdf(true);
    try {
      const paperId = await resolveLibraryPaperId(item, item.savedPaper?.id);
      if (paperId) {
        readItem(item, paperId);
      } else {
        toast("请前往「我的文献」打开这篇论文");
        router.push("/library");
      }
    } finally {
      setBusyPdf(false);
    }
  }

  const visibleRowIndexMap = new Map(
    visibleRows.map((row, idx) => [row.id, idx]),
  );

  function renderQueueItems(items: TaggedRadarFeedItem[]) {
    return items.map((item) => {
      const isSelected = active?.id === item.id;
      const rowIdx = visibleRowIndexMap.get(item.id) ?? -1;
      const ordinal =
        streamMode === "backfill" ? pageOffset + rowIdx + 1 : undefined;
      const story = getCachedPaperStory(item);
      return (
        <li key={item.id}>
          <button
            type="button"
            aria-current={isSelected ? "true" : undefined}
            data-queue-id={item.id}
            className={styles.queueItem}
            onClick={() => {
              setLowSelection(undefined);
              setSelectedId(item.id);
              setMobileDetailOpen(true);
            }}
          >
            <QueueEntry
              item={item}
              venue={venueMap.get(item.venueId ?? "")}
              story={story}
              ordinal={ordinal}
            />
          </button>
        </li>
      );
    });
  }

  const updateDirectionFade = useCallback(() => {
    const el = directionBarRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    const left = el.scrollLeft > 2;
    const right = maxScroll > 2 && el.scrollLeft < maxScroll - 2;
    setDirectionFade((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, [setDirectionFade]);

  const showDirectionBar =
    streamMode === "latest" &&
    (Boolean(direction) || (directionCounts.data?.directions.length ?? 0) > 0);

  useEffect(() => {
    if (!showDirectionBar) return;
    const el = directionBarRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(updateDirectionFade);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateDirectionFade);
      observer.observe(el);
    }
    window.addEventListener("resize", updateDirectionFade);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", updateDirectionFade);
    };
  }, [
    showDirectionBar,
    direction,
    directionCounts.data,
    directions.data,
    updateDirectionFade,
  ]);

  const initialEmpty =
    !effectiveDirection &&
    !externalVenue &&
    !yearRange &&
    scoreMode === "curated" &&
    !search &&
    status === "new" &&
    (!yearFilter || yearFilter === "all");
  const hasSwipeSessionProgress =
    status === "new" &&
    (pending || (initialEmpty && (sessionStats.saved > 0 || sessionStats.dismissed > 0)));
  const isFeedEmpty =
    viewMode === "swipe"
      ? swipeBaseRows.length === 0 &&
        !hasSwipeSessionProgress &&
        !lowCount &&
        !hasMore
      : baseRows.length === 0 && !lowCount && !hasMore && pages.length <= 1;

  const lowRelevance = lowCount > 0 && (
    <LowRelevance
      key={lowUrl}
      url={lowUrl}
      count={lowCount}
      showRank={streamMode === "backfill"}
      patches={patches}
      pending={pending || busyPdf}
      onSelect={
        viewMode === "list"
          ? (item) => {
              setLowSelection({ url: radarUrl, item });
              setMobileDetailOpen(true);
            }
          : undefined
      }
      onClose={() => setLowSelection(undefined)}
      selectedId={activeLow?.id}
      onSave={(item, importance) =>
        void chooseImportance(item, importance, "low")
      }
      onDismiss={(item) =>
        void act("dismiss", undefined, item, { source: "low" })
      }
    />
  );

  return (
    <>
      <ToolbarPortal>
        <div
          className={styles.toolbarControls}
          data-backfill-toolbar={streamMode === "backfill" ? "true" : undefined}
        >
          <div className={styles.toolbarLeft}>
            <div className="tabs" role="group" aria-label="论文状态">
              {tabs.map(([key, label]) => {
                const rawCount = statusCounts.data?.statuses?.[key];
                const displayCount =
                  key === "new" &&
                  status === "new" &&
                  scoreMode === "curated" &&
                  pages[0]?.meta.total !== undefined
                    ? pages[0].meta.total
                    : rawCount;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={label}
                    aria-pressed={status === key}
                    onClick={() => {
                      setStatus(key);
                      setSelectedId(null);
                      setMobileDetailOpen(false);
                      setLowSelection(undefined);
                      resetSwipeSession();
                    }}
                  >
                    {label}
                    {statusCounts.data?.statuses && (
                      <span
                        className={styles.statusCount}
                        title={`${label}论文数量`}
                      >
                        {displayCount ?? 0}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {!hideViewModeToggle && (
              <div className="tabs" role="group" aria-label="浏览模式">
                <button
                  type="button"
                  aria-pressed={viewMode === "swipe"}
                  onClick={() => setStoredViewMode("swipe")}
                >
                  刷流
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  onClick={() => {
                    resetSwipeSession();
                    setMobileDetailOpen(false);
                    setStoredViewMode("list");
                  }}
                >
                  列表
                </button>
              </div>
            )}

            {toolbarLeftExtra}
          </div>

          <div className={styles.toolbarRight}>
            <div ref={filterRef} className="popover-wrap">
              <button
                type="button"
                className="popover-btn"
                aria-expanded={filterOpen}
                aria-haspopup="true"
                data-active={hasActiveFilter}
                onClick={() => setFilterOpen((v) => !v)}
              >
                <SlidersHorizontal />
                筛选
                {hasActiveFilter && <span className="popover-dot" />}
              </button>

              {filterOpen && (
                <div
                  className="popover-panel"
                  role="region"
                  aria-label="筛选条件"
                >
                  {streamMode === "latest" && (
                    <div className="popover-section">
                      <span className="popover-section-title">推送范围</span>
                      <div className="popover-options">
                        <button
                          type="button"
                          className="popover-option"
                          aria-pressed={latestScope === "latest"}
                          onClick={() => {
                            setLatestScope("latest");
                            setSelectedId(null);
                          }}
                        >
                          <span>近 30 天已推</span>
                          {latestScope === "latest" && <Check />}
                        </button>
                        <button
                          type="button"
                          className="popover-option"
                          aria-pressed={latestScope === "all"}
                          onClick={() => {
                            setLatestScope("all");
                            setSelectedId(null);
                          }}
                        >
                          <span>全部已推论文</span>
                          {latestScope === "all" && <Check />}
                        </button>
                      </div>
                    </div>
                  )}

                  {externalDirection === undefined && (
                    <div className="popover-section">
                      <span className="popover-section-title">研究兴趣</span>
                      <div className="popover-options">
                        <button
                          type="button"
                          className="popover-option"
                          aria-pressed={direction === ""}
                          onClick={() => {
                            setDirection("");
                            setSelectedId(null);
                          }}
                        >
                          <span>全部兴趣</span>
                          {direction === "" && <Check />}
                        </button>
                        {directions.data?.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            className="popover-option"
                            aria-pressed={direction === d.id}
                            onClick={() => {
                              setDirection(d.id);
                              setSelectedId(null);
                            }}
                          >
                            <span className="truncate">{d.name}</span>
                            {direction === d.id && <Check />}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="popover-section">
                    <span className="popover-section-title">相关度范围</span>
                    <div className="popover-options">
                      {scoreModes.map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          className="popover-option"
                          aria-pressed={scoreMode === mode}
                          onClick={() => {
                            setScoreMode(mode);
                            setFilterOpen(false);
                            setSelectedId(null);
                            setLowSelection(undefined);
                          }}
                        >
                          <span>{label}</span>
                          {scoreMode === mode && <Check />}
                        </button>
                      ))}
                    </div>
                  </div>

                  {hasActiveFilter && (
                    <div className="popover-footer">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setDirection("");
                          setScoreMode("curated");
                          setLatestScope("latest");
                          setSelectedId(null);
                          setFilterOpen(false);
                        }}
                      >
                        重置筛选
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <label className={"search " + styles.searchWrap}>
              <Search />
              <input
                type="search"
                placeholder="搜索论文"
                aria-label="搜索论文"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedId(null);
                }}
              />
            </label>

            {primaryToolbarAction ??
              (emptyVenues ? (
                <button
                  type="button"
                  disabled={syncing}
                  className="secondary"
                  onClick={() => void sync(true)}
                >
                  <Download />
                  载入推荐来源
                </button>
              ) : null)}
          </div>
        </div>
      </ToolbarPortal>

      {topSlot}
      {showDirectionBar && (
        <div
          className={styles.directionBarWrap}
          data-direction-bar-wrap="true"
          data-fade-left={directionFade.left ? "true" : "false"}
          data-fade-right={directionFade.right ? "true" : "false"}
        >
          <nav
            ref={directionBarRef}
            className={styles.directionBar}
            aria-label="快速切换研究方向"
            onScroll={updateDirectionFade}
          >
            {direction && (
              <button
                type="button"
                className={styles.directionActive}
                onClick={() => setDirection("")}
                aria-label={`清除方向筛选 ${directionMap.get(direction) ?? direction}`}
              >
                {directionMap.get(direction) ?? direction}{" "}
                <X size={13} aria-hidden="true" />
              </button>
            )}
            {directionCounts.data?.directions.map(
              ({ id, count }) =>
                id !== direction &&
                directionMap.has(id) && (
                  <button
                    type="button"
                    key={id}
                    onClick={() => setDirection(id)}
                  >
                    {directionMap.get(id)} <span>{count}</span>
                  </button>
                ),
            )}
          </nav>
          <span
            aria-hidden="true"
            className={styles.directionFadeLeft}
            data-direction-fade-left="true"
          />
          <span
            aria-hidden="true"
            className={styles.directionFadeRight}
            data-direction-fade-right="true"
          />
        </div>
      )}

      {(radar.error && !radar.data) || venues.error || directions.error ? (
        <LoadError
          retry={() => {
            void radar.mutate();
            void venues.mutate();
            void directions.mutate();
          }}
        />
      ) : !radar.data || !venues.data || !directions.data ? (
        <Loading />
      ) : isFeedEmpty ? (
        initialEmpty ? (
          (() => {
            const isZeroPaperColdStart =
              streamMode === "latest" &&
              (emptyVenues ||
                (totalPapersCount === 0 &&
                  (statusCounts.data?.statuses?.new ?? 0) === 0 &&
                  (statusCounts.data?.statuses?.saved ?? 0) === 0 &&
                  (statusCounts.data?.statuses?.dismissed ?? 0) === 0));
            return (
              <Empty
                icon={<RadarArt />}
                title={
                  emptyTitle ??
                  (isZeroPaperColdStart
                    ? "欢迎来到 openFOLIO，开启你的第一轮论文雷达"
                    : "待审阅队列已清空")
                }
                description={
                  emptyDescription ??
                  (isZeroPaperColdStart
                    ? "先定制研究方向与追踪刊会，或立即拉取首批论文目录。openFOLIO 仅追踪公开发表的论文标题与摘要，绝不自动付费下载 PDF。"
                    : "当前追踪刊会的新论文会在下次后台巡检到达后自动呈现在这里。")
                }
              >
                {emptyAction ??
                  (isZeroPaperColdStart ? (
                    <div className="flex flex-wrap justify-center gap-2">
                      {isDesktop && (
                        <button
                          type="button"
                          className="primary"
                          data-open-onboarding-btn="true"
                          onClick={() =>
                            window.dispatchEvent(
                              new Event("openfolio:open-onboarding"),
                            )
                          }
                        >
                          <Compass />
                          开启 3 步科研引导
                        </button>
                      )}
                      <button
                        type="button"
                        className={isDesktop ? "secondary" : "primary"}
                        disabled={syncing}
                        data-triage-first-sync-btn="true"
                        onClick={() => void startLatestSync()}
                      >
                        <RefreshCw
                          className={syncing ? "animate-spin" : undefined}
                        />
                        {syncing ? "正在拉取最新论文…" : "立即拉取最新论文"}
                      </button>
                      <Link className="secondary" href="/venues">
                        <Plus />
                        管理追踪刊会
                      </Link>
                    </div>
                  ) : (
                    <div className={styles.patrolHintRow}>
                      <span className={styles.patrolBadge}>
                        <Clock size={13} />
                        后台定时巡检 · 每日 08:00 / 20:00
                      </span>
                      <Link className="secondary" href="/venues">
                        管理追踪刊会与巡检
                      </Link>
                    </div>
                  ))}
              </Empty>
            );
          })()
        ) : (
          <Empty
            icon={<Search size={32} />}
            title="没有符合条件的论文"
            description="试试清空筛选条件，或切换上方标签查看其他论文。"
          >
            {(hasActiveFilter || query) && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setDirection("");
                  setScoreMode("curated");
                  setLatestScope("latest");
                  setQuery("");
                  setSelectedId(null);
                }}
              >
                清空筛选
              </button>
            )}
          </Empty>
        )
      ) : viewMode === "swipe" ? (
        <SwipeFeed
          items={swipeBaseRows}
          showRank={streamMode === "backfill"}
          status={status}
          venueMap={venueMap}
          directionMap={directionMap}
          sessionStats={sessionStats}
          lowRelevanceCount={lowCount}
          totalCount={
            (pages[0]?.meta.total ?? 0) -
            (loadedRows.length - swipeBaseRows.length)
          }
          hasMore={hasMore}
          loadingMore={loadingMore}
          loadMoreError={Boolean(radar.error)}
          onLoadMore={loadMore}
          onRetryLoadMore={() => void radar.mutate()}
          initialActiveId={swipeAnchor}
          scope={radarUrl}
          onActiveItemChange={keepSwipeAnchor}
          lowRelevance={lowRelevance}
          emptyVenues={emptyVenues}
          syncing={syncing}
          pending={pending}
          busyPdf={busyPdf}
          enrichingId={enrichingId}
          focusItemId={focusItemId}
          completionTitle={completionTitle ?? "待审阅队列已全部看完"}
          showCompletionSync={streamMode === "backfill"}
          refreshLabel={refreshLabel ?? "继续补档"}
          onFocusHandled={handleFocusHandled}
          onChooseImportance={(item, importance) =>
            void chooseImportance(item, importance)
          }
          onDismiss={(item) => void act("dismiss", undefined, item)}
          onRestore={(item) => void act("restore", undefined, item)}
          onEnrich={(item) => void handleEnrichItem(item)}
          onDownloadAndRead={(item) => void handleDownloadAndRead(item)}
          onUploadAndRead={(item, file) => void handleUploadAndRead(item, file)}
          onOpenReader={(item) => void handleOpenReader(item)}
          onOpenLibrary={() => router.push("/library")}
          onSync={streamMode === "backfill" ? () => void sync() : undefined}
        />
      ) : (
        <div
          className={styles.split}
          data-mobile-detail={mobileDetailOpen ? "true" : "false"}
        >
          <div className={styles.queueWrap}>
            <div
              ref={queueRef}
              className={styles.queue}
              data-triage-queue="true"
            >
              {useCuratedGrouping ? (
                <>
                  {mustReadRows.length > 0 && (
                    <section aria-label="高相关必看">
                      <div className={styles.sectionHeader}>
                        <span>高相关必看</span>
                        <span>{mustReadRows.length}</span>
                      </div>
                      <ol aria-label="论文队列" className={styles.queueList}>
                        {renderQueueItems(mustReadRows)}
                      </ol>
                    </section>
                  )}

                  {worthWatchingRows.length > 0 && (
                    <section aria-label="值得关注">
                      <div className={styles.sectionHeader}>
                        <span>值得关注</span>
                        <span>{worthWatchingRows.length}</span>
                      </div>
                      <ol
                        aria-label={
                          mustReadRows.length === 0
                            ? "论文队列"
                            : "值得关注队列"
                        }
                        className={styles.queueList}
                      >
                        {renderQueueItems(worthWatchingRows)}
                      </ol>
                    </section>
                  )}

                  {visibleUnscoredRows.length > 0 && (
                    <section aria-label="待评估论文">
                      <div className={styles.sectionHeader}>
                        <span>待评估论文</span>
                        <span>{visibleUnscoredRows.length}</span>
                      </div>
                      <ol aria-label="论文队列" className={styles.queueList}>
                        {renderQueueItems(visibleUnscoredRows)}
                      </ol>
                    </section>
                  )}

                </>
              ) : (
                <ol aria-label="论文队列" className={styles.queueList}>
                  {renderQueueItems(visibleRows)}
                </ol>
              )}
              {(pages.length > 1 || hasMore) && (
                <nav
                  className={styles.pageControls}
                  aria-label="论文列表分页"
                  aria-busy={pageLoading}
                >
                  <button
                    type="button"
                    className="secondary"
                    disabled={pageIndex === 0 || pageLoading}
                    onClick={() => void showListPage(pageIndex - 1)}
                  >
                    上一页
                  </button>
                  <span
                    title={
                      streamMode === "backfill" && visibleRows.length
                        ? `当前 #${pageOffset + 1}–#${pageOffset + visibleRows.length} · 共 ${(pages[0]?.meta.total ?? 0).toLocaleString("zh-CN")} 篇`
                        : undefined
                    }
                  >
                    {streamMode === "backfill"
                      ? `第 ${pageIndex + 1} / ${Math.max(pageIndex + 1, Math.ceil((pages[0]?.meta.total ?? 0) / RADAR_PAGE_SIZE))} 页`
                      : `第 ${pageIndex + 1} 页`}
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={
                      pageLoading || (pageIndex + 1 >= pages.length && !hasMore)
                    }
                    onClick={() => void showListPage(pageIndex + 1)}
                  >
                    {pageLoading
                      ? "加载中"
                      : radar.error
                        ? "重试下一页"
                        : "下一页"}
                  </button>
                </nav>
              )}
              {lowRelevance}
            </div>
          </div>

          {active ? (
            <Inspector
              key={active.id}
              item={active}
              venue={venueMap.get(active.venueId ?? "")}
              directionNames={active.matchedDirectionIds
                .map((did) => directionMap.get(did))
                .filter((name): name is string => Boolean(name))}
              act={(action) =>
                void act(
                  action,
                  undefined,
                  active,
                  activeLow ? { source: "low" } : undefined,
                )
              }
              onChooseImportance={(importance) =>
                void chooseImportance(
                  active,
                  importance,
                  activeLow ? "low" : undefined,
                )
              }
              onEnrich={(item) => void handleEnrichItem(item)}
              onDownloadAndRead={(item) => void handleDownloadAndRead(item)}
              onUploadAndRead={(item, file) =>
                void handleUploadAndRead(item, file)
              }
              onOpenReader={(item) => void handleOpenReader(item)}
              onBackToList={() => setMobileDetailOpen(false)}
              pending={pending}
              busyPdf={busyPdf}
              enriching={enrichingId === active.id}
            />
          ) : (
            <div className="center">
              <p className="muted">选择左侧论文查看详情，或展开低相关论文。</p>
            </div>
          )}
        </div>
      )}

      {undo && (
        <div role="status" className={"toast-region " + styles.undoRegion}>
          <div className="toast">
            <CheckCircle2 />
            <span>{undo.message}</span>
            <button
              type="button"
              className={styles.undo}
              disabled={pending || busyPdf}
              onClick={() => void act(reverse[undo.item.triageStatus], undo)}
            >
              撤销
            </button>
          </div>
        </div>
      )}
    </>
  );
}
