"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Compass,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { LibraryClipImage } from "../clip-image";
import { PutAside } from "../desk/controls";
import { useToast } from "../ui/feedback";
import type { DeskReference } from "@/shared/desk";
import { useFeedT, type FeedPerspective } from "./feed-i18n";
import {
  buildReaderRegionHref,
  type FeedRegion,
} from "./adapters/regions-adapter";
import {
  dispatchFeedExplore,
  type FeedExploreKind,
} from "./adapters/explore-adapter";
import { emitFeedInterestSignal } from "./adapters/recommendation-adapter";
import styles from "./horizontal-deck.module.css";

function hasHorizontalScrollRoom(
  target: EventTarget | null,
  container: HTMLElement,
  deltaX: number,
): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== container) {
    if (node.scrollWidth > node.clientWidth + 2) {
      const style = window.getComputedStyle(node);
      if (style.overflowX === "auto" || style.overflowX === "scroll") {
        if (
          deltaX > 0 &&
          node.scrollLeft + node.clientWidth < node.scrollWidth - 2
        ) {
          return true;
        }
        if (deltaX < 0 && node.scrollLeft > 2) {
          return true;
        }
      }
    }
    node = node.parentElement;
  }
  return false;
}

function hasActiveTextSelection(): boolean {
  if (typeof window === "undefined") return false;
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

function extractSha256FromAttachment(attachment?: string): string | null {
  if (!attachment) return null;
  const parts = attachment.split(":");
  const sha = parts.at(-1);
  return sha && /^[a-f0-9]{64}$/.test(sha) ? sha : null;
}

function buildRegionDeskSource(
  region: FeedRegion,
  radarItemId?: string,
): DeskReference {
  if (region.clipId) {
    return { paperId: region.paperId, clipId: region.clipId };
  }
  const version = extractSha256FromAttachment(region.attachment);
  if (version && region.page >= 1) {
    const labelText = (region.caption || region.text || `p.${region.page}`)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 1800);
    return {
      paperId: region.paperId,
      anchor: {
        version,
        page: region.page,
        ...(region.rect && labelText
          ? {
              selection: {
                text: labelText,
                rects: [region.rect],
              },
            }
          : {}),
      },
    };
  }
  if (region.paperId) return { paperId: region.paperId };
  return { radarId: radarItemId ?? region.paperId };
}

export type HorizontalDeckProps = {
  items: readonly FeedRegion[];
  perspective: Exclude<FeedPerspective, "overview" | "inspiration">;
  activeIndex: number;
  onIndexChange: (nextIndex: number) => void;
  radarItemId?: string;
  sourceSurface: "feed_card" | "library";
  onBeforeReaderJump?: () => void;
  renderSupplement?: (region: FeedRegion) => React.ReactNode;
};

/**
 * Same-paper, same-perspective horizontal content deck.
 * - Horizontal wheel/touch/buttons cycle strictly among `items` within the
 *   current paper and current perspective.
 * - Never jumps to another paper or another perspective on boundary or single item.
 * - Suppresses horizontal switching during zoom, wide-table scroll, text selection,
 *   or diagonal gestures.
 */
