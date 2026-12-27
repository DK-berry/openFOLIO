"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  type CSSProperties,
  type ReactNode,
  useRef,
  useState,
} from "react";
import {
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
  LoaderCircle,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  Sparkles,
  ThumbsDown,
} from "lucide-react";
import {
  DEFAULT_PAPER_IMPORTANCE,
  PAPER_IMPORTANCE,
  type PaperImportance,
  type RadarFeedItem,
  type Venue,
} from "@/shared";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import { hasHighRadarMatch, isDegenerateRadarCopy } from "@/shared/radar-copy";
import { elsevierDoi } from "@/shared/elsevier-doi";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import {
  dispatchOpenScholar,
  useScholarDrawer,
} from "../scholars/scholar-context";
import { PutAside } from "../desk/controls";
import { libraryFetch } from "../api";
import { useToast } from "../ui/feedback";
import { cleanAcademicTitle, EditorialAbstract } from "./editorial-abstract";
import {
  formatIngestedFreshness,
  formatVenueWithYear,
  RadarRank,
} from "./publication";
import type { TaggedRadarFeedItem } from "./use-radar-pages";
import {
  extractStructuredAuthors,
  formatAuthorRoleLabel,
  parsePaperStory,
  type StructuredAuthor,
} from "./story-parser";
import {
  resolveSwipeIndex,
  swipeWindow,
  type SwipeAnchor,
} from "./swipe-window";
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
  venueMap: Map<string, Venue>;
  directionMap: Map<string, string>;
  sessionStats: { saved: number; dismissed: number };
  lowRelevanceCount: number;
  totalCount: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: boolean;
  initialActiveId: string | null;
  scope: string;
  onActiveItemChange: (id: string | null) => void;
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
  onRestore: (item: RadarFeedItem) => void;
  onEnrich: (item: RadarFeedItem) => void;
  onDownloadAndRead: (item: RadarFeedItem) => void;
  onUploadAndRead: (item: RadarFeedItem, file: File) => void;
  onOpenReader: (item: RadarFeedItem) => void;
  onOpenLibrary: () => void;
  onSync?: () => void;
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
  venue?: Venue,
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
      if (host.includes("dl.acm.org"))
        return { abbr: "ACM DL", fullName: null };
      if (host.includes("ieeexplore.ieee.org"))
        return { abbr: "IEEE", fullName: null };
      if (host.includes("sciencedirect.com"))
        return { abbr: "Elsevier", fullName: null };
      if (host.includes("link.springer.com"))
        return { abbr: "Springer", fullName: null };
      if (host.includes("onlinelibrary.wiley.com"))
        return { abbr: "Wiley", fullName: null };
      if (host.includes("tandfonline.com"))
        return { abbr: "Taylor & Francis", fullName: null };
      if (host.includes("nature.com"))
        return { abbr: "Nature", fullName: null };
      if (host.includes("science.org"))
        return { abbr: "Science", fullName: null };
    } catch {
      // Ignore malformed external URLs
    }
  }
  return { abbr: "学术文献", fullName: null };
}

