"use client";
import { FilterStrip } from "../ui/filter-strip";
import { BusyLabel, RefreshIcon, StableLabel, UNDO_WINDOW, useDelayedLoading } from "../ui/timing";
import { FloatingPanel } from "../ui/floating-panel";
import { localizeStarterDirection } from "../onboarding/topic-direction";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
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
  Images,
  LibraryBig,
  Search,
  X,
  SlidersHorizontal,
} from "lucide-react";
import { useFormat, useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Locale } from "@/i18n/core/locale";
import {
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
import { commitRadarTriage, useRadarPages, type TaggedRadarFeedItem } from "./use-radar-pages";
import { scopedRequest } from "../library/library-session";
import { ImportPdfLink } from "../library/import-pdf-link";
import { fetchPaperPdf, pdfUploadError } from "../library/pdf-transfer";
import { ApiFault, LibraryChanged, request, useResource } from "../api";
import { notifyArtifactSourceChanged } from "../steward/artifact-copy";
import { useDesk } from "../desk/provider";
import { notifySuggestionChange } from "../memory/suggestion-updates";
import { readReturnPoint, saveReturnPoint, forgetReturnPoint } from "../reader/return-point";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { useSyncJobs } from "../sync/sync-context";
import { Empty, InlineError, ListSkeleton, LoadError, showErrorOnArrival, useToast } from "../ui/feedback";
import { RadarArt } from "../ui/radar-art";
import { Inspector, QueueEntry, type Action } from "./publication";
import { partitionRows, type ScoreMode } from "./feed-filter";
import { parsePaperStory } from "./story-parser";
import { LowRelevance } from "./low-relevance";
import { LibraryFeedList } from "./library-feed-list";
import { readFeedContext, readFeedEntry, rememberFeed, type FeedPosition } from "./feed-position";
import { SwipeFeed } from "./swipe-feed";
import { useDesktop } from "../settings/desktop";
import { useFeedT } from "./feed-i18n";
import { libraryPaperToFeedItem } from "./feed-perspective-model";
import { ExploreHost } from "../discover/explore";
import { InterestReasonPicker } from "../interests/interest-reason-picker";
import { InterestExplanationBadge } from "../interests/interest-explanation-card";
import { INTEREST_UPDATED_EVENT } from "@/shared/interests";
import { registerFeedExploreHost, FeedExploreHostSlot } from "./adapters/explore-adapter";
import { registerRecommendationExplainer, registerSaveReasonPicker } from "./adapters/recommendation-adapter";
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

registerFeedExploreHost(ExploreHost);
registerRecommendationExplainer(InterestExplanationBadge);
registerSaveReasonPicker(InterestReasonPicker);

const TAB_KEYS = [
  ["new", "tabNew"],
  ["snoozed", "tabLater"],
  ["saved", "tabSaved"],
  ["dismissed", "tabDismissed"],
] as const;

type LatestScope = "latest" | "all";

const SCORE_MODE_KEYS: Array<[ScoreMode, "scoreCurated" | "scoreTop" | "scoreAll"]> = [
  ["curated", "scoreCurated"],
  ["top", "scoreTop"],
  ["all", "scoreAll"],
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

const reverse = {
  new: "restore",
  saved: "save",
  dismissed: "dismiss",
  snoozed: "snooze",
} as const;

type Undo = {
  done?: boolean;
  item: TaggedRadarFeedItem;
  action: "save" | "dismiss" | "snooze";
  message: string;
  source?: "low";
  undoPaperId?: string;
  countsKey: string;
};

const storyCache: Record<
  Locale,
  WeakMap<TaggedRadarFeedItem, ReturnType<typeof parsePaperStory>>
> = {
  "zh-CN": new WeakMap(),
  "en-US": new WeakMap(),
};

function getCachedPaperStory(item: TaggedRadarFeedItem, locale: Locale) {
  const bucket = storyCache[locale];
  let cached = bucket.get(item);
  if (!cached) {
    cached = parsePaperStory(item, locale);
    bucket.set(item, cached);
  }
  return cached;
}

export const COMPACT_TOOLBAR_MAIN_WIDTH = 1060;

export function shouldCollapseToolbarTopSlot(containerWidth: number): boolean {
  return containerWidth > 0 && containerWidth <= COMPACT_TOOLBAR_MAIN_WIDTH;
}

export type InboxProps = {
  streamMode?: "latest" | "backfill";
  fromToday?: boolean;
  entryKey?: string;
  yearFilter?: string;
  yearRange?: [number, number];
  externalDirection?: string;
  externalVenue?: string;
  controlledViewMode?: "swipe" | "list";
  hideViewModeToggle?: boolean;
  toolbarLeftExtra?: ReactNode;
  renderBackfillFilter?: (score: ScoreMode, select: (mode: ScoreMode) => void) => ReactNode;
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
  fromToday: todayEntry = false,
  entryKey,
  yearFilter,
  yearRange,
  externalDirection,
  externalVenue,
  controlledViewMode,
  hideViewModeToggle = false,
  toolbarLeftExtra,
  renderBackfillFilter,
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
  const t = useT("triage");
  const { t: tFeed } = useFeedT();
  const tCore = useT("core");
  const { locale } = useLocale();
  const fmt = useFormat();
  const importanceLabel = (value: PaperImportance) =>
    tCore((["reference", "important", "mustRead"] as const)[value - 1]);
  const router = useRouter();
  const { session } = useDesk();
  const [trip] = useState(() => {
    const saved = readReturnPoint(session);
    if (!saved || saved.route !== (streamMode === "backfill" ? "backfill" : "triage")) {
      if (streamMode === "latest") return readFeedEntry(session, entryKey);
      return;
    }
    if (streamMode === "backfill") return { origin: saved };
    const context = readFeedContext(session, saved.item);
    const params = new URLSearchParams(window.location.search);
    // A fresh Today entry or a different deep link wins over an old reader trip.
    if ((todayEntry || params.has("source") || params.has("item") || params.has("from")) &&
        context.position?.item !== saved.item) return { origin: undefined };
    return { origin: saved, context };
  });
  const origin = trip?.origin;
  const todayState = trip?.context?.todayState;
  const entryState = todayState ?? trip?.context?.libraryState ?? trip?.context?.radarState;
  const fromToday = todayEntry || Boolean(todayState);
  // Consume this one-trip record on arrival. Leaving before the queue
  // finishes loading must not replay it on a later fresh navigation.
  useEffect(() => {
    if (trip && (!trip.origin || "route" in trip.origin)) forgetReturnPoint();
  }, [trip]);
  const restored = useRef(false);
  const { cache, mutate } = useSWRConfig();
  const toast = useToast();
  const { startLatestSync, isSyncingLatest } = useSyncJobs();

  const [latestScope, setLatestScope] = useState<LatestScope>("latest");
  const [feedSource, setFeedSource] = useState<"radar" | "library">("radar");
  const [libraryFilter, setLibraryFilter] = useState<"all" | "visual">("all");

  const venues = useResource("/api/venues", venueList);
  const directions = useResource("/api/directions", directionList);
  const profileRes = useResource("/api/profile", profile);
  const libraryPapersRes = useResource(
    streamMode === "latest" ? "/api/papers" : null,
    paperList,
  );
  const desktopRes = useDesktop();
  const isDesktop = Boolean(desktopRes.data?.desktop);
  const autoOnboardingRef = useRef(false);
  // Today's temporary filters belong to its own history entry.
  const routeStorageKey = fromToday ? null : `openfolio:inbox-state:${streamMode}`;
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
  const [feedReady, setFeedReady] = useState(streamMode !== "latest");
  const [linkTarget, setLinkTarget] = useState<{
    id: string; detail?: RadarFeedItem; missing?: boolean;
  }>();
  const [detachedFilters, setDetachedFilters] = useState(false);
  const [linkedDetail, setLinkedDetail] = useState<{ url: string; item: RadarFeedItem }>();
  const [position, setPosition] = useState<FeedPosition | undefined>(
    origin && { item: origin.item, view: "overview", slide: 0 },
  );
  const [selectedId, setSelectedId] = useState<string | null>(origin?.item ?? null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(origin?.detail ?? false);
  const [pending, setPending] = useState(false);
  const [busyPdf, setBusyPdf] = useState(false);
  const [openingReader, startOpeningReader] = useTransition();
  const readIntent = useRef<{ interacted: boolean } | null>(null);
  const [enrichingId, setEnrichingId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [undo, setUndo] = useState<Undo>();
  const [failure, setFailure] = useState<{
    message: string;
    scope: string;
    retry: () => void;
  }>();

  const [sessionStats, setSessionStats] = useState({ saved: 0, dismissed: 0, snoozed: 0 });
  const [focusItemId, setFocusItemId] = useState<string | null>(null);
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);
  const [compactTopSlot, setCompactTopSlot] = useState(false);
  const queueRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!topSlot || renderBackfillFilter || !toolbarEl) return;
    const host = toolbarEl.closest("main") ?? toolbarEl;
    const sync = () => {
      const width = host.getBoundingClientRect().width;
      setCompactTopSlot(shouldCollapseToolbarTopSlot(width));
    };
    const frame = requestAnimationFrame(sync);
    if (typeof ResizeObserver === "undefined") {
      return () => cancelAnimationFrame(frame);
    }
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [topSlot, renderBackfillFilter, toolbarEl]);
  const isCompactTopSlot = Boolean(topSlot && !renderBackfillFilter && compactTopSlot);

  const effectiveDirection = externalDirection ?? direction;
  const venueItems = venues.data;
  const directionItems = directions.data;
  const venueMap = useMemo(
    () => new Map(venueItems?.map((v) => [v.id, v])),
    [venueItems],
  );
  const directionMap = useMemo(
    () => new Map(directionItems?.map((d) => [d.id, localizeStarterDirection(d, locale).name])),
    [directionItems, locale],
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
  const countsKey = `/api/radar/counts?${countsParams}`;
  const statusCounts = useSWR(
    countsKey,
    (path:string) => scopedRequest(session, path, radarCounts),
  );

  // A deferred paper must remain reachable after the 30-day window expires.
  // Keep the other tabs' window and counts unchanged.
  if (stream === "latest" && status === "snoozed") params.set("stream", "all");
  if (scoreMode === "top") params.set("minScore", "80");
  if (curated) params.set("curated", "1");
  params.set("arrivalTag", "1");
  const radarUrl = `/api/radar?${params}`;
  const queue = useRadarPages(radarUrl, status !== "new");
  const linkedPages = useMemo(() => {
    if (linkedDetail?.url !== radarUrl || !queue.data ||
        queue.data.some((page) => page.items.some((item) => item.id === linkedDetail.item.id))) return queue.data;
    const item = linkedDetail.item;
    const paper = libraryPapersRes.data?.find((p) => p.radarItemId === item.id || p.uniqueKey === item.uniqueKey);
    const row = paper ? { ...item, savedPaper: { id: paper.id, importance: paper.importance } } : item;
    return [{ items: [row as TaggedRadarFeedItem],
      meta: { total: 1, lowCount: 0, pageSize: 1, hasMore: false, nextCursor: null } }];
  }, [linkedDetail, radarUrl, queue.data, libraryPapersRes.data]);
  const radar = { ...queue, data: linkedPages };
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

  // Seed the deck before mounting it, even on an immediate SWR cache hit.
  useEffect(() => {
    if (streamMode !== "latest") return;
    const context = trip?.context ?? readFeedContext(session);
    const frame = requestAnimationFrame(() => {
      setFeedSource(context.source);
      setLibraryFilter(context.filter);
      if (context.position) {
        const id = context.position.item;
        setPosition(context.position);
        setSelectedId(id);
        // The reader's Back link returns to the bare route. Its one-trip
        // position needs the same verification as browser Back.
        setLinkTarget({ id });
      }
      setFeedReady(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [streamMode, session, trip]);

  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedQuery(query), 200);
    return () => clearTimeout(timeout);
  }, [query]);

  // A backfill direction change edits the current filters. Restoring the
  // previous snapshot here would undo a simultaneous relevance reset.
  const restoreLocalDirection = externalDirection === undefined;
  useEffect(() => {
    if (typeof window === "undefined") return;
    let frame = 0;
    try {
      const raw = entryState ?? (routeStorageKey && window.sessionStorage.getItem(routeStorageKey));
      if (raw) {
        const saved = JSON.parse(raw) as {
          session?: string;
          status?: string;
          direction?: string;
          scoreMode?: ScoreMode;
          latestScope?: LatestScope;
          query?: string;
          mode?: ViewMode;
          detached?: boolean;
        };
        if (session !== saved.session) {
          stateHydratedRef.current = true;
          return;
        }
        frame = requestAnimationFrame(() => {
          const mode = origin?.mode ?? saved.mode;
          if (!controlledViewMode && (mode === "list" || mode === "swipe")) setStoredViewMode(mode);
          if (entryState && saved.detached === true) setDetachedFilters(true);
          if (saved.status && TAB_KEYS.some(([key]) => key === saved.status)) {
            setStatus(saved.status);
          }
          if (typeof saved.direction === "string" && restoreLocalDirection) {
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
  }, [routeStorageKey, entryState, restoreLocalDirection, session, origin, controlledViewMode]);

  useEffect(() => {
    if (detachedFilters || !routeStorageKey || !stateHydratedRef.current || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        routeStorageKey,
        JSON.stringify({ session, status, direction, scoreMode, latestScope, query }),
      );
    } catch {
      // Ignore sessionStorage errors
    }
  }, [detachedFilters, routeStorageKey, session, status, direction, scoreMode, latestScope, query]);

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
  useEffect(() => {
    const refresh = () => void refreshFeed();
    window.addEventListener(INTEREST_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(INTEREST_UPDATED_EVENT, refresh);
  }, [refreshFeed]);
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
    if (linkTarget || !origin || restored.current || !pages?.length || !stateHydratedRef.current || isValidating) return;
    if (origin.item.startsWith("lib:")) return;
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
  }, [linkTarget, origin, radar.data, hasMore, loadMore, isValidating, viewMode, pageIndex,radarUrl]);

  const resetSwipeSession = useCallback(() => {
    setSessionStats({ saved: 0, dismissed: 0, snoozed: 0 });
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
  // The page includes interest-based selection that grouped counts don't.
  // Apply each local removal once, even across pages or in list mode.
  const { remainingTotal, swipeBaseRows } = useMemo(() => {
    const rows: TaggedRadarFeedItem[] = [];
    const data = radar.data;
    if (!data?.length) return { remainingTotal: undefined, swipeBaseRows: rows };
    let total = data[0].meta.total;
    const loaded = new Map(data.flatMap((page) => page.items).map((item) => [item.id, item]));
    for (const item of loaded.values()) {
      const change = patches.get(item.id);
      if ((change?.triageStatus ?? item.triageStatus) !== status) total--;
      else if (viewMode === "swipe") rows.push(change ? { ...item, ...change } : item);
    }
    return { remainingTotal: Math.max(0, total), swipeBaseRows: rows };
  }, [radar.data, patches, status, viewMode]);
  const lowCount = pages[0]?.meta.lowCount ?? 0;

  // Lightweight index of library papers (zero PDF scanning on startup!)
  const libraryPaperList = useMemo(
    () => libraryPapersRes.data ?? [],
    [libraryPapersRes.data],
  );
  const libraryVisualCount = useMemo(
    () =>
      libraryPaperList.filter((p) => p.pdfStatus === "ready").length,
    [libraryPaperList],
  );

  const libraryFeedItems = useMemo(() => {
    const term = search.toLowerCase();
    const filtered = libraryPaperList.filter((p) => {
      if (libraryFilter === "visual" && p.pdfStatus !== "ready") return false;
      if (effectiveDirection && !p.directionIds.includes(effectiveDirection)) {
        return false;
      }
      if (term) {
        const hay = `${p.title} ${p.abstract ?? ""} ${p.authors.join(" ")}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
    // Prioritize newly imported & PDF-ready papers first so first-view visuals surface immediately
    return [...filtered]
      .sort((a, b) => {
        const pdfDelta =
          Number(b.pdfStatus === "ready") - Number(a.pdfStatus === "ready");
        if (pdfDelta !== 0) return pdfDelta;
        return b.createdAt.localeCompare(a.createdAt);
      })
      .map((p) => libraryPaperToFeedItem(p) as TaggedRadarFeedItem);
  }, [libraryPaperList, libraryFilter, effectiveDirection, search]);

  const linkedPapersByItemId = useMemo(() => {
    const byId = new Map(libraryPaperList.map((p) => [p.id, p]));
    const byRadarId = new Map(
      libraryPaperList
        .filter((p) => Boolean(p.radarItemId))
        .map((p) => [p.radarItemId!, p]),
    );
    const byUniqueKey = new Map(libraryPaperList.map((p) => [p.uniqueKey, p]));
    const result = new Map<string, (typeof libraryPaperList)[number]>();

    for (const p of libraryPaperList) {
      result.set(`lib:${p.id}`, p);
    }
    for (const row of swipeBaseRows) {
      const matched =
        (row.savedPaper?.id ? byId.get(row.savedPaper.id) : undefined) ??
        byRadarId.get(row.id) ??
        byUniqueKey.get(row.uniqueKey);
      if (matched) result.set(row.id, matched);
    }
    return result;
  }, [libraryPaperList, swipeBaseRows]);

  const isLibrarySource = streamMode === "latest" && feedSource === "library";

  const activePosition = position?.item.startsWith("lib:") === isLibrarySource ? position : undefined;
  // The list has no swipe callback. Reconcile the position with the same
  // rows we are about to render, before history publishes this filter.
  // Never choose a replacement while an incoming link is being resolved.
  if (isLibrarySource && feedReady && !linkTarget && libraryPapersRes.data &&
      (activePosition ? !libraryFeedItems.some((row) => row.id === activePosition.item)
        : viewMode === "list" && libraryFeedItems.length > 0)) {
    const first = libraryFeedItems[0];
    setPosition(first ? { item: first.id, view: "overview", slide: 0 } : undefined);
  }
  const radarIndex = !isLibrarySource && activePosition
    ? swipeBaseRows.findIndex((item) => item.id === activePosition.item) : -1;

  const switchToLibraryVisuals = useCallback(() => {
    setFeedSource("library");
    setLibraryFilter(libraryVisualCount > 0 ? "visual" : "all");
    setSelectedId(null);
    setMobileDetailOpen(false);
    resetSwipeSession();
  }, [libraryVisualCount, resetSwipeSession]);

  const listPartition = partitionRows(
    baseRows,
    status,
    scoreMode,
    fromToday ? "feed" : "relevance",
  );
  const {
    useCuratedGrouping,
    mustReadRows,
    worthWatchingRows,
    visibleUnscoredRows,
    visibleRows,
  } = listPartition;

  // A link identifies a paper, never a rank. Keep both the deck and the
  // history writer paused until hydration and the matching page have settled.
  const linkedItem = linkTarget?.id;
  const targetPage = linkedItem && !isLibrarySource
    ? pages.findIndex((page) => page.items.some((item) => item.id === linkedItem)) : -1;
  const targetVisible = isLibrarySource
    ? libraryFeedItems.some((item) => item.id === linkedItem)
    : viewMode === "list"
      ? visibleRows.some((item) => item.id === linkedItem)
      : radarIndex >= 0;
  useEffect(() => {
    if (!linkTarget || linkTarget.missing || !feedReady || !stateHydratedRef.current) return;
    if (isLibrarySource ? !libraryPapersRes.data || libraryPapersRes.isValidating
      : !radar.data || isValidating) return;
    const { id, detail } = linkTarget;
    let cancelled = false;
    const frame = requestAnimationFrame(async () => {
      if (targetVisible) {
        setLinkTarget(undefined);
        return;
      }
      if (!isLibrarySource && targetPage >= 0 && viewMode === "list" && targetPage !== pageIndex) {
        setListPage({ url: radarUrl, index: targetPage });
        return;
      }
      if (!isLibrarySource && origin && targetPage < 0 && hasMore && !radarError && pages.length <= origin.page + 1) {
        loadMore();
        return;
      }
      const missing = () => {
        // A saved or dismissed paper can leave a queue while its reader is
        // open. Keep the existing return behavior, but explain the change.
        if (origin && (!isLibrarySource || !libraryFeedItems.length)) {
          if (!isLibrarySource && status === "saved") {
            // The other tab invalidated both counts and the library list.
            // Refresh these only on a move, not on every reader return.
            void refreshStatusCounts();
            void mutate("/api/papers");
            void mutate(PAPER_COUNT_URL);
            void mutate(RADAR_LATEST_COUNT);
          }
          toast(tFeed("targetMoved"), true);
          setLinkTarget(undefined);
        } else {
          setLinkTarget({ id, missing: true });
        }
      };
      if (isLibrarySource) {
        const paper = libraryPaperList.find((p) => "lib:" + p.id === id);
        if (!paper) return missing();
        // A matching private entry can contain a newer search than the
        // row in the URL (for example, a reload during the debounce).
        if (entryState) {
          setLinkTarget(undefined);
          return;
        }
        setDetachedFilters(true);
        setQuery("");
        setDebouncedQuery("");
        setDirection("");
        if (paper.pdfStatus !== "ready") setLibraryFilter("all");
        return;
      }
      if (detail) {
        // Beyond the loaded pages, display the verified detail without walking
        // the entire library or changing the cursor of the ordinary queue.
        setLinkedDetail({ url: radarUrl, item: detail });
        setLinkTarget(undefined);
        return;
      }
      try {
        const item = await scopedRequest(session, "/api/radar/" + encodeURIComponent(id), radarItem);
        if (cancelled) return;
        if (item.id !== id || (origin && item.triageStatus !== status)) return missing();
        setDetachedFilters(true);
        setQuery("");
        setDebouncedQuery("");
        setDirection("");
        setStatus(item.triageStatus);
        setLatestScope("all");
        setScoreMode("all");
        setLinkTarget({ id, detail: item });
      } catch {
        if (!cancelled) missing();
      }
    });
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [linkTarget, feedReady, isLibrarySource, libraryPapersRes.data, libraryPapersRes.isValidating,
    libraryPaperList, libraryFeedItems.length, radar.data, isValidating, targetVisible, targetPage, viewMode, pageIndex,
    radarUrl, origin, entryState, hasMore, radarError, pages.length, loadMore, session, status, toast, tFeed,
    refreshStatusCounts, mutate]);

  const activeLow =
    viewMode === "list" && lowSelection?.url === radarUrl
      ? patch(lowSelection.item)
      : undefined;
  const activeMain =
    visibleRows.find((item) => item.id === selectedId) ??
    // Only the review queue shares a history position across modes.
    // Backfill owns its list page and selection independently of the deck.
    (streamMode === "latest" ? visibleRows.find((item) => item.id === activePosition?.item) : undefined) ??
    visibleRows[0];
  const active = activeLow?.triageStatus === status ? activeLow : activeMain;
  // The deck reports a position only for a real card. Completion, an
  // empty group and a filtered-out selection have no callback to retire
  // the old item. Reconcile before publishing this entry, but never
  // turn a loading page or unresolved reader link into an empty queue.
  if (streamMode === "latest" && !isLibrarySource && feedReady && !linkTarget &&
      radar.data && !radarError && !pageLoading) {
    if (viewMode === "list" && active?.id !== activePosition?.item) {
      setPosition(active ? { item: active.id, view: "overview", slide: 0 } : undefined);
    } else if (viewMode === "swipe" && activePosition && radarIndex < 0) {
      setPosition(undefined);
    }
  }
  const snapshot = fromToday || isLibrarySource || detachedFilters
    ? JSON.stringify({ session, status, direction, scoreMode, latestScope, query,
        mode: viewMode, detail: mobileDetailOpen, page: pageIndex, detached: detachedFilters })
    : undefined;
  const todaySnapshot = fromToday ? snapshot : undefined;
  const librarySnapshot = !fromToday && isLibrarySource ? snapshot : undefined;
  const radarSnapshot = !fromToday && !isLibrarySource ? snapshot : undefined;
  const editingRadar = !isLibrarySource && (query !== debouncedQuery || !radar.data);
  useLayoutEffect(() => {
    // Saving advances the queue before the reader opens. Publishing that
    // automatic move with replaceState would supersede the pending push.
    if (linkTarget || !feedReady || readIntent.current || openingReader || streamMode !== "latest") return;
    // A plain list does not create a deep link on selection. Once an
    // address exists, keep it synchronized in either mode. A reader's
    // Back link explicitly restores the paper even on the bare route.
    const readerReturn = origin && "route" in origin && origin.item === activePosition?.item;
    const untouched = !isLibrarySource && !readerReturn && (editingRadar || radarIndex < 0 ||
      (activePosition?.view === "overview" && (radarIndex === 0 || activePosition.item === origin?.item)));
    rememberFeed(session, { source: feedSource, filter: libraryFilter, position: editingRadar ? undefined : activePosition },
      { keepBareUrl: untouched && !todayState && !(fromToday && (query || status !== "new")),
        fromToday, todayState: todaySnapshot, libraryState: librarySnapshot, radarState: radarSnapshot });
  }, [linkTarget, feedReady, openingReader, session, streamMode, feedSource, isLibrarySource, libraryFilter,
    activePosition, radarIndex, origin, fromToday, todayState, todaySnapshot, editingRadar,
    query, status, librarySnapshot, radarSnapshot]);
  const emptyVenues = venues.data?.length === 0;
  const hasActiveFilter =
    Boolean(direction) ||
    scoreMode !== "curated" ||
    (streamMode === "latest" && latestScope !== "latest");

  useEffect(() => {
    if (!undo || pending) return;
    const timer = setTimeout(() => setUndo(undefined), undo.done ? 3000 : UNDO_WINDOW);
    return () => clearTimeout(timer);
  }, [undo, pending]);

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

  function refreshCountsAfterWrite() {
    // Invalidate filtered counts as well when a write finishes after navigation.
    // Keep the paginated feed and its ranking snapshot intact.
    return mutate((key) => typeof key === "string" &&
      key.startsWith("/api/radar/counts?") && key.includes("groupStatuses=1"));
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
    setFailure(undefined);
    setEnrichingId(item.id);
    try {
      const enriched = await request(
        `/api/radar/${item.id}/enrich`,
        enrichResultSchema,
        "POST",
        {},
      );
      patchRadar(item.id, enriched.item);
      const story = parsePaperStory(enriched.item, locale);
      if (story.oneLineZh || story.transfer) toast(t("toastEnrichDone"));
      else toast(t("toastEnrichEmpty"));
    } catch {
      setFailure({ scope: radarUrl, message: t("toastEnrichFailed"), retry: () => void handleEnrichItem(item) });
    } finally {
      setEnrichingId(null);
    }
  }

  async function sync(seed = false) {
    if (syncing) return;
    setUndo(undefined);
    if (seed) {
      setFailure(undefined);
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
        toast(t("toastSeedDone"));
      } catch {
        setFailure({ scope: radarUrl, message: t("toastSeedFailed"), retry: () => void sync(true) });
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

  function commitTriage(
    id: string,
    previous: RadarFeedItem["triageStatus"],
    result: z.infer<typeof triageResultSchema>,
  ) {
    const change = {
      triageStatus: result.item.triageStatus,
      savedPaper: result.paper && { id: result.paper.id, importance: result.paper.importance },
    };
    patchRadar(id, change);
    commitRadarTriage(cache, mutate, id, previous, change);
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
          ((action === "dismiss" || action === "snooze") && item.triageStatus !== "new")))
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
    const previous = revert
      ? ({ save: "saved", dismiss: "dismissed", snooze: "snoozed" } as const)[revert.action]
      : item.triageStatus;
    const setCount = (
      from: RadarFeedItem["triageStatus"],
      to: RadarFeedItem["triageStatus"],
    ) =>
      mutate<z.infer<typeof radarCounts>>(revert?.countsKey ?? countsKey, (current) => {
        if (!current?.statuses || from === to) return current;
        return {
          ...current,
          ...(curated && source !== "low" && current.curatedNew !== undefined && {
            curatedNew: Math.max(0, current.curatedNew + Number(to === "new") - Number(from === "new")),
          }),
          statuses: {
            ...current.statuses,
            [from]: Math.max(0, (current.statuses[from] ?? 0) - 1),
            [to]: (current.statuses[to] ?? 0) + 1,
          },
        };
      }, false);

    setPending(true);
    setFailure(undefined);
    if (!revert) setUndo(undefined);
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

      if (action === "restore" || previous === "dismissed") {
        notifySuggestionChange();
      }
      commitTriage(item.id, previous, updated);
      void revalidateRadarBadge();
      void refreshCountsAfterWrite();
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
        if (previous !== "new") {
          setSessionStats((s) => ({ ...s, [previous]: Math.max(0, s[previous] - 1) }));
        }
        setUndo({ ...revert, done: true, message: t("toastUndone") });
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
        if (action === "save" || action === "dismiss" || action === "snooze") {
          const counter = action === "save" ? "saved" : action === "dismiss" ? "dismissed" : "snoozed";
          setSessionStats((s) => ({ ...s, [counter]: s[counter] + 1 }));
          const rating = updated.paper
            ? PAPER_IMPORTANCE[updated.paper.importance]
            : undefined;
          const ratingText = updated.paper
            ? importanceLabel(updated.paper.importance)
            : "";
          toast("");
          setUndo({
            item,
            action,
            source,
            undoPaperId: updated.undoPaperId,
            countsKey,
            message:
              action === "save"
                ? [
                    rating
                      ? t("toastSavedWithRating", {
                          stars: rating.stars,
                          label: ratingText,
                        })
                      : t("toastSaved"),
                    previous === "new" ? t("toastRemovedFromInbox") : "",
                  ]
                    .filter(Boolean)
                    .join(locale === "en-US" ? " · " : "，")
                : t(action === "snooze" ? "toastLater" : "toastDismissed"),
          });
        } else {
          toast(t(previous === "snoozed" && stream === "latest" ? "toastLaterRestored" : "toastRestored"));
        }
      }
    } catch {
      patchRadar(item.id, { triageStatus: previous });
      void setCount(targetStatus, previous);
      void refreshCountsAfterWrite();
      if (sameScope() && source !== "low") {
        if (
          viewMode === "swipe" &&
          pages.some((page) => page.items.some((row) => row.id === item.id))
        )
          setFocusItemId(item.id);
        if (viewMode === "list" && !revert) setSelectedId(item.id);
      }
      setUndo(undefined);
      setFailure({
        scope: radarUrl,
        message: revert ? t("toastUndoFailed") : t("toastUpdateStatusFailed"),
        retry: () => void act(action, revert, item, options),
      });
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
    setFailure(undefined);
    setPending(true);
    try {
      const paperId = await resolveLibraryPaperId(item, item.savedPaper?.id);
      if (!paperId) throw new Error(t("missingSavedRecord"));
      const updated = await request(`/api/papers/${paperId}`, paper, "PATCH", {
        importance,
      });
      patchRadar(item.id, { savedPaper: updated });
      await revalidatePapers();
      const rating = PAPER_IMPORTANCE[updated.importance];
      toast(
        t("toastUpdatedImportance", {
          stars: rating.stars,
          label: importanceLabel(updated.importance),
        }),
      );
    } catch {
      setFailure({
        scope: radarUrl,
        message: t("toastUpdateImportanceFailed"),
        retry: () => void chooseImportance(item, importance, source),
      });
    } finally {
      setPending(false);
    }
  }

  // Saving a new item removes its own card. Only explicit navigation (not
  // that automatic advance) supersedes the request to open its attachment.
  const endReadIntent = useCallback(() => {
    if (readIntent.current === null) return;
    readIntent.current = null;
    setBusyPdf(false);
  }, [setBusyPdf]);
  const onFeedNavigate = useCallback(() => {
    // A previous smooth scroll may settle after the user clicks Read on
    // the new card. Only a subsequent gesture can cancel this request.
    if (readIntent.current?.interacted) endReadIntent();
  }, [endReadIntent]);

  useLayoutEffect(() => {
    function markInteraction() {
      if (readIntent.current) readIntent.current.interacted = true;
    }
    function onNavigate(event: MouseEvent) {
      markInteraction();
      if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (link instanceof HTMLAnchorElement && (!link.target || link.target === "_self") &&
          !link.hasAttribute("download") && link.origin === location.origin &&
          link.href !== location.href) endReadIntent();
    }
    document.addEventListener("click", onNavigate, true);
    const inputs = ["pointerdown", "keydown", "wheel"] as const;
    for (const input of inputs)
      document.addEventListener(input, markInteraction, { capture: true, passive: true });
    window.addEventListener("popstate", endReadIntent);
    window.addEventListener("pagehide", endReadIntent);
    return () => {
      document.removeEventListener("click", onNavigate, true);
      for (const input of inputs) document.removeEventListener(input, markInteraction, true);
      window.removeEventListener("popstate", endReadIntent);
      window.removeEventListener("pagehide", endReadIntent);
      endReadIntent();
    };
  }, [endReadIntent, session, viewMode, feedSource, libraryFilter, radarUrl, query, listPage, selectedId, lowSelection, mobileDetailOpen]);

  function beginReadIntent() {
    const intent = { interacted: false };
    readIntent.current = intent;
    const href = location.href;
    setBusyPdf(true);
    return {
      current: () => readIntent.current === intent && location.href === href,
      finish: () => { if (readIntent.current === intent) endReadIntent(); },
    };
  }

  function saveReaderOrigin(item: RadarFeedItem, paperId: string, current?: FeedPosition) {
    if (streamMode === "latest") {
      rememberFeed(session, {
        source: feedSource, filter: libraryFilter,
        position: current ?? (activePosition?.item === item.id ? activePosition :
          { item: item.id, view: "overview", slide: 0 }),
      }, {
        fromToday,
        todayState: todaySnapshot,
        libraryState: librarySnapshot,
        radarState: radarSnapshot,
      });
    }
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
  }

  function readItem(item: RadarFeedItem, paperId: string) {
    saveReaderOrigin(item, paperId);
    startOpeningReader(() => router.push("/reader/" + encodeURIComponent(paperId)));
  }

  async function handleReadWithPdf(item: RadarFeedItem, file?: File) {
    if (pending || readIntent.current) return;
    const intent = beginReadIntent();
    setUndo(undefined);
    try {
      const saved = await request(
        `/api/radar/${item.id}/triage`,
        triageResultSchema,
        "POST",
        { action: "save" },
      );
      commitTriage(item.id, item.triageStatus, saved);
      if (saved.addedScholars?.length) {
        window.dispatchEvent(new Event("folio:scholars-updated"));
      }
      void revalidateRadarBadge();
      void refreshCountsAfterWrite();

      const paperId = await resolveLibraryPaperId(item, saved.paper?.id);
      if (!paperId) {
        if (intent.current()) toast(t("toastSavedOpenInLibrary"));
        await revalidatePapers();
        return;
      }

      // A save may resolve to an existing library paper. Never replace its
      // attachment from the inbox or start a second automatic download.
      try {
        const status = saved.paper?.pdfStatus;
        if (file || (status !== "ready" && status !== "downloading")) {
          const result = await fetchPaperPdf(paperId, file, "triage");
          notifyArtifactSourceChanged({ paperId, reason: "attachment_changed" });
          if (intent.current()) toast(t("toastPdfReady", { count: result.pageCount }));
        }
      } catch (error) {
        if (!intent.current()) return;
        if (error instanceof LibraryChanged ||
            (error instanceof ApiFault && [403, 404].includes(error.fault.status))) {
          toast(error.message, true);
          return;
        }
        const message = file ? pdfUploadError(error) : t("toastPdfAutoFailed");
        toast(message, true);
        showErrorOnArrival("/reader/" + encodeURIComponent(paperId), message);
      } finally {
        void revalidatePapers();
      }

      // The library record was committed before fetching the PDF. Keep
      // manual upload and retry available on that same paper after failure.
      if (intent.current()) readItem(item, paperId);
    } catch (error) {
      if (intent.current()) toast(error instanceof LibraryChanged ? error.message : t("toastSaveOrPdfFailed"), true);
    } finally {
      intent.finish();
    }
  }

  async function handleOpenReader(item: RadarFeedItem) {
    if (readIntent.current) return;
    const intent = beginReadIntent();
    try {
      const paperId = await resolveLibraryPaperId(item, item.savedPaper?.id);
      if (!intent.current()) return;
      if (paperId) {
        readItem(item, paperId);
      } else {
        toast(t("toastOpenInLibrary"));
        router.push("/library");
      }
    } finally {
      intent.finish();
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
      const story = getCachedPaperStory(item, locale);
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

  const showDirectionBar =
    streamMode === "latest" &&
    !isLibrarySource &&
    (Boolean(direction) || (directionCounts.data?.directions.length ?? 0) > 0);

  const waiting = !feedReady || Boolean(linkTarget && !linkTarget.missing) || (isLibrarySource
    ? !libraryPapersRes.data || !venues.data || !directions.data
    : !radar.data || !venues.data || !directions.data);
  const showSkeleton = useDelayedLoading(waiting);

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
    (pending || (initialEmpty && Object.values(sessionStats).some((n) => n > 0)));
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
      onSnooze={(item) =>
        void act("snooze", undefined, item, { source: "low" })
      }
    />
  );

  return (
    <>
      <ToolbarPortal>
        <div
          ref={setToolbarEl}
          className={styles.toolbarControls}
          data-backfill-toolbar={streamMode === "backfill" ? "true" : undefined}
          data-compact-toolbar={isCompactTopSlot ? "true" : undefined}
        >
          <div className={styles.toolbarLeft}>
            <div
              className="tabs"
              role="group"
              aria-label={t("statusGroupAria")}
            >
              {TAB_KEYS.map(([key, labelKey]) => {
                const label = t(labelKey);
                const rawCount = statusCounts.data?.statuses?.[key];
                const displayCount =
                  key === "new" &&
                  status === "new" &&
                  scoreMode === "curated"
                    ? remainingTotal ?? statusCounts.data?.curatedNew ?? rawCount
                    : rawCount;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={label}
                    aria-pressed={!isLibrarySource && status === key}
                    onClick={() => {
                      setFeedSource("radar");
                      setStatus(key);
                      setSelectedId(null);
                      setMobileDetailOpen(false);
                      setLowSelection(undefined);
                      resetSwipeSession();
                    }}
                  >
                    <StableLabel>{label}</StableLabel>
                    {statusCounts.data?.statuses && !(key === "snoozed" && stream === "latest") && (
                      <span
                        className={styles.statusCount}
                        title={t("statusCountTitle", { label })}
                      >
                        {displayCount ?? 0}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {streamMode === "latest" && libraryPaperList.length > 0 && (
              <button
                type="button"
                className={styles.librarySourceBtn}
                data-feed-source-library="true"
                aria-pressed={isLibrarySource}
                onClick={() => {
                  if (isLibrarySource) {
                    setFeedSource("radar");
                  } else {
                    setFeedSource("library");
                    setLibraryFilter("all");
                    setSelectedId(null);
                    setMobileDetailOpen(false);
                    resetSwipeSession();
                  }
                }}
              >
                <LibraryBig size={13} aria-hidden="true" />
                <span>{tFeed("sourceLibraryTab")}</span>
                <span
                  className={styles.statusCount}
                  title={tFeed("sourceLibraryCountTitle")}
                >
                  {libraryPaperList.length}
                </span>
              </button>
            )}

            {!hideViewModeToggle && (
              <div
                className="tabs"
                role="group"
                aria-label={t("viewModeGroupAria")}
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "swipe"}
                  onClick={() => setStoredViewMode("swipe")}
                >
                  {t("modeSwipe")}
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  onClick={() => {
                    if (viewMode === "swipe" && !isLibrarySource && activePosition) {
                      const index = pages.findIndex((page) => page.items.some((row) => row.id === activePosition.item));
                      if (index >= 0) {
                        setListPage({ url: radarUrl, index });
                        setLowSelection(undefined);
                        setSelectedId(activePosition.item);
                      }
                    }
                    resetSwipeSession();
                    setMobileDetailOpen(false);
                    setStoredViewMode("list");
                  }}
                >
                  {t("modeList")}
                </button>
              </div>
            )}

            {toolbarLeftExtra}
          </div>

          <div className={styles.toolbarRight}>
            {!isCompactTopSlot && topSlot}
            {renderBackfillFilter ? renderBackfillFilter(scoreMode, (mode) => {
              setScoreMode(mode);
              setSelectedId(null);
              setLowSelection(undefined);
            }) : (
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
                {t("filterButton")}
                {hasActiveFilter && <span className="popover-dot" />}
              </button>

              {filterOpen && (
                <FloatingPanel
                  anchor={filterRef}
                  align="end"
                  onDismiss={() => setFilterOpen(false)}
                  className="popover-panel"
                  role="region"
                  aria-label={t("filterPanelAria")}
                >
                  {isCompactTopSlot && topSlot && (
                    <div
                      className="popover-section"
                      data-compact-interest-controls="true"
                    >
                      <span className="popover-section-title">
                        {t("interestSectionTitle")}
                      </span>
                      <div className={styles.popoverTopSlot}>{topSlot}</div>
                    </div>
                  )}
                  {streamMode === "latest" && status !== "snoozed" && (
                    <div className="popover-section">
                      <span className="popover-section-title">
                        {t("scopeSectionTitle")}
                      </span>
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
                          <span>{t("scopeLatest30")}</span>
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
                          <span>{t("scopeAll")}</span>
                          {latestScope === "all" && <Check />}
                        </button>
                      </div>
                    </div>
                  )}

                  {externalDirection === undefined && (
                    <div className="popover-section">
                      <span className="popover-section-title">
                        {t("directionSectionTitle")}
                      </span>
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
                          <span>{t("allDirections")}</span>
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
                            <span className="truncate">{directionMap.get(d.id)}</span>
                            {direction === d.id && <Check />}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="popover-section">
                    <span className="popover-section-title">
                      {t("relevanceSectionTitle")}
                    </span>
                    <div className="popover-options">
                      {SCORE_MODE_KEYS.map(([mode, labelKey]) => (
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
                          <span>{t(labelKey)}</span>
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
                        {t("resetFilters")}
                      </button>
                    </div>
                  )}
                </FloatingPanel>
              )}
            </div>
            )}
            <label className={"search " + styles.searchWrap}>
              <Search />
              <input
                type="search"
                placeholder={renderBackfillFilter ? t("searchCompact") : t("searchPlaceholder")}
                aria-label={t("searchPlaceholder")}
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
                  {t("loadRecommendedSources")}
                </button>
              ) : null)}
          </div>
        </div>
      </ToolbarPortal>

      {failure?.scope === radarUrl && (
        <InlineError message={failure.message} retry={failure.retry} disabled={pending || busyPdf} />
      )}
      {isLibrarySource && (
        <div className={styles.librarySubBar} data-library-feed-bar="true">
          <span className={styles.librarySubLabel}>
            {tFeed("librarySourceBadge")}
          </span>
          <div className="tabs" role="group" aria-label={tFeed("sourceLibraryTab")}>
            <button
              type="button"
              aria-pressed={libraryFilter === "all"}
              onClick={() => setLibraryFilter("all")}
            >
              {tFeed("sourceLibraryFilterAll")} ({libraryPaperList.length})
            </button>
            <button
              type="button"
              aria-pressed={libraryFilter === "visual"}
              onClick={() => setLibraryFilter("visual")}
            >
              {tFeed("sourceLibraryFilterVisual")} ({libraryVisualCount})
            </button>
          </div>
        </div>
      )}
      {showDirectionBar && (
        <FilterStrip directions className={styles.directionBar} label={t("directionBarAria")}>
            {direction && (
              <button
                type="button"
                className={styles.directionActive}
                onClick={() => setDirection("")}
                aria-label={t("clearDirectionAria", {
                  name: directionMap.get(direction) ?? direction,
                })}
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
        </FilterStrip>
      )}

      {undo && (
        <div role="status" className={"toast-region " + styles.undoRegion}>
          <div className="toast">
            {undo.done ? <CheckCircle2 /> : (
              <svg
                key={undo.item.id}
                className="folio-countdown"
                viewBox="0 0 20 20"
                aria-hidden="true"
                style={{ animationDuration: UNDO_WINDOW + "ms" }}
              >
                <circle cx="10" cy="10" r="8" pathLength="1" fill="none" stroke="currentColor" />
              </svg>
            )}
            <span>{undo.message}</span>
            {!undo.done && <button
              type="button"
              className={styles.undo}
              disabled={pending || busyPdf}
              onClick={() => void act(reverse[undo.item.triageStatus], undo)}
            >
              {t("undo")}
            </button>}
          </div>
        </div>
      )}

      {(isLibrarySource
        ? libraryPapersRes.error && !libraryPapersRes.data
        : (radar.error && !radar.data)) ||
      venues.error ||
      directions.error ? (
        <LoadError
          retry={() => {
            void radar.mutate();
            void libraryPapersRes.mutate();
            void venues.mutate();
            void directions.mutate();
          }}
        />
      ) : waiting || showSkeleton ? (
        showSkeleton ? <ListSkeleton /> : null
      ) : linkTarget?.missing ? (
        <div role="status" className="center">
          <Empty icon={<Search size={32} />} title={tFeed("targetMissing")} description={tFeed("targetMissingHint")}>
            <button type="button" className="secondary" onClick={() => {
              setPosition(undefined);
              setSelectedId(null);
              setLinkTarget(undefined);
            }}>{tFeed("showQueue")}</button>
          </Empty>
        </div>
      ) : isLibrarySource ? (
        libraryFeedItems.length === 0 && libraryPaperList.length > 0 ? (
          <Empty icon={<Search size={32} />} title={t("noMatchingTitle")} description={t("noMatchingDescription")}>
            <button type="button" className="secondary" onClick={() => {
              setQuery("");
              setDebouncedQuery("");
              setDirection("");
              setLibraryFilter("all");
              setPosition(undefined);
              setSelectedId(null);
            }}>{t("clearFilters")}</button>
          </Empty>
        ) : libraryFeedItems.length === 0 ? (
          <Empty
            icon={<Images size={30} />}
            title={tFeed("libraryEmptyTitle")}
            description={tFeed("libraryEmptyDesc")}
          >
            <Link href="/library" className="primary">
              {tFeed("libraryEmptyGoImport")}
            </Link>
          </Empty>
        ) : viewMode === "list" ? (
          <LibraryFeedList
            key={JSON.stringify([libraryFilter, effectiveDirection, search])}
            items={libraryFeedItems}
            linked={linkedPapersByItemId}
            activeId={activePosition?.item}
            onSelect={(item) => {
              if (activePosition?.item !== item.id)
                setPosition({ item: item.id, view: "overview", slide: 0 });
              setStoredViewMode("swipe");
            }}
            onRead={(item) => void handleOpenReader(item)}
          />
        ) : (
          <SwipeFeed
            key="library"
            items={libraryFeedItems}
            showRank={false}
            status="saved"
            sourceSurface="library"
            venueMap={venueMap}
            directionMap={directionMap}
            directions={directionItems}
            profile={profileRes.data}
            linkedPapersByItemId={linkedPapersByItemId}
            libraryVisualCount={libraryVisualCount}
            sessionStats={sessionStats}
            lowRelevanceCount={0}
            totalCount={libraryFeedItems.length}
            hasMore={false}
            loadingMore={false}
            loadMoreError={false}
            onLoadMore={() => {}}
            onRetryLoadMore={() => void libraryPapersRes.mutate()}
            initialPosition={activePosition}
            scope={`library:${libraryFilter}:${search}`}
            onPositionChange={setPosition}
            onReaderJump={saveReaderOrigin}
            onNavigate={onFeedNavigate}
            lowRelevance={null}
            emptyVenues={emptyVenues}
            syncing={syncing}
            pending={pending}
            busyPdf={busyPdf}
            enrichingId={enrichingId}
            focusItemId={focusItemId}
            onFocusHandled={handleFocusHandled}
            onChooseImportance={(item, importance) =>
              void chooseImportance(item, importance)
            }
            onDismiss={() => {}}
            onSnooze={() => {}}
            onRestore={() => {}}
            onEnrich={() => {}}
            onDownloadAndRead={(item) => void handleReadWithPdf(item)}
            onUploadAndRead={(item, file) => void handleReadWithPdf(item, file)}
            onOpenReader={(item) => void handleOpenReader(item)}
            onOpenLibrary={() => {
              endReadIntent();
              router.push("/library");
            }}
          />
        )
      ) : isFeedEmpty ? (
        initialEmpty ? (
          (() => {
            const needsInterest = streamMode === "latest" &&
              desktopRes.data?.personalDiscovery &&
              !directions.data?.some((d) => d.enabled);
            if (needsInterest) {
              return (
                <Empty
                  icon={<RadarArt />}
                  title={emptyTitle ?? t("enableInterest")}
                  description={emptyDescription ?? t("personalHint")}
                >
                  {emptyAction ?? (
                    <div className="flex flex-wrap justify-center gap-2">
                      <Link href="/directions" className="primary">
                        <Compass /> {t("enableInterest")}
                      </Link>
                      {totalPapersCount === 0 && <ImportPdfLink className="secondary" />}
                    </div>
                  )}
                </Empty>
              );
            }
            const offerSetup = isDesktop && onboardingCompleted === false;
            const isZeroPaperColdStart =
              streamMode === "latest" &&
              (emptyVenues ||
                (totalPapersCount === 0 &&
                  (statusCounts.data?.statuses?.new ?? 0) === 0 &&
                  (statusCounts.data?.statuses?.saved ?? 0) === 0 &&
                  (statusCounts.data?.statuses?.dismissed ?? 0) === 0 &&
                  (statusCounts.data?.statuses?.snoozed ?? 0) === 0));
            return (
              <Empty
                icon={<RadarArt />}
                title={
                  emptyTitle ??
                  (isZeroPaperColdStart && onboardingCompleted === true
                    ? t("readyToFetch")
                    : isZeroPaperColdStart
                    ? t("coldStartTitle")
                    : t("emptyQueueTitle"))
                }
                description={
                  emptyDescription ??
                  (isZeroPaperColdStart && onboardingCompleted === true
                    ? t("readyToFetchHint")
                    : isZeroPaperColdStart
                    ? t("coldStartDescription")
                    : t("emptyQueueDescription"))
                }
              >
                {emptyAction ??
                  (isZeroPaperColdStart ? (
                    <div className="flex flex-wrap justify-center gap-2">
                      {offerSetup && (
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
                          {t("startOnboarding")}
                        </button>
                      )}
                      <button
                        type="button"
                        className={offerSetup ? "secondary" : "primary"}
                        disabled={syncing}
                        data-triage-first-sync-btn="true"
                        onClick={() => void startLatestSync()}
                      >
                        <RefreshIcon pending={syncing} />
                        <BusyLabel pending={syncing} idle={t("syncLatestNow")} busy={t("syncingLatest")} />
                      </button>
                      {totalPapersCount === 0 && <ImportPdfLink className="secondary" />}
                      <Link className="inline-flex items-center gap-1 underline" href="/venues">
                        {t("manageVenues")}
                      </Link>
                    </div>
                  ) : (
                    <div className={styles.patrolHintRow}>
                      <span className={styles.patrolBadge}>
                        <Clock size={13} />
                        {t("patrolBadge")}
                      </span>
                      <Link className="secondary" href="/venues">
                        {t("manageVenuesAndPatrol")}
                      </Link>
                      {libraryVisualCount > 0 && (
                        <button
                          type="button"
                          className="primary"
                          data-switch-library-visuals="true"
                          onClick={switchToLibraryVisuals}
                        >
                          <Images size={14} />
                          {tFeed("switchToLibraryVisuals", {
                            count: libraryVisualCount,
                          })}
                        </button>
                      )}
                    </div>
                  ))}
              </Empty>
            );
          })()
        ) : (
          <Empty
            icon={<Search size={32} />}
            title={t("noMatchingTitle")}
            description={t("noMatchingDescription")}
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
                {t("clearFilters")}
              </button>
            )}
          </Empty>
        )
      ) : viewMode === "swipe" ? (
        <SwipeFeed
          items={swipeBaseRows}
          showRank={streamMode === "backfill"}
          status={status}
          sourceSurface="feed_card"
          venueMap={venueMap}
          directionMap={directionMap}
          directions={directionItems}
          profile={profileRes.data}
          linkedPapersByItemId={linkedPapersByItemId}
          libraryVisualCount={libraryVisualCount}
          onSwitchToLibraryVisuals={
            streamMode === "latest" && libraryVisualCount > 0
              ? switchToLibraryVisuals
              : undefined
          }
          sessionStats={sessionStats}
          lowRelevanceCount={lowCount}
          totalCount={remainingTotal ?? 0}
          hasMore={hasMore}
          loadingMore={loadingMore}
          loadMoreError={Boolean(radar.error)}
          onLoadMore={loadMore}
          onRetryLoadMore={() => void radar.mutate()}
          initialPosition={activePosition}
          scope={radarUrl}
          onPositionChange={setPosition}
          onReaderJump={saveReaderOrigin}
          onNavigate={onFeedNavigate}
          lowRelevance={lowRelevance}
          emptyVenues={emptyVenues}
          syncing={syncing}
          pending={pending}
          busyPdf={busyPdf}
          enrichingId={enrichingId}
          focusItemId={focusItemId}
          completionTitle={completionTitle ?? t("completionTitleDefault")}
          showCompletionSync={streamMode === "backfill"}
          refreshLabel={refreshLabel ?? t("refreshLabelDefault")}
          onFocusHandled={handleFocusHandled}
          onChooseImportance={(item, importance) =>
            void chooseImportance(item, importance)
          }
          onDismiss={(item) => void act("dismiss", undefined, item)}
          onSnooze={(item) => void act("snooze", undefined, item)}
          onRestore={(item) => void act("restore", undefined, item)}
          onEnrich={(item) => void handleEnrichItem(item)}
          onDownloadAndRead={(item) => void handleReadWithPdf(item)}
          onUploadAndRead={(item, file) => void handleReadWithPdf(item, file)}
          onOpenReader={(item) => void handleOpenReader(item)}
          onOpenLibrary={() => { endReadIntent(); router.push("/library"); }}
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
                    <section aria-label={t("groupMustRead")}>
                      <div className={styles.sectionHeader}>
                        <span>{t("groupMustRead")}</span>
                        <span>{mustReadRows.length}</span>
                      </div>
                      <ol
                        aria-label={t("queueAria")}
                        className={styles.queueList}
                      >
                        {renderQueueItems(mustReadRows)}
                      </ol>
                    </section>
                  )}

                  {worthWatchingRows.length > 0 && (
                    <section aria-label={t("groupWorthWatching")}>
                      <div className={styles.sectionHeader}>
                        <span>{t("groupWorthWatching")}</span>
                        <span>{worthWatchingRows.length}</span>
                      </div>
                      <ol
                        aria-label={
                          mustReadRows.length === 0
                            ? t("queueAria")
                            : t("worthWatchingQueueAria")
                        }
                        className={styles.queueList}
                      >
                        {renderQueueItems(worthWatchingRows)}
                      </ol>
                    </section>
                  )}

                  {visibleUnscoredRows.length > 0 && (
                    <section aria-label={t("groupUnscored")}>
                      <div className={styles.sectionHeader}>
                        <span>{t("groupUnscored")}</span>
                        <span>{visibleUnscoredRows.length}</span>
                      </div>
                      <ol
                        aria-label={t("queueAria")}
                        className={styles.queueList}
                      >
                        {renderQueueItems(visibleUnscoredRows)}
                      </ol>
                    </section>
                  )}
                </>
              ) : (
                <ol aria-label={t("queueAria")} className={styles.queueList}>
                  {renderQueueItems(visibleRows)}
                </ol>
              )}
              {(pages.length > 1 || hasMore) && (
                <nav
                  className={styles.pageControls}
                  aria-label={t("paginationAria")}
                  aria-busy={pageLoading}
                >
                  <button
                    type="button"
                    className="secondary"
                    disabled={pageIndex === 0 || pageLoading}
                    onClick={() => void showListPage(pageIndex - 1)}
                  >
                    {t("prevPage")}
                  </button>
                  <span
                    title={
                      streamMode === "backfill" && visibleRows.length
                        ? t("pageRangeTitle", {
                            from: pageOffset + 1,
                            to: pageOffset + visibleRows.length,
                            total: fmt.number(pages[0]?.meta.total ?? 0),
                          })
                        : undefined
                    }
                  >
                    {streamMode === "backfill"
                      ? t("pageOfTotal", {
                          page: pageIndex + 1,
                          total: Math.max(
                            pageIndex + 1,
                            Math.ceil(
                              (pages[0]?.meta.total ?? 0) / RADAR_PAGE_SIZE,
                            ),
                          ),
                        })
                      : t("pageNumber", { page: pageIndex + 1 })}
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
                      ? t("loadingShort")
                      : radar.error
                        ? t("retryNextPage")
                        : t("nextPage")}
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
              onDownloadAndRead={(item) => void handleReadWithPdf(item)}
              onUploadAndRead={(item, file) =>
                void handleReadWithPdf(item, file)
              }
              onOpenReader={(item) => void handleOpenReader(item)}
              onBackToList={() => setMobileDetailOpen(false)}
              pending={pending}
              busyPdf={busyPdf}
              enriching={enrichingId === active.id}
            />
          ) : (
            <div className="center">
              <p className="muted">{t("selectLeftPrompt")}</p>
            </div>
          )}
        </div>
      )}

      <FeedExploreHostSlot />
    </>
  );
}