export function HorizontalDeck({
  items,
  perspective,
  activeIndex,
  onIndexChange,
  radarItemId,
  sourceSurface,
  onBeforeReaderJump,
  renderSupplement,
}: HorizontalDeckProps) {
  const { locale, t } = useFeedT();
  const router = useRouter();
  const toast = useToast();
  const deckRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<{
    id: number;
    x: number;
    y: number;
    dragged: boolean;
    target: EventTarget | null;
  } | null>(null);
  const suppressClickUntil = useRef(0);
  const lastWheelAtRef = useRef(-1000);
  const formulaViewCountsRef = useRef<Map<string, number>>(new Map());

  const safeIndex = Math.max(0, Math.min(activeIndex, items.length - 1));
  const current = items[safeIndex];
  const [zoomedForId, setZoomedForId] = useState<string | null>(null);
  const [boundaryNote, setBoundaryNote] = useState<string | null>(null);
  const zoomed = Boolean(current && zoomedForId === current.id);

  // Track genuine formula revisits (2nd+ visit to the same formula anchor)
  const lastVisitedFormulaRef = useRef<string | null>(null);
  useEffect(() => {
    if (perspective !== "formula" || !current) {
      lastVisitedFormulaRef.current = null;
      return;
    }
    const key = `${current.paperId}:${current.id}`;
    if (lastVisitedFormulaRef.current === key) return;
    lastVisitedFormulaRef.current = key;
    const prevCount = formulaViewCountsRef.current.get(key) ?? 0;
    const nextCount = prevCount + 1;
    formulaViewCountsRef.current.set(key, nextCount);
    if (nextCount >= 2) {
      emitFeedInterestSignal({
        signalKind: "formula_revisit",
        paperId: current.paperId,
        radarItemId,
        page: current.page,
        kind: "formula",
        view: "formula",
        attachment: current.attachment,
        anchorId: current.id,
        rect: current.rect,
        revisitCount: nextCount,
        hintText: current.caption || current.text,
        sourceSurface,
        occurredAt: Date.now(),
      });
    }
  }, [perspective, current, radarItemId, sourceSurface]);

  useEffect(() => {
    if (!boundaryNote) return;
    const timer = setTimeout(() => setBoundaryNote(null), 1600);
    return () => clearTimeout(timer);
  }, [boundaryNote]);

  const step = useCallback(
    (delta: -1 | 1) => {
      if (items.length <= 1) {
        setBoundaryNote(t("deckBoundarySingle"));
        return;
      }
      const next = safeIndex + delta;
      if (next < 0 || next >= items.length) {
        setBoundaryNote(t("deckBoundaryEnd"));
        return;
      }
      setZoomedForId(null);
      setBoundaryNote(null);
      onIndexChange(next);
    },
    [items.length, safeIndex, onIndexChange, t],
  );

  // Trackpad horizontal wheel handler (strict dominant-axis lock & guards)
  useEffect(() => {
    const el = deckRef.current;
    if (!el) return;

    function onWheel(event: WheelEvent) {
      if (!el) return;
      const absX = Math.abs(event.deltaX);
      const absY = Math.abs(event.deltaY);
      // Require clear horizontal dominance so fast diagonal scrolls never false-switch
      if (absX < 18 || absX <= absY * 1.35) return;
      if (zoomed || hasActiveTextSelection()) return;
      if (hasHorizontalScrollRoom(event.target, el, event.deltaX)) return;

      // Consume pure horizontal intent inside deck so it never leaks to browser back/forward
      event.preventDefault();
      event.stopPropagation();

      const now = performance.now();
      if (now - lastWheelAtRef.current < 420) return;
      lastWheelAtRef.current = now;
      step(event.deltaX > 0 ? 1 : -1);
    }

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [step, zoomed]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClickUntil.current = 0;
    pointerRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dragged: false,
      target: event.target,
    };
  }

  function trackDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const start = pointerRef.current;
    if (!start || start.id !== event.pointerId) return;
    start.dragged ||= Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8;
    return start;
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const start = trackDrag(event);
    if (!start) return;
    pointerRef.current = null;
    // A rejected swipe can still generate a click on the image underneath.
    if (start.dragged) suppressClickUntil.current = performance.now() + 400;
    if (zoomed || hasActiveTextSelection()) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    // Strict horizontal dominance guard (prevents accidental switch on diagonal swipe or text drag)
    if (absX < 48 || absX <= absY * 1.45) return;
    if (
      deckRef.current &&
      hasHorizontalScrollRoom(start.target, deckRef.current, -dx)
    ) {
      return;
    }
    step(dx < 0 ? 1 : -1);
  }

  if (!current) return null;

  const readerHref = buildReaderRegionHref({
    paperId: current.paperId,
    page: current.page,
    inspect: current.kind,
    attachment: current.attachment,
    rect: current.rect,
  });

  const displayCaption =
    (locale === "en-US"
      ? current.captionEn || current.caption || current.captionZh
      : current.captionZh || current.caption || current.captionEn) || "";

  const exploreKind: FeedExploreKind =
    current.kind === "table"
      ? "table"
      : current.kind === "formula"
        ? "formula"
        : "figure";

  const exploreLabel =
    current.kind === "table"
      ? t("exploreThisTable")
      : current.kind === "formula"
        ? t("exploreThisFormula")
        : t("exploreThisFigure");

  const deskLabel =
    current.kind === "table"
      ? t("putTableOnDesk")
      : current.kind === "formula"
        ? t("putFormulaOnDesk")
        : t("putFigureOnDesk");
  const deskSource = buildRegionDeskSource(current, radarItemId);
  const imageSrc = current.clipImageUrl || current.cropImageUrl;

  function handleJumpOriginal() {
    if (!readerHref) {
      toast(t("jumpUnavailableNoAttachment"), true);
      return;
    }
    onBeforeReaderJump?.();
    router.push(readerHref);
  }

  function handleToggleZoom() {
    const nextZoomed = !zoomed;
    setZoomedForId(nextZoomed ? current.id : null);
    if (nextZoomed) {
      emitFeedInterestSignal({
        signalKind: "figure_zoom",
        paperId: current.paperId,
        radarItemId,
        page: current.page,
        kind: current.kind,
        view: perspective,
        attachment: current.attachment,
        anchorId: current.id,
        rect: current.rect,
        hintText: displayCaption || current.text,
        sourceSurface,
        occurredAt: Date.now(),
      });
    }
  }

  function handleExplore() {
    dispatchFeedExplore({
      paperId: current.paperId,
      page: current.page,
      attachment: current.attachment,
      kind: exploreKind,
      text: current.kind === "formula" ? current.text || displayCaption : displayCaption || current.text,
      caption: displayCaption,
      rect: current.rect,
    });
  }

  return (
    <div
      ref={deckRef}
      className={styles.deckShell}
      role="region"
      aria-label={t("deckRegionAria")}
      data-horizontal-deck="true"
      data-deck-perspective={perspective}
      data-deck-index={safeIndex}
      data-deck-total={items.length}
      data-deck-region-id={current.id}
      data-region-source={current.source}
      data-deck-page={current.page}
      data-deck-zoomed={zoomed ? "true" : "false"}
      onPointerDown={onPointerDown}
      onPointerMove={trackDrag}
      onPointerUp={onPointerUp}
      onPointerCancel={(event) => {
        if (pointerRef.current?.id === event.pointerId) pointerRef.current = null;
      }}
      onClickCapture={(event) => {
        if (event.detail === 0 || performance.now() >= suppressClickUntil.current) return;
        event.preventDefault();
        event.stopPropagation();
        suppressClickUntil.current = 0;
      }}
    >
      <div className={styles.deckHeader}>
        <div className={styles.deckProvenance}>
          <span
            className={styles.provenanceTag}
            data-tone={current.source === "gallery-clip" ? "clip" : "original"}
          >
            {current.source === "gallery-clip"
              ? t("provenanceGalleryClip")
              : t("provenanceOriginalFigure")}
          </span>
          <span className={styles.pagePill} data-region-page-badge="true">
            {t("pageTag", { page: current.page })}
          </span>
        </div>

        <div className={styles.deckNavGroup}>
          <span className={styles.counterText} data-deck-counter="true">
            {t("deckItemCounter", {
              current: safeIndex + 1,
              total: items.length,
            })}
          </span>
          <button
            type="button"
            className={styles.deckArrow}
            aria-label={t("deckPrevItem")}
            data-deck-prev="true"
            disabled={safeIndex <= 0}
            onClick={() => step(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            type="button"
            className={styles.deckArrow}
            aria-label={t("deckNextItem")}
            data-deck-next="true"
            disabled={safeIndex >= items.length - 1}
            onClick={() => step(1)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>

      {/* Original Visual Plate */}
      {imageSrc && (
        <div className={styles.visualStage}>
          <div
            className={styles.imageViewport}
            data-zoomed={zoomed ? "true" : "false"}
          >
            <button
              type="button"
              className={styles.figureBtn}
              data-region-jump-image="true"
              aria-label={
                readerHref
                  ? t("jumpOriginalPage", { page: current.page })
                  : t("jumpUnavailableNoAttachment")
              }
              title={
                readerHref
                  ? t("jumpOriginalPage", { page: current.page })
                  : t("jumpUnavailableNoAttachment")
              }
              onClick={handleJumpOriginal}
            >
              {current.clipImageUrl ? (
                <LibraryClipImage
                  src={current.clipImageUrl}
                  alt={displayCaption || t("pageTag", { page: current.page })}
                  className={styles.figureImg}
                  draggable={false}
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={current.id}
                  src={current.cropImageUrl}
                  alt={displayCaption || t("pageTag", { page: current.page })}
                  className={styles.figureImg}
                  draggable={false}
                />
              )}
            </button>
          </div>

          <div className={styles.stageToolbar}>
            <div className={styles.stageActionsLeft}>
              <button
                type="button"
                className={styles.microAction}
                data-accent="true"
                data-region-jump-btn="true"
                disabled={!readerHref}
                title={
                  readerHref
                    ? t("jumpOriginalPage", { page: current.page })
                    : t("jumpUnavailableNoAttachment")
                }
                onClick={handleJumpOriginal}
              >
                <ArrowUpRight />
                {t("jumpOriginalPageShort", { page: current.page })}
              </button>

              <button
                type="button"
                className={styles.microAction}
                data-region-zoom-btn="true"
                aria-pressed={zoomed}
                onClick={handleToggleZoom}
              >
                {zoomed ? <ZoomOut /> : <ZoomIn />}
                {zoomed ? t("deckZoomReset") : t("deckZoomIn")}
              </button>
            </div>

            <div className={styles.stageActionsRight}>
              <PutAside
                variant="inline"
                className={styles.microAction}
                label={deskLabel}
                source={deskSource}
              />
              <button
                type="button"
                className={styles.microAction}
                data-region-explore-btn="true"
                onClick={handleExplore}
              >
                <Compass />
                {exploreLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dots & subtle swipe / boundary cue */}
      <div className={styles.dotsRow}>
        <div className={styles.dots} role="group" aria-label={t("deckRegionAria")}>
          {items.map((region, idx) => (
            <button
              key={region.id}
              type="button"
              className={styles.dotBtn}
              aria-label={t("deckItemCounter", {
                current: idx + 1,
                total: items.length,
              })}
              aria-current={idx === safeIndex ? "true" : undefined}
              onClick={() => {
                setZoomedForId(null);
                setBoundaryNote(null);
                onIndexChange(idx);
              }}
            />
          ))}
        </div>
        <span className={styles.boundaryHint} data-deck-hint="true">
          {zoomed
            ? t("deckZoomedHint")
            : boundaryNote
              ? boundaryNote
              : items.length > 1
                ? t("deckSwipeHint")
                : t("deckBoundarySingle")}
        </span>
      </div>

      {/* Original Caption / Formula Text (Strictly Provenance-Tagged) */}
      {(displayCaption || (current.kind === "formula" && current.text)) && (
        <div className={styles.captionBlock} data-region-caption="true">
          <span className={styles.blockEyebrow}>
            {current.kind === "formula"
              ? t("formulaOriginalLabel")
              : t("modelCaptionLabel")}{" "}
            · {t("provenanceOriginalText")}
          </span>
          {current.kind === "formula" ? (
            <p className={styles.formulaText}>{current.text || displayCaption}</p>
          ) : (
            <p className={styles.captionText}>{displayCaption}</p>
          )}
        </div>
      )}

      {/* Parsed Verbatim Table (Scrollable Horizontally — Protected from Swipe Mis-Trigger) */}
      {current.tableRows && current.tableRows.length >= 2 && (
        <div className={styles.captionBlock}>
          <span className={styles.blockEyebrow}>
            {t("expParsedTableLabel")} · {t("pageTag", { page: current.page })}
          </span>
          <div
            className={styles.parsedTableWrap}
            data-horizontal-scrollable="true"
          >
            <table className={styles.parsedTable}>
              <thead>
                <tr>
                  {current.tableRows[0]!.map((cell, ci) => (
                    <th key={ci}>{cell}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {current.tableRows.slice(1).map((row, ri) => (
                  <tr key={ri}>
                    {row.map((cell, ci) => (
                      <td key={ci}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Verbatim Symbol Definitions for Formulas */}
      {current.symbolNotes && current.symbolNotes.length > 0 && (
        <div className={styles.captionBlock}>
          <span className={styles.blockEyebrow}>
            {t("formulaSymbolsLabel")} · {t("pageTag", { page: current.page })}
          </span>
          <ul className={styles.symbolList}>
            {current.symbolNotes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {renderSupplement?.(current)}
    </div>
  );
}
