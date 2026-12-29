"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  clamp,
  computeThumbMetrics,
  computeTurnTickPositions,
  scrollOffsetFromDrag,
  type ComputedTurnTick,
  type ThumbMetrics,
} from "./turn-scrollbar-math";
import styles from "./turn-scrollbar.module.css";

const AUTO_HIDE_MS = 800;

export const hideNativeScrollbarClass = styles.hideNativeScrollbar;

export type TurnScrollbarItem = Readonly<{
  id: string;
  index: number;
  prompt: string;
  answerLead?: string;
  groupLabel?: string;
  targetSelector?: string;
}>;

export type ScrollbarMarkerItem = Readonly<{
  id: string;
  ratio: number;
  label?: string;
  tone?: "accent" | "amber";
}>;

export type TurnScrollbarProps = Readonly<{
  scrollRef: RefObject<HTMLElement | null>;
  turns?: readonly TurnScrollbarItem[];
  markers?: readonly ScrollbarMarkerItem[];
  resolveGroupLabel?: (
    scrollTop: number,
    scrollHeight: number,
    clientHeight: number,
  ) => string | null;
  onJumpToTurn?: (turnId: string, targetTop: number) => void;
  onJumpToMarker?: (markerId: string, targetTop: number) => void;
  recomputeKey?: string | number;
  ariaLabel?: string;
  turnBadgeLabel?: (index: number) => string;
  jumpToTurnLabel?: (index: number, prompt: string) => string;
}>;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function TurnScrollbar({
  scrollRef,
  turns = [],
  markers = [],
  resolveGroupLabel,
  onJumpToTurn,
  onJumpToMarker,
  recomputeKey,
  ariaLabel = "Scroll navigation",
  turnBadgeLabel = (index) => `#${index}`,
  jumpToTurnLabel = (index, prompt) => `#${index} ${prompt}`,
}: TurnScrollbarProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startScrollTop: number;
  } | null>(null);

  const [metrics, setMetrics] = useState<ThumbMetrics>({
    scrollable: false,
    thumbSize: 0,
    thumbOffset: 0,
    maxScroll: 0,
    progress: 0,
  });
  const [trackHeight, setTrackHeight] = useState(0);
  const [ticks, setTicks] = useState<ComputedTurnTick[]>([]);
  const [scrollingVisible, setScrollingVisible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hoveredTickId, setHoveredTickId] = useState<string | null>(null);
  const [activeGroupLabel, setActiveGroupLabel] = useState<string | null>(null);

  const turnsRef = useRef(turns);
  const resolveGroupRef = useRef(resolveGroupLabel);
  useEffect(() => {
    turnsRef.current = turns;
    resolveGroupRef.current = resolveGroupLabel;
  }, [turns, resolveGroupLabel]);

  const measure = useCallback(() => {
    const el = scrollRef.current;
    const rail = railRef.current;
    if (!el) return;
    const nextTrack = rail?.clientHeight || Math.max(0, el.clientHeight - 8);
    setTrackHeight(nextTrack);
    const nextMetrics = computeThumbMetrics({
      viewportSize: el.clientHeight,
      contentSize: el.scrollHeight,
      scrollOffset: el.scrollTop,
      trackSize: nextTrack,
    });
    setMetrics(nextMetrics);

    const currentTurns = turnsRef.current;
    if (currentTurns.length > 0 && nextTrack > 0 && el.scrollHeight > 0) {
      const hostRect = el.getBoundingClientRect();
      const sources = currentTurns.map((turn) => {
        const selector = turn.targetSelector ?? `[data-turn-id="${turn.id}"]`;
        const node = el.querySelector<HTMLElement>(selector);
        const topPx = node
          ? Math.max(0, node.getBoundingClientRect().top - hostRect.top + el.scrollTop)
          : (turn.index - 1) * (el.scrollHeight / Math.max(1, currentTurns.length));
        return {
          id: turn.id,
          index: turn.index,
          topPx,
          prompt: turn.prompt,
          answerLead: turn.answerLead,
          groupLabel: turn.groupLabel,
        };
      });
      setTicks(
        computeTurnTickPositions(sources, el.scrollHeight, nextTrack, {
          paddingTop: 10,
          paddingBottom: 10,
          minGapPx: 10,
        }),
      );
    } else {
      setTicks([]);
    }

    if (resolveGroupRef.current) {
      setActiveGroupLabel(
        resolveGroupRef.current(el.scrollTop, el.scrollHeight, el.clientHeight),
      );
    } else if (currentTurns.length > 0) {
      const hostRect = el.getBoundingClientRect();
      let currentLabel: string | null = null;
      for (const turn of currentTurns) {
        const selector = turn.targetSelector ?? `[data-turn-id="${turn.id}"]`;
        const node = el.querySelector<HTMLElement>(selector);
        if (!node) continue;
        if (node.getBoundingClientRect().top - hostRect.top <= el.clientHeight * 0.35) {
          currentLabel = turn.groupLabel ?? turnBadgeLabel(turn.index);
        }
      }
      setActiveGroupLabel(currentLabel);
    } else {
      setActiveGroupLabel(null);
    }
  }, [scrollRef, turnBadgeLabel]);

  const bumpScrollVisibility = useCallback(() => {
    setScrollingVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setScrollingVisible(false);
    }, AUTO_HIDE_MS);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const scheduleMeasure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const handleScroll = () => {
      bumpScrollVisibility();
      scheduleMeasure();
    };

    scheduleMeasure();
    el.addEventListener("scroll", handleScroll, { passive: true });

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleMeasure)
        : null;
    resizeObserver?.observe(el);
    if (railRef.current) resizeObserver?.observe(railRef.current);

    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(scheduleMeasure)
        : null;
    mutationObserver?.observe(el, { childList: true, subtree: true });

    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", handleScroll);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [scrollRef, measure, bumpScrollVisibility, recomputeKey, turns.length]);

  const hoveredTick = useMemo(
    () => (hoveredTickId ? ticks.find((t) => t.id === hoveredTickId) ?? null : null),
    [hoveredTickId, ticks],
  );

  function jumpToTop(targetTop: number) {
    const el = scrollRef.current;
    if (!el) return;
    const clamped = clamp(targetTop, 0, Math.max(0, el.scrollHeight - el.clientHeight));
    el.scrollTo({
      top: clamped,
      behavior: prefersReducedMotion() ? "instant" : "smooth",
    });
    bumpScrollVisibility();
  }

  function handleThumbPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const el = scrollRef.current;
    if (!el || !metrics.scrollable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startScrollTop: el.scrollTop,
    };
    setDragging(true);
    setExpanded(true);
    setHoveredTickId(null);
  }

  function handleThumbPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const el = scrollRef.current;
    if (!drag || !el || drag.pointerId !== event.pointerId) return;
    const nextTop = scrollOffsetFromDrag({
      startScrollOffset: drag.startScrollTop,
      pointerDelta: event.clientY - drag.startY,
      trackSize: trackHeight,
      thumbSize: metrics.thumbSize,
      maxScroll: metrics.maxScroll,
    });
    el.scrollTop = nextTop;
    measure();
  }

  function handleThumbPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
    bumpScrollVisibility();
  }

  function handleTrackPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const el = scrollRef.current;
    const rail = railRef.current;
    if (!el || !rail || !metrics.scrollable || event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    const rect = rail.getBoundingClientRect();
    const clickY = event.clientY - rect.top;
    const targetOffset = clamp(
      clickY - metrics.thumbSize / 2,
      0,
      Math.max(1, trackHeight - metrics.thumbSize),
    );
    const ratio = targetOffset / Math.max(1, trackHeight - metrics.thumbSize);
    jumpToTop(ratio * metrics.maxScroll);
  }

  const hasTicks = ticks.length > 0;
  const hasMarkers = markers.length > 0;
  const visible = scrollingVisible || expanded || dragging;

  if (!metrics.scrollable && !hasTicks && !hasMarkers) {
    return <div ref={railRef} className={styles.railZone} style={{ pointerEvents: "none" }} aria-hidden="true" />;
  }

  const previewTopPx = hoveredTick
    ? clamp(hoveredTick.yPx - 36, 6, Math.max(6, trackHeight - 96))
    : 6;

  return (
    <div
      ref={railRef}
      className={styles.railZone}
      data-turn-scrollbar="true"
      data-scrollable={metrics.scrollable ? "true" : "false"}
      data-visible={visible ? "true" : "false"}
      data-expanded={expanded || dragging ? "true" : "false"}
      data-dragging={dragging ? "true" : "false"}
      aria-label={ariaLabel}
      onPointerEnter={() => setExpanded(true)}
      onPointerLeave={() => {
        if (!dragRef.current) {
          setExpanded(false);
          setHoveredTickId(null);
        }
      }}
    >
      {metrics.scrollable && (
        <div
          className={styles.railTrack}
          onPointerDown={handleTrackPointerDown}
        />
      )}

      {metrics.scrollable && (
        <div
          role="scrollbar"
          aria-controls=""
          aria-orientation="vertical"
          aria-valuenow={Math.round(metrics.progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          className={styles.thumb}
          data-scrollbar-thumb="true"
          style={{
            height: `${metrics.thumbSize}px`,
            transform: `translate3d(0, ${metrics.thumbOffset}px, 0)`,
          }}
          onPointerDown={handleThumbPointerDown}
          onPointerMove={handleThumbPointerMove}
          onPointerUp={handleThumbPointerEnd}
          onPointerCancel={handleThumbPointerEnd}
        />
      )}

      {(hasTicks || hasMarkers) && (
        <div className={styles.tickLayer}>
          {markers.map((marker) => {
            const yPx = 10 + clamp(marker.ratio, 0, 1) * Math.max(0, trackHeight - 20);
            return (
              <button
                key={marker.id}
                type="button"
                className={styles.markerBtn}
                data-scrollbar-marker={marker.id}
                data-tone={marker.tone ?? "accent"}
                aria-label={marker.label ?? marker.id}
                title={marker.label}
                style={{ top: `${yPx}px` }}
                onClick={(event) => {
                  event.stopPropagation();
                  const targetTop = clamp(marker.ratio, 0, 1) * metrics.maxScroll;
                  onJumpToMarker?.(marker.id, targetTop);
                  jumpToTop(targetTop);
                }}
              >
                <span className={styles.markerDot} aria-hidden="true" />
              </button>
            );
          })}

          {ticks.map((tick) => (
            <button
              key={tick.id}
              type="button"
              className={styles.turnTickBtn}
              data-turn-tick={tick.id}
              data-turn-index={tick.index}
              data-hovered={hoveredTickId === tick.id ? "true" : undefined}
              aria-label={jumpToTurnLabel(tick.index, tick.prompt)}
              style={{ top: `${tick.yPx}px` }}
              onPointerEnter={() => {
                setExpanded(true);
                setHoveredTickId(tick.id);
              }}
              onFocus={() => {
                setExpanded(true);
                setHoveredTickId(tick.id);
              }}
              onBlur={() => {
                setHoveredTickId((curr) => (curr === tick.id ? null : curr));
              }}
              onClick={(event) => {
                event.stopPropagation();
                const targetTop = Math.max(0, tick.topPx - 12);
                onJumpToTurn?.(tick.id, targetTop);
                jumpToTop(targetTop);
              }}
            >
              <span className={styles.turnTickBar} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      {hoveredTick && !dragging && (
        <div
          className={styles.previewCard}
          role="tooltip"
          data-turn-preview="true"
          data-turn-preview-id={hoveredTick.id}
          style={{ top: `${previewTopPx}px` }}
        >
          <div className={styles.previewMeta}>
            <span>{turnBadgeLabel(hoveredTick.index)}</span>
            {hoveredTick.groupLabel && (
              <span className={styles.previewGroup}>{hoveredTick.groupLabel}</span>
            )}
          </div>
          <p className={styles.previewPrompt}>{hoveredTick.prompt}</p>
          {hoveredTick.answerLead && (
            <p className={styles.previewAnswer}>{hoveredTick.answerLead}</p>
          )}
        </div>
      )}

      {dragging && activeGroupLabel && (
        <div
          className={styles.groupBubble}
          data-scrollbar-group-bubble="true"
          style={{
            top: `${clamp(
              metrics.thumbOffset + metrics.thumbSize / 2,
              16,
              Math.max(16, trackHeight - 16),
            )}px`,
          }}
        >
          {activeGroupLabel}
        </div>
      )}
    </div>
  );
}

export type HorizontalThinScrollbarProps = Readonly<{
  children?: ReactNode;
  className?: string;
  scrollerClassName?: string;
  dataAttr?: Record<string, string>;
  ariaLabel?: string;
}>;

/**
 * Wraps wide tables or horizontal strips with native scrolling and a sticky-bottom
 * solid-backed thin scrollbar (with 2px anti-bleed border so underlying cells never bleed through).
 */
export function HorizontalThinScrollbar({
  children,
  className,
  scrollerClassName,
  dataAttr,
  ariaLabel = "Horizontal scroll",
}: HorizontalThinScrollbarProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startScrollLeft: number;
  } | null>(null);

  const [metrics, setMetrics] = useState<ThumbMetrics>({
    scrollable: false,
    thumbSize: 0,
    thumbOffset: 0,
    maxScroll: 0,
    progress: 0,
  });
  const [trackWidth, setTrackWidth] = useState(0);
  const [visible, setVisible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const nextTrack =
      trackRef.current?.clientWidth || Math.max(0, el.clientWidth - 16);
    setTrackWidth(nextTrack);
    setMetrics(
      computeThumbMetrics({
        viewportSize: el.clientWidth,
        contentSize: el.scrollWidth,
        scrollOffset: el.scrollLeft,
        trackSize: nextTrack,
      }),
    );
  }, []);

  const bumpVisibility = useCallback(() => {
    setVisible(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setVisible(false);
    }, AUTO_HIDE_MS);
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const onScroll = () => {
      bumpVisibility();
      schedule();
    };
    schedule();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [measure, bumpVisibility]);

  function onThumbDown(event: ReactPointerEvent<HTMLDivElement>) {
    const el = scrollerRef.current;
    if (!el || !metrics.scrollable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: el.scrollLeft,
    };
    setDragging(true);
    setExpanded(true);
  }

  function onThumbMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const el = scrollerRef.current;
    if (!drag || !el || drag.pointerId !== event.pointerId) return;
    el.scrollLeft = scrollOffsetFromDrag({
      startScrollOffset: drag.startScrollLeft,
      pointerDelta: event.clientX - drag.startX,
      trackSize: trackWidth,
      thumbSize: metrics.thumbSize,
      maxScroll: metrics.maxScroll,
    });
    measure();
  }

  function onThumbEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
    bumpVisibility();
  }

  function onTrackDown(event: ReactPointerEvent<HTMLDivElement>) {
    const el = scrollerRef.current;
    const track = trackRef.current;
    if (!el || !track || !metrics.scrollable || event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    const rect = track.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const targetOffset = clamp(
      clickX - metrics.thumbSize / 2,
      0,
      Math.max(1, trackWidth - metrics.thumbSize),
    );
    const ratio = targetOffset / Math.max(1, trackWidth - metrics.thumbSize);
    el.scrollTo({
      left: ratio * metrics.maxScroll,
      behavior: prefersReducedMotion() ? "instant" : "smooth",
    });
    bumpVisibility();
  }

  return (
    <div
      className={[styles.horizontalHost, className].filter(Boolean).join(" ")}
      {...dataAttr}
    >
      <div
        ref={scrollerRef}
        className={[
          styles.horizontalScroller,
          styles.hideNativeScrollbar,
          scrollerClassName,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </div>

      {metrics.scrollable && (
        <div
          className={styles.horizontalDock}
          data-horizontal-thin-scrollbar="true"
          data-visible={visible || expanded || dragging ? "true" : "false"}
          data-expanded={expanded || dragging ? "true" : "false"}
          data-dragging={dragging ? "true" : "false"}
          aria-label={ariaLabel}
          onPointerEnter={() => setExpanded(true)}
          onPointerLeave={() => {
            if (!dragRef.current) setExpanded(false);
          }}
        >
          <div
            ref={trackRef}
            className={styles.horizontalTrack}
            onPointerDown={onTrackDown}
          >
            <span className={styles.horizontalTrackLine} aria-hidden="true" />
            <div
              className={styles.horizontalThumb}
              data-horizontal-thumb="true"
              style={{
                width: `${metrics.thumbSize}px`,
                transform: `translate3d(${metrics.thumbOffset}px, 0, 0)`,
              }}
              onPointerDown={onThumbDown}
              onPointerMove={onThumbMove}
              onPointerUp={onThumbEnd}
              onPointerCancel={onThumbEnd}
            />
          </div>
        </div>
      )}
    </div>
  );
}