export function SwipeFeed({
  items,
  showRank,
  status,
  venueMap,
  directionMap,
  sessionStats,
  lowRelevanceCount,
  totalCount,
  hasMore,
  loadingMore,
  loadMoreError,
  initialActiveId,
  scope,
  onActiveItemChange,
  onLoadMore,
  onRetryLoadMore,
  lowRelevance,
  emptyVenues,
  syncing,
  pending,
  busyPdf,
  enrichingId,
  focusItemId,
  completionTitle = "待审阅队列已全部看完",
  showCompletionSync = false,
  refreshLabel = "继续补档",
  onFocusHandled,
  onChooseImportance,
  onDismiss,
  onRestore,
  onEnrich,
  onDownloadAndRead,
  onUploadAndRead,
  onOpenReader,
  onOpenLibrary,
  onSync,
}: SwipeFeedProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<RadarFeedItem | null>(null);

  const { findFollowedScholar } = useScholarDrawer();
  const toast = useToast();
  const [readingTaskIds, setReadingTaskIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [addingTaskId, setAddingTaskId] = useState<string | null>(null);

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
          radarItemId: item.id,
          ...(item.externalUrl ? { sourceUrl: item.externalUrl } : {}),
          ...(item.savedPaper?.id ? { paperId: item.savedPaper.id } : {}),
        }),
      });
      if (res.ok) {
        setReadingTaskIds((prev) => new Set(prev).add(item.id));
        window.dispatchEvent(new Event("folio:tasks-updated"));
        toast("已加入精读清单");
      } else {
        const raw = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        if (res.status === 409) {
          setReadingTaskIds((prev) => new Set(prev).add(item.id));
          toast(raw?.error?.message || "该论文已在精读清单中");
        } else {
          toast(raw?.error?.message || "加入精读清单失败，请重试", true);
        }
      }
    } catch {
      toast("加入精读清单失败，请重试", true);
    } finally {
      setAddingTaskId(null);
    }
  }

  const [anchor, setAnchor] = useState<SwipeAnchor & { scope: string }>(() => ({
    id: initialActiveId,
    index: 0,
    scope,
  }));
  const [expandedAuthors, setExpandedAuthors] = useState<Set<string>>(
    () => new Set(),
  );
  const [askedId, setAskedId] = useState<string | null>(null);

  const showCompletion = status === "new" && !hasMore;
  const hasTail = showCompletion || hasMore;
  const totalSlides = items.length + Number(hasTail);
  const ids = items.map((item) => item.id);
  const clampedActiveIndex = resolveSwipeIndex(
    anchor.scope === scope ? anchor : { id: anchor.id, index: 0 },
    ids,
    hasTail,
  );
  const isCompletionActive =
    showCompletion && clampedActiveIndex === items.length;
  const activeItem = items[clampedActiveIndex] ?? null;
  const { start, end } = swipeWindow(clampedActiveIndex, totalSlides);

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
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
        .matches
        ? "instant"
        : behavior;
      track.scrollTo({
        top: Math.max(0, index) * slideHeight(track),
        behavior: motion,
      });
    },
    [],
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

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let lastAdvanceAt = -1000;

    function onWheel(event: WheelEvent) {
      if (!track || totalSlides <= 1) return;
      if (
        Math.abs(event.deltaY) < 18 ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ) {
        return;
      }
      // If wheel originated inside an inner scrollable body that still has room in the scroll direction, let it scroll naturally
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
      if (now - lastAdvanceAt < 340) return;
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

  useEffect(() => {
    onActiveItemChange(activeItem?.id ?? null);
  }, [activeItem?.id, onActiveItemChange]);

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
      id: item.id,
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
      ? "已看完"
      : isCompletionActive
        ? "已看完"
        : showRank
          ? `#${clampedActiveIndex + 1} / ${Math.max(items.length, totalCount).toLocaleString("zh-CN")}`
          : `${clampedActiveIndex + 1} / ${Math.max(items.length, totalCount)}`;

  const actionsDisabled = pending || busyPdf;

  return (
    <div className={styles.feedShell} data-swipe-feed="true">
      {/* Hairline progress indicator */}
      <div className={styles.progressTrack} aria-hidden="true">
        <div
          className={styles.progressFill}
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Subtle counter pill */}
      <div className={styles.counterPill} data-feed-counter="true">
        {counterText}
      </div>

      {/* Shared hidden PDF upload input for non-OA papers */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="选择本地 PDF 并阅读"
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

      {/* Full-viewport vertical snap scroll container */}
      <div
        ref={trackRef}
        className={styles.feedTrack}
        role="region"
        aria-label="沉浸式审阅流"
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
          const venueInfo = deriveVenueInfo(item, venue);
          const venueBadge = formatVenueWithYear(
            venueInfo.abbr,
            venue?.kind,
            item.publishedAt,
            item.publicationDate,
          );
          const tierBadge = getTierBadge(item, venue, venueBadge.abbr);
          const displayDate = formatDisplayDate(item);
          const showDisplayDate =
            Boolean(displayDate) &&
            !(venueBadge.yearIncluded && displayDate === venueBadge.year);
          const ingestedLabel =
            !showRank && item.stream === "latest"
              ? formatIngestedFreshness(item.fetchedAt)
              : null;
          const matchedDirections = item.matchedDirectionIds
            .map((did) => directionMap.get(did))
            .filter((name): name is string => Boolean(name))
            .slice(0, 2);
          const hasOaPdf = Boolean(item.oaPdfUrl || item.arxivId);
          const canDownloadPdf = hasOaPdf || Boolean(elsevierDoi(item.doi));
          const saved = item.triageStatus === "saved";
          const importance =
            item.savedPaper?.importance ?? DEFAULT_PAPER_IMPORTANCE;
          const stars = PAPER_IMPORTANCE[importance].stars;
          const dismissed = item.triageStatus === "dismissed";
          const isActive = clampedActiveIndex === idx;
          const authorsOpen = expandedAuthors.has(item.id);
          const isEnriching = enrichingId === item.id;
          const story = parsePaperStory(item);
          const authorLayout = extractStructuredAuthors(item);
          const hasAiDigest = Boolean(story.oneLineZh || story.transfer);

          return (
            <section
              key={item.id}
              className={styles.slide}
              data-swipe-slide={idx}
              data-active-slide={isActive ? "true" : "false"}
              data-paper-id={item.id}
              aria-label={`第 ${idx + 1} 篇论文：${item.title}`}
            >
              <div className={styles.stage}>
                <article className={styles.storyCard} data-story-card="true">
                  {/* 1. Prominent Venue & Credibility Bar */}
                  <div className={styles.eyebrowRow} data-venue-bar="true">
                    <div className={styles.eyebrowLeft}>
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
                      {tierBadge && (
                        <span className={`${styles.pill} ${styles.tierPill}`}>
                          {tierBadge}
                        </span>
                      )}
                      {item.arrivalTag && (
                        <span
                          className={`${styles.pill} ${styles.arrivalPill}`}
                          data-arrival-tag="true"
                          title={item.arrivalTag}
                        >
                          {item.arrivalTag}
                        </span>
                      )}
                      {item.classic && (
                        <span
                          className={`${styles.pill} ${styles.classicPill}`}
                        >
                          高引经典
                        </span>
                      )}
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
                          <span className={styles.metaSep} aria-hidden="true">
                            ·
                          </span>
                          <span className={styles.metaText}>
                            引用 {item.citationCount}
                          </span>
                        </>
                      )}
                    </div>

                    <div className={styles.eyebrowRight}>
                      {showRank && <RadarRank item={item} ordinal={idx + 1} />}
                      {matchedDirections.map((dirName) => (
                        <span
                          key={dirName}
                          className={`${styles.pill} ${styles.directionPill}`}
                          title={dirName}
                        >
                          {dirName}
                        </span>
                      ))}
                      {hasHighRadarMatch(item) && (
                        <span className={styles.highMatch}>高匹配</span>
                      )}
                      {canDownloadPdf && (
                        <span className={styles.metaText}>
                          {hasOaPdf ? "免费全文" : "可尝试获取 PDF"}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Scrollable Core Body */}
                  <div className={styles.cardBody} data-card-body="true">
                    {/* 2. Original English Title (Primary Hero Typography — NEVER replaced by Chinese) */}
                    <div className={styles.heroBlock}>
                      <h2 className={styles.headline}>
                        {cleanAcademicTitle(item.title)}
                      </h2>

                      {/* 3. First Author & Corresponding Author (*) WITH Institutions */}
                      {(authorLayout.featured.length > 0 || saved) && (
                        <div
                          className={styles.authorPillsRow}
                          role="group"
                          aria-label="论文作者与机构"
                          data-author-chips="true"
                        >
                          {authorLayout.featured.map((author, aIdx) => {
                            const matchedScholar = findFollowedScholar(
                              author.name,
                              item.matchedScholarIds,
                            );
                            const isFollowed = Boolean(matchedScholar);
                            const roleLabel = formatAuthorRoleLabel(
                              author.role,
                            );
                            const isCorr =
                              author.role === "corresponding" ||
                              author.role === "first_corresponding";
                            const displayName = isCorr
                              ? `${author.name}*`
                              : author.name;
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
                                    : `查看 ${author.name} 的学者档案`
                                }
                                onClick={() => openAuthorDrawer(author, item)}
                              >
                                {isFollowed && (
                                  <span
                                    className={styles.authorFollowedDot}
                                    aria-label="已关注学者"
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
                                  data-followed={
                                    isFollowed ? "true" : undefined
                                  }
                                  title={
                                    author.affiliation
                                      ? `${author.name} · ${author.affiliation}`
                                      : `查看 ${author.name} 的学者档案`
                                  }
                                  onClick={() => openAuthorDrawer(author, item)}
                                >
                                  {isFollowed && (
                                    <span
                                      className={styles.authorFollowedDot}
                                      aria-label="已关注学者"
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
                                ? "收起合著者"
                                : `+${authorLayout.coauthors.length} 位合著者`}
                            </button>
                          )}

                          {saved && (
                            <span className={styles.savedChip}>已收藏</span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 4. AI Concise Digest & Personalized Inspiration (Unified order: Title -> AI Digest -> Abstract) */}
                    {hasAiDigest && (
                      <section
                        className={styles.aiDigestBox}
                        aria-label="AI 速读与启发"
                        data-ai-digest="true"
                      >
                        {story.oneLineZh && (
                          <div className={styles.digestRow}>
                            <span className={styles.digestLabel}>
                              一句话看懂
                            </span>
                            <p className={styles.digestText}>
                              {story.oneLineZh}
                            </p>
                          </div>
                        )}
                        {story.transfer && (
                          <div className={styles.transferRow}>
                            <span className={styles.transferLabel}>
                              <Sparkles />
                              对你的启发
                            </span>
                            <p className={styles.transferText}>
                              {story.transfer}
                            </p>
                          </div>
                        )}
                      </section>
                    )}

                    {/* 5. Nature / Readwise-Grade Editorial Abstract (generous 9-line budget when no AI digest) */}
                    <EditorialAbstract
                      key={item.id}
                      itemId={item.id}
                      abstract={item.abstract}
                      defaultExpanded={false}
                      collapsedLines={hasAiDigest ? 4 : 9}
                      headerAction={
                        !hasAiDigest ? (
                          <button
                            type="button"
                            className={styles.enrichHeaderPill}
                            data-ai-enrich-prompt="true"
                            disabled={isEnriching || actionsDisabled}
                            onClick={() => onEnrich(item)}
                          >
                            {isEnriching ? (
                              <>
                                <LoaderCircle
                                  size={12}
                                  className="animate-spin"
                                />
                                生成中…
                              </>
                            ) : (
                              <>
                                <Sparkles size={12} />
                                生成 AI 速读
                              </>
                            )}
                          </button>
                        ) : undefined
                      }
                      emptyFallback={
                        !hasAiDigest
                          ? "这篇论文暂未提供摘要，可点击「生成 AI 速读」或打开原文查看。"
                          : undefined
                      }
                      variant="card"
                    />
                  </div>
                </article>

                {/* 6. Right Apple Liquid Glass Vertical Action Rail */}
                <div
                  className={styles.actionRail}
                  role="group"
                  aria-label="论文快捷操作"
                >
                  {/* 1. Save / Heart */}
                  <ImportancePicker
                    className={styles.railAction}
                    data-variant={saved ? "saved" : undefined}
                    aria-label={saved ? `已收藏 ${stars}` : "先收藏"}
                    disabled={actionsDisabled}
                    value={saved ? importance : undefined}
                    onChoose={(value) => onChooseImportance(item, value)}
                  >
                    <span className={styles.railCircle}>
                      <Heart fill={saved ? "currentColor" : "none"} />
                    </span>
                    <span className={styles.railLabel}>
                      {saved ? (
                        <ImportanceStars>{stars}</ImportanceStars>
                      ) : (
                        "收藏"
                      )}
                    </span>
                  </ImportancePicker>

                  {/* 2. Immediate Deep Read */}
                  {saved ? (
                    <button
                      type="button"
                      className={styles.railAction}
                      data-variant="primary"
                      aria-label="打开阅读器"
                      disabled={actionsDisabled}
                      onClick={() => onOpenReader(item)}
                    >
                      <span className={styles.railCircle}>
                        {busyPdf ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <BookOpen />
                        )}
                      </span>
                      <span className={styles.railLabel}>去精读</span>
                    </button>
                  ) : canDownloadPdf ? (
                    <button
                      type="button"
                      className={styles.railAction}
                      data-variant="primary"
                      aria-label="下载 PDF 并阅读"
                      disabled={actionsDisabled}
                      onClick={() => onDownloadAndRead(item)}
                    >
                      <span className={styles.railCircle}>
                        {busyPdf ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <BookOpen />
                        )}
                      </span>
                      <span className={styles.railLabel}>下载并读</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={styles.railAction}
                      data-variant="primary"
                      aria-label="上传 PDF 并阅读"
                      disabled={actionsDisabled}
                      onClick={() => triggerUploadFor(item)}
                    >
                      <span className={styles.railCircle}>
                        {busyPdf ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <FileUp />
                        )}
                      </span>
                      <span className={styles.railLabel}>传 PDF 读</span>
                    </button>
                  )}

                  <PutAside
                    variant="rail"
                    className={styles.railAction}
                    source={{ radarId: item.id }}
                    disabled={actionsDisabled}
                  />
                  {/* 3. Ask Assistant about this paper */}
                  <button
                    type="button"
                    className={styles.railAction}
                    data-variant={askedId === item.id ? "pulsed" : undefined}
                    aria-label="问这篇"
                    onClick={() => handleAskPaper(item, venue)}
                  >
                    <span className={styles.railCircle}>
                      <MessageCircle />
                    </span>
                    <span className={styles.railLabel}>问这篇</span>
                  </button>

                  {/* 3b. Add to Reading List */}
                  <button
                    type="button"
                    className={styles.railAction}
                    data-variant={
                      readingTaskIds.has(item.id) ? "saved" : undefined
                    }
                    aria-label={
                      readingTaskIds.has(item.id)
                        ? "已在精读清单"
                        : "加入精读清单"
                    }
                    disabled={addingTaskId === item.id}
                    data-swipe-add-reading-list="true"
                    onClick={() => void handleAddReadingTask(item)}
                  >
                    <span className={styles.railCircle}>
                      {readingTaskIds.has(item.id) ? (
                        <Check />
                      ) : (
                        <BookmarkPlus />
                      )}
                    </span>
                    <span className={styles.railLabel}>
                      {readingTaskIds.has(item.id) ? "已在清单" : "待精读"}
                    </span>
                  </button>

                  {/* 4. Not Interested OR Restore */}
                  {dismissed ? (
                    <button
                      type="button"
                      className={styles.railAction}
                      aria-label="恢复待看"
                      disabled={actionsDisabled}
                      onClick={() => onRestore(item)}
                    >
                      <span className={styles.railCircle}>
                        <RotateCcw />
                      </span>
                      <span className={styles.railLabel}>恢复待看</span>
                    </button>
                  ) : (
                    status === "new" &&
                    !saved && (
                      <button
                        type="button"
                        className={styles.railAction}
                        aria-label="不感兴趣"
                        disabled={actionsDisabled}
                        onClick={() => onDismiss(item)}
                      >
                        <span className={styles.railCircle}>
                          <ThumbsDown />
                        </span>
                        <span className={styles.railLabel}>不感兴趣</span>
                      </button>
                    )
                  )}

                  {/* 5. Open Original External URL */}
                  {item.externalUrl && (
                    <a
                      href={item.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={styles.railAction}
                      aria-label="看原文"
                    >
                      <span className={styles.railCircle}>
                        <ExternalLink />
                      </span>
                      <span className={styles.railLabel}>看原文</span>
                    </a>
                  )}
                </div>
              </div>
            </section>
          );
        })}

        {/* Graceful Completion Slide */}
        {hasMore && end > items.length && (
          <section className={styles.slide} data-swipe-slide={items.length}>
            <button
              type="button"
              className="secondary"
              disabled={loadingMore}
              onClick={loadMoreError ? onRetryLoadMore : onLoadMore}
            >
              {loadMoreError
                ? "重试加载"
                : loadingMore
                  ? "正在加载…"
                  : "加载更多"}
            </button>
          </section>
        )}
        {showCompletion && end > items.length && (
          <section
            className={styles.slide}
            data-swipe-slide={items.length}
            data-active-slide={isCompletionActive ? "true" : "false"}
            data-completion-slide="true"
            aria-label={completionTitle}
          >
            <div className={styles.completionCard}>
              <div className={styles.completionIcon} aria-hidden="true">
                <CheckCircle2 />
              </div>
              <h2 className={styles.completionTitle}>
                {items.length === 0 && lowRelevanceCount > 0
                  ? "当前高相关精选已看完"
                  : completionTitle}
              </h2>
              <p className={styles.completionSummary}>
                本次已收藏 {sessionStats.saved} 篇 · 已跳过{" "}
                {sessionStats.dismissed} 篇
                {items.length === 0 && lowRelevanceCount > 0
                  ? ` · 已自动过滤 ${lowRelevanceCount} 篇低相关论文`
                  : ""}
              </p>
              {!showCompletionSync && (
                <p className={styles.patrolCaption}>
                  <Clock size={13} />
                  后台定时巡检 · 每日 08:00 / 20:00 自动更新已追踪刊会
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
                    <RefreshCw className={syncing ? "animate-spin" : ""} />
                    {refreshLabel}
                  </button>
                )}
                <button
                  type="button"
                  className={showCompletionSync ? "secondary" : "primary"}
                  onClick={onOpenLibrary}
                >
                  前往我的文献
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

      {/* Desktop Floating Up/Down Navigation Controls */}
      {totalSlides > 1 && (
        <div className={styles.desktopNav} role="group" aria-label="上下翻页">
          <button
            type="button"
            className={styles.navBtn}
            aria-label="上一篇"
            title="上一篇"
            disabled={clampedActiveIndex <= 0}
            onClick={() => scrollToSlide(clampedActiveIndex - 1, "smooth")}
          >
            <ChevronUp />
          </button>
          <button
            type="button"
            className={styles.navBtn}
            aria-label="下一篇"
            title="下一篇"
            disabled={clampedActiveIndex >= totalSlides - 1}
            onClick={() => scrollToSlide(clampedActiveIndex + 1, "smooth")}
          >
            <ChevronDown />
          </button>
        </div>
      )}
    </div>
  );
}
