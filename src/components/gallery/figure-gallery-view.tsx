"use client";

import dynamic from "next/dynamic";
import { LibraryClipImage } from "../clip-image";

import { useEffect, useState } from "react";
import { Images, LoaderCircle, Search, Sparkles, X } from "lucide-react";
import type {
  FigureClipItemV1,
  FigureClipTypeV1,
  FigureGalleryResponseV1,
} from "@/shared/figure-gallery-v1";
import { useToast } from "../ui/feedback";
import { PanelErrorBoundary } from "../ui/panel-error-boundary";
import { useWindowedSlice } from "../ui/use-windowed-slice";
import {
  batchCaptionFigureClips,
  EMPTY_GALLERY_COUNTS,
  fetchGalleryClips,
  FIGURE_CLIP_TYPE_LABELS,
  GALLERY_FILTER_PILLS,
} from "./gallery-api";
import styles from "./gallery.module.css";

const FigureLightbox = dynamic(
  () => import("./figure-lightbox").then((mod) => mod.FigureLightbox),
  { ssr: false },
);

export const FIGURE_GALLERY_EMPTY_COPY =
  "在 PDF 阅读器里框选任意架构图、实验曲线、数据表或公式，就会自动汇入全库图鉴，支持按印象一句话搜回";

export interface FigureGalleryViewProps {
  /** Optional initial payload (used for instant rendering & unit tests). */
  initialData?: FigureGalleryResponseV1;
  /** Optional callback to propagate total clip count back to /library badge. */
  onTotalChange?: (total: number) => void;
}

