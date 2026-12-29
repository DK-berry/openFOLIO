"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  BarChart3,
  BookmarkPlus,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileUp,
  Heart,
  Layers,
  Lightbulb,
  LoaderCircle,
  MessageCircle,
  RotateCcw,
  Sigma,
  Sparkles,
  ThumbsDown,
} from "lucide-react";
import { useFormat, useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import {
  DEFAULT_PAPER_IMPORTANCE,
  PAPER_IMPORTANCE,
  type Direction,
  type Paper,
  type PaperImportance,
  type RadarFeedItem,
  type ResearchProfile,
  type Venue,
} from "@/shared";
import type { FigureClipItemV1 } from "@/shared/figure-gallery-v1";
import { hasHighRadarMatch, isDegenerateRadarCopy } from "@/shared/radar-copy";
import { annotationToken, pdfAccess } from "@/shared/pdf-access";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import {
  dispatchOpenScholar,
  useScholarDrawer,
} from "../scholars/scholar-context";
import { PutAside } from "../desk/controls";
import { useDesk } from "../desk/provider";
import { libraryFetch } from "../api";
import { BusyIcon, BusyLabel, RefreshIcon } from "../ui/timing";
import { useToast } from "../ui/feedback";
import { FeedInterestActions } from "../interests/triage-interest-bar";
import { isTemporaryExplorationActive } from "../interests/signal-adapter";
import { INTEREST_TEMP_SESSION_EVENT } from "@/shared/interests";
import { fetchGalleryClips } from "../gallery/gallery-api";
import { cleanAcademicTitle } from "./editorial-abstract";
import {
  formatIngestedFreshness,
  formatVenueWithYear,
  localizeArrivalTag,
  localizeVenueTier,
  RadarRank,
} from "./publication";
import type { TaggedRadarFeedItem } from "./use-radar-pages";
import {
  extractStructuredAuthors,
  formatAuthorRoleLabel,
  type StructuredAuthor,
} from "./story-parser";
import {
  resolveSwipeIndex,
  swipeWindow,
  type SwipeAnchor,
} from "./swipe-window";
import {
  FEED_PERSPECTIVES,
  useFeedT,
  type FeedPerspective,
} from "./feed-i18n";
import {
  discoverPaperRegions,
  getCachedDiscovery,
  type DiscoveryResult,
} from "./feed-pdf-discovery";
import { buildPaperPerspectiveBundle } from "./feed-perspective-model";
import type { FeedPosition } from "./feed-position";
import { PerspectivePanels } from "./perspective-panels";
import {
  emitFeedInterestSignal,
  MIN_VIEW_DWELL_MS,
} from "./adapters/recommendation-adapter";
import styles from "./swipe-feed.module.css";

export type AskPaperDetail = {
  id: string;
  title: string;
  venue: string | null;
  year: string | null;
  abstract: string | null;
  aiTldr: string | null;
  aiTransferNote: string | null;
  externalUrl: string | null;
};

type SwipeFeedProps = {
  items: TaggedRadarFeedItem[];
  showRank: boolean;
  status: string;
  sourceSurface?: "feed_card" | "library";
  venueMap: Map<string, Venue>;
  directionMap: Map<string, string>;
  directions?: readonly Direction[];
  profile?: ResearchProfile;
  linkedPapersByItemId?: Map<string, Paper>;
  libraryVisualCount?: number;
  onSwitchToLibraryVisuals?: () => void;
  sessionStats: { saved: number; dismissed: number; snoozed: number };
  lowRelevanceCount: number;
  totalCount: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: boolean;
  initialPosition?: FeedPosition;
  scope: string;
  onPositionChange: (position: FeedPosition) => void;
  onReaderJump: (item: RadarFeedItem, paperId: string, position: FeedPosition) => void;
  onNavigate: () => void;
  onLoadMore: () => void;
  onRetryLoadMore: () => void;
  lowRelevance: ReactNode;
  emptyVenues: boolean;
  syncing: boolean;
  pending: boolean;
  busyPdf: boolean;
  enrichingId: string | null;
  focusItemId: string | null;
  completionTitle?: string;
  showCompletionSync?: boolean;
  refreshLabel?: string;
  onFocusHandled: () => void;
  onChooseImportance: (
    item: RadarFeedItem,
    importance: PaperImportance,
  ) => void;
  onDismiss: (item: RadarFeedItem) => void;
  onSnooze: (item: RadarFeedItem) => void;
  onRestore: (item: RadarFeedItem) => void;
  onEnrich: (item: RadarFeedItem) => void;
  onDownloadAndRead: (item: RadarFeedItem) => void;
  onUploadAndRead: (item: RadarFeedItem, file: File) => void;
  onOpenReader: (item: RadarFeedItem) => void;
  onOpenLibrary: () => void;
  onSync?: () => void;
};

const EMPTY_DECK_INDICES: Record<"model" | "experiment" | "formula", number> = {
  model: 0,
  experiment: 0,
  formula: 0,
};

function getTierBadge(
  item: RadarFeedItem,
  venue?: Venue,
  venueAbbr?: string | null,
): string | null {
  const raw =
    item.venueTier?.trim() ||
    venue?.rankValue?.trim() ||
    (venue?.connectorType === "arxiv"
      ? "arXiv"
      : venue?.connectorType === "hf_papers"
        ? "HF"
        : null);
  return formatVenueTierLabel(raw, venueAbbr ?? venue?.abbr ?? item.venueAbbr);
}

function formatDisplayDate(item: RadarFeedItem): string | null {
  if (item.publicationDate?.trim()) return item.publicationDate.trim();
  if (item.publishedAt?.trim()) return item.publishedAt.slice(0, 10);
  return null;
}

function deriveVenueInfo(
  item: RadarFeedItem,
  venue: Venue | undefined,
  fallbackLabel: string,
): { abbr: string; fullName: string | null } {
  const fullName =
    item.venueFullName?.trim() || venue?.fullName?.trim() || null;
  if (venue?.abbr) {
    return {
      abbr: venue.abbr,
      fullName: fullName && fullName !== venue.abbr ? fullName : null,
    };
  }
  const rawAbbr = item.venueAbbr?.trim() || item.rawVenue?.trim();
  if (rawAbbr) {
    return {
      abbr: rawAbbr,
      fullName: fullName && fullName !== rawAbbr ? fullName : null,
    };
  }
  if (fullName) return { abbr: fullName, fullName: null };
  if (item.arxivId) return { abbr: "arXiv", fullName: null };
  if (item.externalUrl) {
    try {
      const host = new URL(item.externalUrl).hostname.toLowerCase();
      if (host.includes("arxiv.org")) return { abbr: "arXiv", fullName: null };
      if (host.includes("openreview.net"))
        return { abbr: "OpenReview", fullName: null };
      if (host.includes("aclanthology.org"))
        return { abbr: "ACL Anthology", fullName: null };
      if (host.includes("proceedings.mlr.press"))
        return { abbr: "PMLR", fullName: null };
      if (host.includes("dl.acm.org")) return { abbr: "ACM DL", fullName: null };
      if (host.includes("ieeexplore.ieee.org"))
        return { abbr: "IEEE", fullName: null };
      if (host.includes("sciencedirect.com"))
        return { abbr: "Elsevier", fullName: null };
      if (host.includes("link.springer.com"))
        return { abbr: "Springer", fullName: null };
      if (host.includes("nature.com")) return { abbr: "Nature", fullName: null };
      if (host.includes("science.org"))
        return { abbr: "Science", fullName: null };
    } catch {
      // Ignore malformed external URLs
    }
  }
  return { abbr: fallbackLabel, fullName: null };
}

export function SwipeFeed({
  items,
  showRank,
  status,
  sourceSurface = "feed_card",
  venueMap,
  directionMap,
  directions,
  profile,
  linkedPapersByItemId,
  libraryVisualCount = 0,
  onSwitchToLibraryVisuals,
  sessionStats,
  lowRelevanceCount,
  totalCount,
  hasMore,
  loadingMore,
  loadMoreError,
  initialPosition,
  scope,
  onPositionChange,
  onReaderJump,
  onNavigate,
  onLoadMore,
  onRetryLoadMore,
  lowRelevance,
  emptyVenues,
  syncing,
  pending,
  busyPdf,
  enrichingId,
  focusItemId,
  completionTitle,
  showCompletionSync = false,
  refreshLabel,
  onFocusHandled,
  onChooseImportance,
  onDismiss,
  onSnooze,
  onRestore,
  onEnrich,
  onDownloadAndRead,
  onUploadAndRead,
  onOpenReader,
  onOpenLibrary,
  onSync,
}: SwipeFeedProps) {
  const t = useT("triage");
  const { t: tFeed } = useFeedT();
  const { locale, nowMs } = useLocale();
  const fmt = useFormat();
  const { session } = useDesk();
  const resolvedCompletionTitle = completionTitle ?? t("completionTitleDefault");
  const resolvedRefreshLabel = refreshLabel ?? t("refreshLabelDefault");

  const trackRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<RadarFeedItem | null>(null);

  const { findFollowedScholar } = useScholarDrawer();
  const toast = useToast();
  const [readingTaskIds, setReadingTaskIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [addingTaskId, setAddingTaskId] = useState<string | null>(null);

  // Per-paper remembered perspective & horizontal deck index (preserves position, zero cross-bleed)
  const [perspectivesByItem, setPerspectivesByItem] = useState<
    Map<string, FeedPerspective>
  >(() => new Map(initialPosition ? [[initialPosition.item, initialPosition.view]] : []));
  const [deckIndicesByItem, setDeckIndicesByItem] = useState<
    Map<string, Record<"model" | "experiment" | "formula", number>>
  >(() => {
    const indices = new Map<string, typeof EMPTY_DECK_INDICES>();
    if (initialPosition?.slide) {
      indices.set(initialPosition.item, {
        ...EMPTY_DECK_INDICES,
        [initialPosition.view]: initialPosition.slide,
      });
    }
    return indices;
  });

  // Bounded on-demand gallery clips & PDF region discovery state (keyed strictly by paperId / attachment)
  const [clipsByPaperId, setClipsByPaperId] = useState<
    Map<string, FigureClipItemV1[]>
  >(() => new Map());
  const [discoveryByKey, setDiscoveryByKey] = useState<
    Map<string, DiscoveryResult>
  >(() => new Map());
  const [discoveringKey, setDiscoveringKey] = useState<string | null>(null);
  const [discoveryRetryNonce, setDiscoveryRetryNonce] = useState(0);

  const [anchor, setAnchor] = useState<SwipeAnchor & { scope: string }>(() => ({
    id: initialPosition?.item ?? null,
    index: 0,
    scope,
  }));
  const [expandedAuthors, setExpandedAuthors] = useState<Set<string>>(
    () => new Set(),
  );
  const [askedId, setAskedId] = useState<string | null>(null);

  const showCompletion =
    sourceSurface === "feed_card" && status === "new" && !hasMore;
  const hasTail = showCompletion || hasMore;
  const totalSlides = items.length + Number(hasTail);
  const ids = useMemo(() => items.map((item) => item.id), [items]);
  const clampedActiveIndex = resolveSwipeIndex(
    anchor.scope === scope ? anchor : { id: anchor.id, index: 0 },
    ids,
    hasTail,
  );
  const isCompletionActive =
    showCompletion && clampedActiveIndex === items.length;
  const activeItem = items[clampedActiveIndex] ?? null;
  const { start, end } = swipeWindow(clampedActiveIndex, totalSlides);

  const activeLinkedPaper = activeItem
    ? linkedPapersByItemId?.get(activeItem.id)
    : undefined;
  const activePaperId = activeLinkedPaper?.id ?? activeItem?.savedPaper?.id ?? null;
  const activeAttachment = activeLinkedPaper
    ? annotationToken(activeLinkedPaper)
    : undefined;
  const activeDiscoveryKey =
    activePaperId && activeAttachment
      ? `${activePaperId}:${activeAttachment}`
      : null;

  // Bounded on-demand clip lookup for ONLY the active visible paper
  useEffect(() => {
    if (!activePaperId) return;
    const clipKey = activeDiscoveryKey ?? activePaperId;
    if (clipsByPaperId.has(clipKey)) return;
    const controller = new AbortController();
    void fetchGalleryClips(
      { paperId: activePaperId, limit: 16 },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setClipsByPaperId((prev) => {
          const next = new Map(prev);
          next.set(clipKey, res.items);
          return next;
        });
      })
      .catch(() => {
        // Non-blocking: missing clips must never block feed browsing
      });
    return () => controller.abort();
  }, [activePaperId, activeDiscoveryKey, clipsByPaperId]);

  const hadDiscoveryMountRef = useRef(false);

  // Bounded on-demand auto-discovery for ONLY the active visible paper's unclipped local PDF
  useEffect(() => {
    if (!activeLinkedPaper || !activeDiscoveryKey) {
      return;
    }
    const existing =
      discoveryByKey.get(activeDiscoveryKey) ??
      getCachedDiscovery(activeLinkedPaper.id, activeAttachment);
    if (existing && discoveryRetryNonce === 0) {
      hadDiscoveryMountRef.current = true;
      return;
    }

    const controller = new AbortController();
    // Run immediately on first visible paper; debounce 80ms during rapid paper switching
    const settleDelay = hadDiscoveryMountRef.current ? 80 : 0;
    hadDiscoveryMountRef.current = true;
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      setDiscoveringKey(activeDiscoveryKey);
      void discoverPaperRegions({
        paper: activeLinkedPaper,
        session,
        signal: controller.signal,
      })
        .then((result) => {
          if (controller.signal.aborted || !result) return;
          const resultKey = `${result.paperId}:${result.attachment}`;
          if (resultKey !== activeDiscoveryKey) return;
          setDiscoveryRetryNonce(0);
          setDiscoveryByKey((prev) => {
            const next = new Map(prev);
            next.set(resultKey, result);
            return next;
          });
        })
        .finally(() => {
          setDiscoveringKey((curr) =>
            curr === activeDiscoveryKey ? null : curr,
          );
        });
    }, settleDelay);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    activeLinkedPaper,
    activeAttachment,
    activeDiscoveryKey,
    discoveryByKey,
    discoveryRetryNonce,
    session,
  ]);

  // D.md real dwell tracker (>= 4000ms visible dwell on non-overview perspective ONLY)
  const activePerspective: FeedPerspective = activeItem
    ? (perspectivesByItem.get(activeItem.id) ?? "overview")
    : "overview";
  const emittedDwellRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!activeItem || activePerspective === "overview") return;
    const dwellVisitKey = `${activeItem.id}:${activePerspective}`;
    if (emittedDwellRef.current.has(dwellVisitKey)) return;

    let visibleStart =
      !isTemporaryExplorationActive() && document.visibilityState === "visible"
        ? Date.now()
        : null;
    let accumulatedMs = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const emitNow = (totalMs: number) => {
      if (emittedDwellRef.current.has(dwellVisitKey)) return;
      emittedDwellRef.current.add(dwellVisitKey);
      emitFeedInterestSignal({
        signalKind: "view_dwell",
        paperId: activePaperId ?? undefined,
        radarItemId: sourceSurface === "feed_card" ? activeItem.id : undefined,
        view: activePerspective,
        kind:
          activePerspective === "model"
            ? "model"
            : activePerspective === "experiment"
              ? "experiment"
              : activePerspective === "formula"
                ? "formula"
                : "text",
        attachment: activeAttachment,
        dwellMs: totalMs,
        sourceSurface,
        occurredAt: Date.now(),
      });
    };

    const armTimer = () => {
      if (timer) clearTimeout(timer);
      if (visibleStart === null) return;
      const remaining = Math.max(0, MIN_VIEW_DWELL_MS - accumulatedMs);
      timer = setTimeout(() => {
        const now = Date.now();
        const total = accumulatedMs + (visibleStart ? now - visibleStart : 0);
        if (total >= MIN_VIEW_DWELL_MS) emitNow(total);
      }, remaining);
    };

    const onVisChange = () => {
      if (document.visibilityState === "visible" && !isTemporaryExplorationActive()) {
        if (visibleStart === null) {
          visibleStart = Date.now();
          armTimer();
        }
      } else if (visibleStart !== null) {
        accumulatedMs += Date.now() - visibleStart;
        visibleStart = null;
        if (timer) clearTimeout(timer);
      }
    };

    armTimer();
    const syncTemporary = () => queueMicrotask(onVisChange);
    window.addEventListener(INTEREST_TEMP_SESSION_EVENT, syncTemporary);
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener(INTEREST_TEMP_SESSION_EVENT, syncTemporary);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [
    activeItem,
    activePerspective,
    activePaperId,
    activeAttachment,
    sourceSurface,
  ]);

  async function handleAddReadingTask(item: TaggedRadarFeedItem) {
    if (addingTaskId === item.id || readingTaskIds.has(item.id)) return;
    setAddingTaskId(item.id);
    try {
      const res = await libraryFetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "reading",
          title: cleanAcademicTitle(item.title).slice(0, 300),
          ...(sourceSurface === "feed_card" ? { radarItemId: item.id } : {}),
          ...(item.externalUrl ? { sourceUrl: item.externalUrl } : {}),
          ...(item.savedPaper?.id ? { paperId: item.savedPaper.id } : {}),
        }),
      });
      if (res.ok) {
        setReadingTaskIds((prev) => new Set(prev).add(item.id));
        window.dispatchEvent(new Event("folio:tasks-updated"));
        toast(t("toastAddedReadingList"));
      } else {
        const raw = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        if (res.status === 409) {
          setReadingTaskIds((prev) => new Set(prev).add(item.id));
          toast(raw?.error?.message || t("toastAlreadyReadingList"));
        } else {
          toast(raw?.error?.message || t("toastAddReadingListFailed"), true);
        }
      }
    } catch {
      toast(t("toastAddReadingListFailed"), true);
    } finally {
      setAddingTaskId(null);
    }
  }

  function slideHeight(track: HTMLElement) {
    return (
      track
        .querySelector<HTMLElement>("[data-swipe-slide]")
        ?.getBoundingClientRect().height ?? track.clientHeight
    );
  }

  function handleScroll() {
    const track = trackRef.current;
    if (!track) return;
    const step = slideHeight(track);
    if (!step) return;
    const index = Math.max(
      0,
      Math.min(totalSlides - 1, Math.round(track.scrollTop / step)),
    );
    if (index !== clampedActiveIndex) onNavigate();
    const id = items[index]?.id ?? null;
    setAnchor((previous) =>
      previous.id === id && previous.index === index && previous.scope === scope
        ? previous
        : { id, index, scope },
    );
  }

  const scrollToSlide = useCallback(
    (index: number, behavior: ScrollBehavior = "smooth") => {
      const track = trackRef.current;
      if (!track) return;
      if (behavior === "smooth") onNavigate();
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
        .matches
        ? "instant"
        : behavior;
      track.scrollTo({
        top: Math.max(0, index) * slideHeight(track),
        behavior: motion,
      });
    },
    [onNavigate],
  );

  useLayoutEffect(() => {
    if (clampedActiveIndex !== anchor.index || anchor.scope !== scope)
      scrollToSlide(clampedActiveIndex, "instant");
  }, [anchor.index, anchor.scope, clampedActiveIndex, scope, scrollToSlide]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let height = track.clientHeight;
    const observer = new ResizeObserver(() => {
      if (track.clientHeight === height) return;
      height = track.clientHeight;
      scrollToSlide(clampedActiveIndex, "instant");
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, [clampedActiveIndex, scrollToSlide]);

  // Vertical wheel handler: strictly vertical-dominant, ignores horizontal/diagonal swipes & inner scroll room
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let lastAdvanceAt = -1000;

    function onWheel(event: WheelEvent) {
      if (!track || totalSlides <= 1) return;
      const absY = Math.abs(event.deltaY);
      const absX = Math.abs(event.deltaX);
      if (absY < 20 || absY <= absX * 1.25) {
        return;
      }
      let node = event.target instanceof HTMLElement ? event.target : null;
      while (node && node !== track) {
        if (node.scrollHeight > node.clientHeight + 2) {
          const style = window.getComputedStyle(node);
          if (style.overflowY === "auto" || style.overflowY === "scroll") {
            const canScrollDown =
              event.deltaY > 0 &&
              node.scrollTop + node.clientHeight < node.scrollHeight - 2;
            const canScrollUp = event.deltaY < 0 && node.scrollTop > 2;
            if (canScrollDown || canScrollUp) return;
            break;
          }
        }
        node = node.parentElement;
      }

      event.preventDefault();
      const now = performance.now();
      if (now - lastAdvanceAt < 380) return;
      const step = slideHeight(track);
      if (!step) return;
      const current = Math.round(track.scrollTop / step);
      const next = Math.max(
        0,
        Math.min(totalSlides - 1, current + (event.deltaY > 0 ? 1 : -1)),
      );
      if (next === current) return;
      lastAdvanceAt = now;
      scrollToSlide(next, "smooth");
    }

    track.addEventListener("wheel", onWheel, { passive: false });
    return () => track.removeEventListener("wheel", onWheel);
  }, [scrollToSlide, totalSlides]);

  useEffect(() => {
    if (!focusItemId) return;
    const index = items.findIndex((item) => item.id === focusItemId);
    if (index < 0) return;
    const frame = requestAnimationFrame(() => {
      setAnchor({ id: focusItemId, index, scope });
      scrollToSlide(index, "instant");
      onFocusHandled();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusItemId, items, onFocusHandled, scope, scrollToSlide]);

  const activeId = activeItem?.id;
  const activeSlide = activeId && activePerspective !== "overview" && activePerspective !== "inspiration"
    ? deckIndicesByItem.get(activeId)?.[activePerspective] ?? 0 : 0;
  useEffect(() => {
    if (activeId) onPositionChange({ item: activeId, view: activePerspective, slide: activeSlide });
  }, [activeId, activePerspective, activeSlide, onPositionChange]);

  useEffect(() => {
    if (hasMore && clampedActiveIndex >= items.length - 4) onLoadMore();
  }, [clampedActiveIndex, hasMore, items.length, onLoadMore]);

  useEffect(() => {
    if (!askedId) return;
    const timer = setTimeout(() => setAskedId(null), 900);
    return () => clearTimeout(timer);
  }, [askedId]);

  function toggleAuthors(id: string) {
    setExpandedAuthors((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleAskPaper(item: RadarFeedItem, venue: Venue | undefined) {
    const year =
      item.publicationDate?.slice(0, 4) ??
      item.publishedAt?.slice(0, 4) ??
      null;
    const detail: AskPaperDetail = {
      id: item.savedPaper?.id ?? item.id,
      title: item.title,
      venue: venue?.abbr ?? item.venueAbbr ?? null,
      year,
      abstract: item.abstract,
      aiTldr: isDegenerateRadarCopy(item.aiTldr) ? null : item.aiTldr,
      aiTransferNote: isDegenerateRadarCopy(item.aiTransferNote)
        ? null
        : item.aiTransferNote,
      externalUrl: item.externalUrl,
    };
    window.dispatchEvent(
      new CustomEvent<AskPaperDetail>("folio:ask-paper", { detail }),
    );
    setAskedId(item.id);
  }

  function triggerUploadFor(item: RadarFeedItem) {
    uploadTargetRef.current = item;
    fileInputRef.current?.click();
  }

  function openAuthorDrawer(author: StructuredAuthor, item: RadarFeedItem) {
    const matchedScholar = findFollowedScholar(
      author.name,
      item.matchedScholarIds,
    );
    if (author.openAlexId) {
      dispatchOpenScholar({
        openAlexId: author.openAlexId,
        name: author.name,
      });
      return;
    }
    if (matchedScholar) {
      dispatchOpenScholar({
        openAlexId: matchedScholar.openAlexId,
        name: matchedScholar.displayName,
      });
      return;
    }
    dispatchOpenScholar({
      name: author.name,
      doi: item.doi,
      workKey: item.uniqueKey,
    });
  }

  const progressPercent =
    items.length === 0
      ? 100
      : isCompletionActive
        ? 100
        : Math.round(
            ((clampedActiveIndex + 1) / Math.max(items.length, totalCount)) *
              100,
          );

  const counterText =
    items.length === 0
      ? t("doneCounter")
      : isCompletionActive
        ? t("doneCounter")
        : showRank
          ? `#${clampedActiveIndex + 1} / ${fmt.number(Math.max(items.length, totalCount))}`
          : `${clampedActiveIndex + 1} / ${Math.max(items.length, totalCount)}`;

  const actionsDisabled = pending || busyPdf;

  return (
    <div
      className={styles.feedShell}
      data-swipe-feed="true"
      data-feed-composition="studio-spread"
    >
      {/* Delicate 2px progress track */}
      <div className={styles.progressTrack} aria-hidden="true">
        <div
          className={styles.progressFill}
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Unified top-right position + vertical step controls (zero action-dock overlap) */}
      <div className={styles.topRightChrome}>
        <div className={styles.counterPill} data-feed-counter="true">
          {counterText}
        </div>
        {totalSlides > 1 && (
          <div
            className={styles.topStepGroup}
            role="group"
            aria-label={t("pageNavAria")}
          >
            <button
              type="button"
              className={styles.stepBtn}
              aria-label={t("prevPaper")}
              title={t("prevPaper")}
              disabled={clampedActiveIndex <= 0}
              onClick={() => scrollToSlide(clampedActiveIndex - 1, "smooth")}
            >
              <ChevronUp />
            </button>
            <button
              type="button"
              className={styles.stepBtn}
              aria-label={t("nextPaper")}
              title={t("nextPaper")}
              disabled={clampedActiveIndex >= totalSlides - 1}
              onClick={() => scrollToSlide(clampedActiveIndex + 1, "smooth")}
            >
              <ChevronDown />
            </button>
          </div>
        )}
      </div>

      {/* Shared hidden PDF upload input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label={t("pickLocalPdfAria")}
        style={{ display: "none" }}
        onChange={(e) => {
          const picked = e.target.files?.[0];
          const target = uploadTargetRef.current ?? activeItem;
          uploadTargetRef.current = null;
          if (picked && target) {
            onUploadAndRead(target, picked);
          }
          e.target.value = "";
        }}
      />

      {/* Full-viewport vertical snap scroll track */}
      <div
        ref={trackRef}
        className={styles.feedTrack}
        role="region"
        aria-label={t("swipeFeedAria")}
        onScroll={handleScroll}
      >
        {start > 0 && (
          <div
            aria-hidden="true"
            className={styles.spacer}
            style={{ "--skip": start } as CSSProperties}
          />
        )}

        {items.slice(start, end).map((item, offset) => {
          const idx = start + offset;
          const venue = venueMap.get(item.venueId ?? "");
          const venueInfo = deriveVenueInfo(item, venue, t("venueFallback"));
          const venueBadge = formatVenueWithYear(
            venueInfo.abbr,
            venue?.kind,
            item.publishedAt,
            item.publicationDate,
          );
          const tierBadge = localizeVenueTier(
            getTierBadge(item, venue, venueBadge.abbr),
            locale,
          );
          const arrivalTag = localizeArrivalTag(item.arrivalTag, locale);
          const displayDate = formatDisplayDate(item);
          const showDisplayDate =
            Boolean(displayDate) &&
            !(venueBadge.yearIncluded && displayDate === venueBadge.year);
          const ingestedLabel =
            !showRank &&
            sourceSurface === "feed_card" &&
            item.stream === "latest"
              ? formatIngestedFreshness(item.fetchedAt, nowMs, locale)
              : null;
          const matchedDirections = item.matchedDirectionIds
            .map((did) => directionMap.get(did))
            .filter((name): name is string => Boolean(name))
            .slice(0, 2);
          const access = pdfAccess(item);
          const saved = item.triageStatus === "saved";
          const importance =
            item.savedPaper?.importance ?? DEFAULT_PAPER_IMPORTANCE;
          const stars = PAPER_IMPORTANCE[importance].stars;
          const restorable =
            sourceSurface === "feed_card" &&
            (item.triageStatus === "dismissed" ||
              item.triageStatus === "snoozed");
          const isActive = clampedActiveIndex === idx;
          const authorsOpen = expandedAuthors.has(item.id);
          const isEnriching = enrichingId === item.id;
          const authorLayout = extractStructuredAuthors(item);

          const linkedPaper = linkedPapersByItemId?.get(item.id);
          const paperId = linkedPaper?.id ?? item.savedPaper?.id ?? null;
          const attachment = linkedPaper
            ? annotationToken(linkedPaper)
            : undefined;
          const discoveryKey =
            paperId && attachment ? `${paperId}:${attachment}` : null;
          const discovery = discoveryKey
            ? (discoveryByKey.get(discoveryKey) ??
              getCachedDiscovery(paperId!, attachment))
            : null;
          const isDiscovering = Boolean(
            discoveryKey && discoveringKey === discoveryKey,
          );
          const clips = paperId ? (clipsByPaperId.get(discoveryKey ?? paperId) ?? []) : [];

          const perspective: FeedPerspective =
            perspectivesByItem.get(item.id) ?? "overview";
          const deckIndices =
            deckIndicesByItem.get(item.id) ?? EMPTY_DECK_INDICES;

          const bundle = buildPaperPerspectiveBundle({
            item,
            linkedPaper,
            clips,
            discovery,
            discovering: isDiscovering,
            profile,
            directions,
            directionNames: matchedDirections,
            locale,
          });

          const totalVisualCount =
            bundle.counts.model +
            bundle.counts.experiment +
            bundle.counts.formula;

          const materialLabel =
            bundle.materialKind === "pdf_discovering"
              ? tFeed("materialPdfDiscovering")
              : bundle.materialKind === "pdf_with_visuals"
                ? tFeed("materialPdfDiscovered", { count: totalVisualCount })
                : bundle.materialKind === "gallery_clips"
                  ? tFeed("materialGalleryClips", { count: totalVisualCount })
                  : bundle.materialKind === "abstract_only"
                    ? tFeed("materialAbstractOnly")
                    : bundle.pageCount
                      ? tFeed("materialPdfReady", { pages: bundle.pageCount })
                      : tFeed("materialLocalPdf");

          const materialTone =
            bundle.materialKind === "pdf_with_visuals" ||
            bundle.materialKind === "gallery_clips"
              ? "ready"
              : bundle.materialKind === "pdf_discovering"
                ? "discovering"
                : "neutral";

          const setPerspective = (next: FeedPerspective) => {
            setPerspectivesByItem((prev) => {
              const map = new Map(prev);
              map.set(item.id, next);
              return map;
            });
          };

          const setDeckIndex = (
            bucket: "model" | "experiment" | "formula",
            next: number,
          ) => {
            setDeckIndicesByItem((prev) => {
              const map = new Map(prev);
              const curr = map.get(item.id) ?? EMPTY_DECK_INDICES;
              map.set(item.id, { ...curr, [bucket]: next });
              return map;
            });
          };

          const perspectiveItems: Array<{
            id: FeedPerspective;
            label: ReactNode;
            badge?: ReactNode;
          }> = [
            {
              id: "overview",
              label: (
                <>
                  <Sparkles className={styles.lensIcon} aria-hidden="true" />
                  <span>{tFeed("perspectiveOverview")}</span>
                </>
              ),
            },
            {
              id: "model",
              label: (
                <>
                  <Layers className={styles.lensIcon} aria-hidden="true" />
                  <span>{tFeed("perspectiveModel")}</span>
                </>
              ),
              badge:
                bundle.counts.model > 0 ? (
                  <span className={styles.lensBadge} data-lens-count="model">
                    {bundle.counts.model}
                  </span>
                ) : undefined,
            },
            {
              id: "experiment",
              label: (
                <>
                  <BarChart3 className={styles.lensIcon} aria-hidden="true" />
                  <span>{tFeed("perspectiveExperiment")}</span>
                </>
              ),
              badge:
                bundle.counts.experiment > 0 ? (
                  <span
                    className={styles.lensBadge}
                    data-lens-count="experiment"
                  >
                    {bundle.counts.experiment}
                  </span>
                ) : undefined,
            },
            {
              id: "formula",
              label: (
                <>
                  <Sigma className={styles.lensIcon} aria-hidden="true" />
                  <span>{tFeed("perspectiveFormula")}</span>
                </>
              ),
              badge:
                bundle.counts.formula > 0 ? (
                  <span className={styles.lensBadge} data-lens-count="formula">
                    {bundle.counts.formula}
                  </span>
                ) : undefined,
            },
            {
              id: "inspiration",
              label: (
                <>
                  <Lightbulb className={styles.lensIcon} aria-hidden="true" />
                  <span>{tFeed("perspectiveInspiration")}</span>
                </>
              ),
            },
          ];

          const identityMeta = (
            <div className={styles.identityMeta} data-venue-bar="true">
              <div className={styles.identityPrimaryLine}>
                <span
                  className={styles.venueBadge}
                  title={venueInfo.fullName ?? venueBadge.label}
                >
                  <span
                    className={styles.venueAbbr}
                    data-venue-badge="true"
                    data-venue-kind={
                      venueBadge.isConference ? "conference" : "journal"
                    }
                  >
                    {venueBadge.label}
                  </span>
                </span>
                {tierBadge && <span className={styles.pill}>{tierBadge}</span>}
                {arrivalTag && (
                  <span
                    className={`${styles.pill} ${styles.arrivalPill}`}
                    data-arrival-tag="true"
                    title={arrivalTag}
                  >
                    {arrivalTag}
                  </span>
                )}
                {item.classic && (
                  <span className={styles.pill}>{t("highClassicBadge")}</span>
                )}
                {hasHighRadarMatch(item) && (
                  <span className={styles.highMatch}>{t("highMatch")}</span>
                )}
                {showRank && <RadarRank item={item} ordinal={idx + 1} />}
              </div>

              {(showDisplayDate || ingestedLabel || (item.citationCount ?? 0) > 0 || (access && !linkedPaper)) && (
                <div className={styles.identitySecondaryLine}>
                  {showDisplayDate && (
                    <span className={styles.metaText}>{displayDate}</span>
                  )}
                  {ingestedLabel && (
                    <>
                      {showDisplayDate && (
                        <span className={styles.metaSep} aria-hidden="true">
                          ·
                        </span>
                      )}
                      <span
                        className={styles.metaText}
                        data-ingested-freshness="true"
                      >
                        {ingestedLabel}
                      </span>
                    </>
                  )}
                  {(item.citationCount ?? 0) > 0 && (
                    <>
                      {(showDisplayDate || ingestedLabel) && (
                        <span className={styles.metaSep} aria-hidden="true">
                          ·
                        </span>
                      )}
                      <span className={styles.metaText}>
                        {t("citationsCount", {
                          count: item.citationCount ?? 0,
                        })}
                      </span>
                    </>
                  )}
                  {access && !linkedPaper && (
                    <>
                      {(showDisplayDate || ingestedLabel || (item.citationCount ?? 0) > 0) && (
                        <span className={styles.metaSep} aria-hidden="true">
                          ·
                        </span>
                      )}
                      <span className={styles.metaText}>
                        {access === "open" ? t("freeFullText") : t("tryFetchPdf")}
                      </span>
                    </>
                  )}
                </div>
              )}

              <div className={styles.identityTagsLine}>
                {matchedDirections.map((dirName) => (
                  <span
                    key={dirName}
                    className={`${styles.pill} ${styles.directionPill}`}
                    title={dirName}
                  >
                    {dirName}
                  </span>
                ))}
                <span
                  className={styles.materialPill}
                  data-tone={materialTone}
                  data-material-badge={bundle.materialKind}
                >
                  {isDiscovering && (
                    <LoaderCircle size={11} className="animate-spin" />
                  )}
                  {materialLabel}
                </span>
              </div>
            </div>
          );

          const heroBlock = (
            <div className={styles.heroBlock}>
              <h2 className={styles.headline}>
                {cleanAcademicTitle(item.title)}
              </h2>

              {(authorLayout.featured.length > 0 || saved) && (
                <div
                  className={styles.authorPillsRow}
                  role="group"
                  aria-label={t("authorsAria")}
                  data-author-chips="true"
                >
                  {authorLayout.featured.map((author, aIdx) => {
                    const matchedScholar = findFollowedScholar(
                      author.name,
                      item.matchedScholarIds,
                    );
                    const isFollowed = Boolean(matchedScholar);
                    const roleLabel = formatAuthorRoleLabel(author.role, locale);
                    const isCorr =
                      author.role === "corresponding" ||
                      author.role === "first_corresponding";
                    const displayName = isCorr ? `${author.name}*` : author.name;
                    return (
                      <button
                        key={`${author.name}-${aIdx}`}
                        type="button"
                        className={styles.authorChip}
                        data-author-pill="true"
                        data-author-role={author.role}
                        data-followed={isFollowed ? "true" : undefined}
                        title={
                          author.affiliation
                            ? `${displayName} · ${author.affiliation}`
                            : t("viewScholarTitle", { name: author.name })
                        }
                        onClick={() => openAuthorDrawer(author, item)}
                      >
                        {isFollowed && (
                          <span
                            className={styles.authorFollowedDot}
                            aria-label={t("followedScholarAria")}
                          />
                        )}
                        {roleLabel && (
                          <span className={styles.authorRoleTag}>
                            {roleLabel}
                          </span>
                        )}
                        <span className={styles.authorChipName}>
                          {displayName}
                        </span>
                        {author.affiliation && (
                          <span className={styles.authorAffiliation}>
                            · {author.affiliation}
                          </span>
                        )}
                      </button>
                    );
                  })}

                  {authorsOpen &&
                    authorLayout.coauthors.map((author, cIdx) => {
                      const matchedScholar = findFollowedScholar(
                        author.name,
                        item.matchedScholarIds,
                      );
                      const isFollowed = Boolean(matchedScholar);
                      return (
                        <button
                          key={`co-${author.name}-${cIdx}`}
                          type="button"
                          className={styles.authorPill}
                          data-author-pill="true"
                          data-followed={isFollowed ? "true" : undefined}
                          title={
                            author.affiliation
                              ? `${author.name} · ${author.affiliation}`
                              : t("viewScholarTitle", { name: author.name })
                          }
                          onClick={() => openAuthorDrawer(author, item)}
                        >
                          {isFollowed && (
                            <span
                              className={styles.authorFollowedDot}
                              aria-label={t("followedScholarAria")}
                            />
                          )}
                          <span>{author.name}</span>
                          {author.affiliation && (
                            <span className={styles.authorAffiliation}>
                              · {author.affiliation}
                            </span>
                          )}
                        </button>
                      );
                    })}

                  {authorLayout.coauthors.length > 0 && (
                    <button
                      type="button"
                      className={styles.authorMorePill}
                      aria-expanded={authorsOpen}
                      onClick={() => toggleAuthors(item.id)}
                    >
                      {authorsOpen
                        ? t("collapseCoauthors")
                        : t("moreCoauthors", {
                            count: authorLayout.coauthors.length,
                          })}
                    </button>
                  )}

                  {saved && (
                    <span className={styles.savedChip}>{t("savedChip")}</span>
                  )}
                </div>
              )}
            </div>
          );

          const actionDock = (
            <div
              className={styles.actionDock}
              role="group"
              aria-label={t("quickActionsAria")}
              data-feed-action-dock="true"
            >
              <div className={styles.dockPrimaryGroup}>
                {saved || linkedPaper ? (
                  <button
                    type="button"
                    className={styles.dockBtn}
                    data-variant="primary"
                    aria-label={t("openReader")}
                    disabled={actionsDisabled}
                    onClick={() => onOpenReader(item)}
                  >
                    <BusyIcon pending={busyPdf}>
                      <BookOpen />
                    </BusyIcon>
                    <span>{t("openReaderShort")}</span>
                  </button>
                ) : access ? (
                  <button
                    type="button"
                    className={styles.dockBtn}
                    data-variant="primary"
                    aria-label={t("downloadAndRead")}
                    disabled={actionsDisabled}
                    onClick={() => onDownloadAndRead(item)}
                  >
                    <BusyIcon pending={busyPdf}>
                      <BookOpen />
                    </BusyIcon>
                    <span>{t("downloadAndReadShort")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.dockBtn}
                    data-variant="primary"
                    aria-label={t("uploadAndRead")}
                    disabled={actionsDisabled}
                    onClick={() => triggerUploadFor(item)}
                  >
                    <BusyIcon pending={busyPdf}>
                      <FileUp />
                    </BusyIcon>
                    <span>{t("uploadAndReadShort")}</span>
                  </button>
                )}

                <ImportancePicker
                  className={styles.dockBtn}
                  data-variant={saved ? "saved" : undefined}
                  aria-label={
                    saved ? t("savedWithStarsAria", { stars }) : t("saveFirst")
                  }
                  disabled={actionsDisabled}
                  value={saved ? importance : undefined}
                  onChoose={(value) => onChooseImportance(item, value)}
                >
                  <Heart fill={saved ? "currentColor" : "none"} />
                  <span>
                    {saved ? (
                      <ImportanceStars>{stars}</ImportanceStars>
                    ) : (
                      t("saveShort")
                    )}
                  </span>
                </ImportancePicker>

                <PutAside
                  variant="inline"
                  className={styles.dockBtn}
                  label={tFeed("putPaperOnDesk")}
                  source={
                    paperId
                      ? { paperId }
                      : { radarId: item.id }
                  }
                  disabled={actionsDisabled}
                />

                <button
                  type="button"
                  className={styles.dockBtn}
                  data-variant={askedId === item.id ? "pulsed" : undefined}
                  aria-label={t("askPaper")}
                  onClick={() => handleAskPaper(item, venue)}
                >
                  <MessageCircle />
                  <span>{t("askPaperShort")}</span>
                </button>
              </div>

              <div className={styles.dockSecondaryGroup}>
                <button
                  type="button"
                  className={styles.dockBtn}
                  data-variant={
                    readingTaskIds.has(item.id) ? "saved" : "subtle"
                  }
                  aria-label={
                    readingTaskIds.has(item.id)
                      ? t("inReadingList")
                      : t("addToReadingList")
                  }
                  disabled={addingTaskId === item.id}
                  data-swipe-add-reading-list="true"
                  onClick={() => void handleAddReadingTask(item)}
                >
                  {readingTaskIds.has(item.id) ? <Check /> : <BookmarkPlus />}
                  <span>
                    {readingTaskIds.has(item.id)
                      ? t("inReadingListShort")
                      : t("readingListShort")}
                  </span>
                </button>

                {sourceSurface === "feed_card" && item.triageStatus === "new" && (
                  <button
                    type="button"
                    className={styles.dockBtn}
                    data-variant="subtle"
                    aria-label={t("readLater")}
                    title={t("laterHint")}
                    disabled={actionsDisabled}
                    onClick={() => onSnooze(item)}
                  >
                    <Clock />
                    <span>{t("tabLater")}</span>
                  </button>
                )}

                {restorable ? (
                  <button
                    type="button"
                    className={styles.dockBtn}
                    data-variant="subtle"
                    aria-label={t("restoreInbox")}
                    disabled={actionsDisabled}
                    onClick={() => onRestore(item)}
                  >
                    <RotateCcw />
                    <span>{t("restoreShort")}</span>
                  </button>
                ) : (
                  sourceSurface === "feed_card" &&
                  status === "new" &&
                  !saved && (
                    <button
                      type="button"
                      className={styles.dockBtn}
                      data-variant="subtle"
                      aria-label={t("notInterested")}
                      disabled={actionsDisabled}
                      onClick={() => onDismiss(item)}
                    >
                      <ThumbsDown />
                      <span>{t("notInterested")}</span>
                    </button>
                  )
                )}

                {item.externalUrl && (
                  <a
                    href={item.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.dockBtn}
                    data-variant="subtle"
                    aria-label={t("viewSource")}
                  >
                    <ExternalLink />
                    <span>{t("viewSourceShort")}</span>
                  </a>
                )}
              </div>
            </div>
          );

          const panelsNode = (
            <PerspectivePanels
              item={item}
              perspective={perspective}
              bundle={bundle}
              deckIndices={deckIndices}
              onDeckIndexChange={setDeckIndex}
              onSelectPerspective={setPerspective}
              sourceSurface={sourceSurface}
              libraryVisualCount={libraryVisualCount}
              onSwitchToLibraryVisuals={onSwitchToLibraryVisuals}
              isEnriching={isEnriching}
              actionsDisabled={actionsDisabled}
              onEnrich={onEnrich}
              onDownloadAndRead={onDownloadAndRead}
              onTriggerUpload={triggerUploadFor}
              onOpenReader={onOpenReader}
              onAskPaper={(paperItem) => handleAskPaper(paperItem, venue)}
              onRetryDiscovery={() => setDiscoveryRetryNonce((n) => n + 1)}
              onBeforeReaderJump={() => {
                onNavigate();
                if (paperId) onReaderJump(item, paperId, {
                  item: item.id,
                  view: perspective,
                  slide: perspective === "overview" || perspective === "inspiration" ? 0 : deckIndices[perspective],
                });
              }}
            />
          );

          return (
            <section
              key={item.id}
              className={styles.slide}
              data-swipe-slide={idx}
              data-active-slide={isActive ? "true" : "false"}
              data-paper-id={item.id}
              data-active-perspective={perspective}
              aria-label={t("slideAria", { index: idx + 1, title: item.title })}
            >
              <div className={styles.stage}>
                <article
                  className={styles.storyCard}
                  data-story-card="true"
                  data-composition="studio-spread"
                >
                  <div className={styles.spreadGrid}>
                    <div className={styles.spreadAside}>
                      {identityMeta}
                      {heroBlock}
                      <div
                        className={styles.spreadLensNav}
                        role="tablist"
                        aria-label={tFeed("perspectiveGroupAria")}
                        data-perspective-bar="true"
                      >
                        {FEED_PERSPECTIVES.map((pid) => {
                          const entry = perspectiveItems.find(
                            (p) => p.id === pid,
                          )!;
                          const activeTab = perspective === pid;
                          return (
                            <button
                              key={pid}
                              type="button"
                              role="tab"
                              aria-selected={activeTab}
                              data-perspective-tab={pid}
                              className={styles.spreadLensBtn}
                              onClick={() => setPerspective(pid)}
                            >
                              {entry.label}
                              {entry.badge}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className={styles.spreadMain}>
                      <div className={styles.cardBody} data-card-body="true">
                        {isActive && (
                          <FeedInterestActions
                            paperId={bundle.paperId ?? undefined}
                            radarItemId={sourceSurface === "feed_card" ? item.id : undefined}
                          />
                        )}
                        {panelsNode}
                      </div>
                    </div>
                  </div>
                  {actionDock}
                </article>
              </div>
            </section>
          );
        })}

        {/* Load more slide */}
        {hasMore && end > items.length && (
          <section className={styles.slide} data-swipe-slide={items.length}>
            <div className={styles.stage} style={{ alignItems: "center" }}>
              <button
                type="button"
                className="secondary"
                disabled={loadingMore}
                onClick={loadMoreError ? onRetryLoadMore : onLoadMore}
              >
                {loadMoreError ? (
                  t("retryLoad")
                ) : (
                  <BusyLabel
                    pending={loadingMore}
                    idle={t("loadMore")}
                    busy={t("loadingMore")}
                  />
                )}
              </button>
            </div>
          </section>
        )}

        {/* Completion Slide */}
        {showCompletion && end > items.length && (
          <section
            className={styles.slide}
            data-swipe-slide={items.length}
            data-active-slide={isCompletionActive ? "true" : "false"}
            data-completion-slide="true"
            aria-label={resolvedCompletionTitle}
          >
            <div className={styles.completionCard}>
              <div className={styles.completionIcon} aria-hidden="true">
                <CheckCircle2 />
              </div>
              <h2 className={styles.completionTitle}>
                {items.length === 0 && lowRelevanceCount > 0
                  ? t("completionHighRelevanceDone")
                  : resolvedCompletionTitle}
              </h2>
              <p className={styles.completionSummary}>
                {items.length === 0 && lowRelevanceCount > 0
                  ? t("completionSummaryFiltered", {
                      ...sessionStats,
                      filtered: lowRelevanceCount,
                    })
                  : t("completionSummary", sessionStats)}
              </p>
              {!showCompletionSync && (
                <p className={styles.patrolCaption}>
                  <Clock size={13} />
                  {t("patrolCaption")}
                </p>
              )}
              <div className={styles.completionActions}>
                {showCompletionSync && onSync && (
                  <button
                    type="button"
                    className="primary"
                    disabled={syncing || emptyVenues}
                    onClick={onSync}
                  >
                    <RefreshIcon pending={syncing} />
                    {resolvedRefreshLabel}
                  </button>
                )}
                {libraryVisualCount > 0 && onSwitchToLibraryVisuals && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={onSwitchToLibraryVisuals}
                  >
                    {tFeed("switchToLibraryVisuals", {
                      count: libraryVisualCount,
                    })}
                  </button>
                )}
                <button
                  type="button"
                  className={showCompletionSync ? "secondary" : "primary"}
                  onClick={onOpenLibrary}
                >
                  {t("goToLibrary")}
                </button>
              </div>
              {lowRelevance}
            </div>
          </section>
        )}

        {end < totalSlides && (
          <div
            aria-hidden="true"
            className={styles.spacer}
            style={{ "--skip": totalSlides - end } as CSSProperties}
          />
        )}
        <div aria-hidden="true" className={styles.peekSpacer} />
      </div>
    </div>
  );
}
