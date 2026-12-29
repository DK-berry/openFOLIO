"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import styles from "./segmented-capsule.module.css";

export type SegmentedCapsuleItem<T extends string> = Readonly<{
  id: T;
  label: ReactNode;
  badge?: ReactNode;
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  dataAttrs?: Readonly<Record<string, string | number | undefined>>;
}>;

export type SegmentedCapsuleProps<T extends string> = Readonly<{
  items: readonly SegmentedCapsuleItem<T>[];
  value: T;
  onChange: (next: T) => void;
  role?: "tablist" | "group";
  ariaLabel: string;
  fullWidth?: boolean;
  size?: "sm" | "md";
  className?: string;
  itemClassName?: string;
  trackDataAttrs?: Readonly<Record<string, string | undefined>>;
}>;

type IndicatorGeometry = Readonly<{
  left: number;
  width: number;
}>;

/**
 * Apple HIG segmented control with a continuous sliding capsule indicator
 * that subtly stretches along travel direction before settling cleanly (#015).
 */
export function SegmentedCapsule<T extends string>({
  items,
  value,
  onChange,
  role = "tablist",
  ariaLabel,
  fullWidth = false,
  size = "sm",
  className,
  itemClassName,
  trackDataAttrs,
}: SegmentedCapsuleProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const prevLeftRef = useRef<number | null>(null);
  const mountedRef = useRef(false);

  const [geometry, setGeometry] = useState<IndicatorGeometry | null>(null);
  const [animated, setAnimated] = useState(false);
  const [stretch, setStretch] = useState<{
    dir: "left" | "right";
    nonce: number;
  } | null>(null);

  const measure = useCallback(
    (animateChange: boolean) => {
      const btn = btnRefs.current.get(value);
      const track = trackRef.current;
      if (!btn || !track) return;
      const nextLeft = btn.offsetLeft;
      const nextWidth = btn.offsetWidth;
      if (nextWidth <= 0) return;

      const prevLeft = prevLeftRef.current;
      if (animateChange && prevLeft !== null && Math.abs(nextLeft - prevLeft) > 1) {
        setAnimated(true);
        setStretch((curr) => ({
          dir: nextLeft > prevLeft ? "right" : "left",
          nonce: (curr?.nonce ?? 0) + 1,
        }));
      } else if (!mountedRef.current) {
        setAnimated(false);
      }

      prevLeftRef.current = nextLeft;
      mountedRef.current = true;
      setGeometry({ left: nextLeft, width: nextWidth });
    },
    [value],
  );

  useLayoutEffect(() => {
    measure(mountedRef.current);
  }, [measure, items.length]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(track);
    return () => ro.disconnect();
  }, [measure]);

  const isTablist = role === "tablist";

  return (
    <div
      ref={trackRef}
      role={role}
      aria-label={ariaLabel}
      data-segmented-capsule="true"
      data-active-value={value}
      className={[
        styles.track,
        fullWidth ? styles.trackFull : "",
        size === "md" ? styles.trackMd : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...trackDataAttrs}
    >
      {geometry && (
        <span
          aria-hidden="true"
          data-segmented-indicator="true"
          className={
            animated
              ? `${styles.indicator} ${styles.indicatorAnimated}`
              : styles.indicator
          }
          style={{
            width: `${geometry.width}px`,
            transform: `translate3d(${geometry.left}px, 0, 0)`,
          }}
        >
          <span
            key={stretch?.nonce ?? 0}
            className={[
              styles.indicatorFill,
              stretch
                ? stretch.dir === "right"
                  ? styles.indicatorStretchRight
                  : styles.indicatorStretchLeft
                : "",
            ]
              .filter(Boolean)
              .join(" ")}
          />
        </span>
      )}

      {items.map((item) => {
        const isActive = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              btnRefs.current.set(item.id, el);
            }}
            type="button"
            role={isTablist ? "tab" : undefined}
            aria-selected={isTablist ? isActive : undefined}
            aria-pressed={!isTablist ? isActive : undefined}
            aria-label={item.ariaLabel}
            title={item.title}
            disabled={item.disabled}
            data-active={isActive ? "true" : "false"}
            className={[
              styles.item,
              !geometry && isActive ? styles.itemActiveFallback : "",
              itemClassName,
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => {
              if (!item.disabled && item.id !== value) {
                onChange(item.id);
              }
            }}
            {...item.dataAttrs}
          >
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