export function FigureGalleryView({
  initialData,
  onTotalChange,
}: FigureGalleryViewProps) {
  const toast = useToast();
  const [queryInput, setQueryInput] = useState(initialData?.query ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(
    initialData?.query ?? "",
  );
  const [clipType, setClipType] = useState<FigureClipTypeV1 | "all">(
    initialData?.clipType ?? "all",
  );
  const [result, setResult] = useState(initialData);
  const items = result?.items ?? [];
  const counts = result?.counts ?? EMPTY_GALLERY_COUNTS;
  const loading = result?.query !== debouncedQuery || result.clipType !== clipType;
  const [loadError, setLoadError] = useState("");
  const [composing, setComposing] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [activeClip, setActiveClip] = useState<FigureClipItemV1 | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const trimmed = queryInput.trim();
    if (composing || trimmed === debouncedQuery) return;
    const timer = setTimeout(() => setDebouncedQuery(trimmed), 200);
    return () => clearTimeout(timer);
  }, [queryInput, debouncedQuery, composing]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchGalleryClips({ query: debouncedQuery, clipType }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setResult({ ...res, query: debouncedQuery });
        setLoadError("");
        if (!debouncedQuery) onTotalChange?.(res.counts.all);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : "图鉴暂时无法读取");
      });
    return () => controller.abort();
  }, [clipType, debouncedQuery, onTotalChange, reloadNonce]);

  async function handleBatchCaption() {
    if (batchBusy) return;
    setBatchBusy(true);
    try {
      const result = await batchCaptionFigureClips(8);
      if (result.updated > 0) {
        toast(`已补全 ${result.updated} 张图注${result.offlineFallback ? "，含本地生成的图注" : ""}`);
      } else {
        toast("当前没有待补全的图注");
      }
      setReloadNonce((n) => n + 1);
    } catch (error) {
      toast(error instanceof Error ? error.message : "图注补全失败，请稍后重试", true);
    } finally {
      setBatchBusy(false);
    }
  }

  function handleClipUpdated(updated: FigureClipItemV1) {
    // Keep the editor open even if the changed caption or type no longer
    // matches the filter. Never reopen a lightbox dismissed during a save.
    setActiveClip((current) => current?.id === updated.id ? updated : current);
    setReloadNonce((n) => n + 1);
  }

  const hasFilter = Boolean(debouncedQuery) || clipType !== "all";
  const isCompletelyEmpty = !loading && counts.all === 0 && !hasFilter;
  const {
    visibleItems: visibleClips,
    hasMore: hasMoreClips,
    loadMore: loadMoreClips,
    sentinelRef: gallerySentinelRef,
  } = useWindowedSlice(items, {
    initialCount: 48,
    stepCount: 48,
    resetKey: `${debouncedQuery}|${clipType}|${reloadNonce}`,
  });

  return (
    <section
      className={styles.galleryShell}
      aria-label="全库视觉图鉴"
      data-figure-gallery="true"
    >
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <div className={styles.searchWrap}>
            <Search size={14} className={styles.searchIcon} aria-hidden="true" />
            <input
              type="search"
              className={styles.searchInput}
              aria-label="按印象搜索图鉴"
              placeholder="按图注、关键词、论文或年份搜图"
              value={queryInput}
              maxLength={256}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onChange={(event) => setQueryInput(event.target.value)}
            />
            {queryInput && (
              <button
                type="button"
                className={styles.searchClear}
                aria-label="清空图鉴搜索"
                onClick={() => {
                  setQueryInput("");
                  setDebouncedQuery("");
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div
            className={styles.pills}
            role="group"
            aria-label="按图表类型筛选"
          >
            {GALLERY_FILTER_PILLS.map((pill) => {
              const pillCount = counts[pill.value];
              return (
                <button
                  key={pill.value}
                  type="button"
                  className={styles.pill}
                  data-gallery-pill={pill.value}
                  aria-pressed={clipType === pill.value}
                  onClick={() => setClipType(pill.value)}
                >
                  <span>{pill.label}</span>
                  {pillCount > 0 && (
                    <span className={styles.pillCount}>{pillCount}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className={styles.toolbarRight}>
          {hasFilter && !loadError && !loading && (
            <span className={styles.matchCount} role="status">匹配 {items.length} 张</span>
          )}
          {!loadError && !hasFilter && counts.uncaptioned > 0 && (
            <button
              type="button"
              className={styles.batchBtn}
              data-gallery-batch-caption="true"
              disabled={batchBusy}
              onClick={() => void handleBatchCaption()}
            >
              {batchBusy ? (
                <LoaderCircle size={14} className="animate-spin" />
              ) : (
                <Sparkles size={14} />
              )}
              <span>
                {batchBusy
                  ? "正在补全…"
                  : `补全图注 (${counts.uncaptioned})`}
              </span>
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className={styles.offlineBanner} role="status">
          <span>{loadError}</span>
          <button
            type="button"
            className={styles.retryBtn}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            重新加载
          </button>
        </div>
      )}

      <div className={styles.viewport}>
        {loadError ? null : loading ? (
          <div className={styles.loadingWrap} role="status">
            <LoaderCircle size={16} className="animate-spin" />
            <span>正在整理全库图鉴…</span>
          </div>
        ) : isCompletelyEmpty ? (
          <div className={styles.emptyWrap}>
            <div className={styles.emptyCard} data-gallery-empty="true">
              <div className={styles.emptyIcon} aria-hidden="true">
                <Images size={22} />
              </div>
              <h3 className={styles.emptyTitle}>全库视觉图鉴还是空的</h3>
              <p className={styles.emptyDesc}>{FIGURE_GALLERY_EMPTY_COPY}</p>
            </div>
          </div>
        ) : items.length === 0 ? (
          <div className={styles.emptyWrap}>
            <div className={styles.emptyCard} data-gallery-no-match="true">
              <div className={styles.emptyIcon} aria-hidden="true">
                <Search size={20} />
              </div>
              <h3 className={styles.emptyTitle}>没有找到匹配的图表剪藏</h3>
              <p className={styles.emptyDesc}>
                试试换个印象关键词，或切回「全部」查看已收集的图表。
              </p>
              <button
                type="button"
                className={styles.emptyActionBtn}
                onClick={() => {
                  setQueryInput("");
                  setDebouncedQuery("");
                  setClipType("all");
                }}
              >
                重置筛选
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className={styles.masonry} data-gallery-masonry="true">
              {visibleClips.map((clip) => {
                const typeLabel = FIGURE_CLIP_TYPE_LABELS[clip.clipType];
                const hasCaption = Boolean(clip.captionZh.trim());
                return (
                  <button
                    key={clip.id}
                    type="button"
                    className={styles.card}
                    data-gallery-card={clip.id}
                    onClick={() => setActiveClip(clip)}
                  >
                    <div className={styles.cardImageWrap}>
                      <LibraryClipImage
                        src={clip.imageUrl}
                        width={clip.width}
                        height={clip.height}
                        alt={
                          hasCaption
                            ? clip.captionZh
                            : `${clip.paperShortTitle} · 第 ${clip.page} 页`
                        }
                        loading="lazy"
                        className={styles.cardImage}
                      />
                      <div className={styles.cardOverlay}>
                        <div className={styles.overlayTop}>
                          <span className={styles.overlayMeta}>
                            {clip.paperShortTitle} · 第 {clip.page} 页
                          </span>
                          <span className={styles.overlayType}>{typeLabel}</span>
                        </div>
                        {hasCaption && (
                          <p className={styles.overlayCaption}>{clip.captionZh}</p>
                        )}
                      </div>
                    </div>
                    {!hasCaption && (
                      <div className={styles.cardFooterQuiet}>
                        <span className={styles.cardFooterText}>
                          {clip.paperShortTitle} · 第 {clip.page} 页
                        </span>
                        <span className={styles.cardFooterBadge}>
                          {typeLabel}
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
            {hasMoreClips && (
              <div
                ref={gallerySentinelRef}
                className={styles.loadingWrap}
                data-gallery-window-sentinel="true"
              >
                <button
                  type="button"
                  className={styles.retryBtn}
                  onClick={loadMoreClips}
                >
                  继续加载更多图鉴（已显示 {visibleClips.length} / {items.length}）
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {activeClip && (
        <PanelErrorBoundary
          panelName="图表灯箱"
          resetKey={activeClip.id}
          onClose={() => setActiveClip(null)}
        >
          <FigureLightbox
            key={activeClip.id}
            clip={activeClip}
            onClose={() => setActiveClip(null)}
            onClipUpdated={handleClipUpdated}
          />
        </PanelErrorBoundary>
      )}
    </section>
  );
}
