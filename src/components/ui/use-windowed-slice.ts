"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Zero-dependency progressive windowing hook for large lists and masonry grids.
 * Keeps initial DOM node counts bounded while seamlessly revealing additional
 * slices as the user scrolls near the sentinel element.
 */
export function useWindowedSlice<T>(
  items: readonly T[],
  options: {
    initialCount?: number;
    stepCount?: number;
    resetKey?: string | number;
    rootMargin?: string;
  } = {},
) {
  const {
    initialCount = 60,
    stepCount = 60,
    resetKey,
    rootMargin = "480px",
  } = options;
  const [limitState, setLimitState] = useState<{
    key: string | number | undefined;
    limit: number;
  }>({ key: resetKey, limit: initialCount });

  const effectiveLimit =
    limitState.key === resetKey ? limitState.limit : initialCount;

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const total = items.length;
  const visibleCount = Math.min(total, effectiveLimit);
  const hasMore = visibleCount < total;

  const loadMore = useCallback(() => {
    setLimitState((prev) => {
      const base = prev.key === resetKey ? prev.limit : initialCount;
      const next = Math.min(total, base + stepCount);
      if (next === base && prev.key === resetKey) return prev;
      return { key: resetKey, limit: next };
    });
  }, [initialCount, resetKey, stepCount, total]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadMore();
        }
      },
      { rootMargin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore, rootMargin, visibleCount]);

  const visibleItems = useMemo(
    () => (hasMore ? items.slice(0, visibleCount) : items),
    [hasMore, items, visibleCount],
  );

  return {
    visibleItems,
    visibleCount,
    total,
    hasMore,
    loadMore,
    sentinelRef,
  };
}
