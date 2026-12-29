"use client";

import {
  Fragment,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { GripVertical } from "lucide-react";
import {
  computeInsertionSlot,
  computeMagneticRipples,
  resolveTargetIndex,
} from "./magnetic-sortable-math";
import styles from "./magnetic-sortable-list.module.css";

const DRAG_ACTIVATION_PX = 4;

export type MagneticSortableRenderContext<T> = Readonly<{
  item: T;
  index: number;
  isDragging: boolean;
  canDrag: boolean;
  handle: ReactNode;
}>;

export type MagneticSortableListProps<T> = Readonly<{
  items: readonly T[];
  getKey: (item: T) => string;
  onReorder: (event: {
    item: T;
    itemId: string;
    fromIndex: number;
    toIndex: number;
  }) => void;
  renderItem: (ctx: MagneticSortableRenderContext<T>) => ReactNode;
  disabled?: boolean;
  isItemDraggable?: (item: T, index: number) => boolean;
  as?: "ol" | "ul" | "div";
  className?: string;
  itemClassName?: string;
  listDataAttrs?: Readonly<Record<string, string | undefined>>;
  dragHandleLabel?: (item: T, index: number) => string;
}>;

type DragState = Readonly<{
  pointerId: number;
  itemId: string;
  dragIndex: number;
  startY: number;
  deltaY: number;
  activated: boolean;
  insertionSlot: number;
  midpoints: readonly number[];
  scrollParent: HTMLElement | null;
  startScrollTop: number;
}>;

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function subscribeReducedMotion(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", listener);
  return () => mq.removeEventListener("change", listener);
}

function getReducedMotionSnapshot(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Zero-dependency pointer/touch drag-to-reorder list with center-expanding insertion line
 * and magnetic ripple avoidance (shift = 10px * 0.7^n, delay = 24ms * n).
 * Introduces zero keyboard shortcuts.
 */
export function MagneticSortableList<T>({
  items,
  getKey,
  onReorder,
  renderItem,
  disabled = false,
  isItemDraggable,
  as = "ol",
  className,
  itemClassName,
  listDataAttrs,
  dragHandleLabel = (_item, index) => `Drag item ${index + 1}`,
}: MagneticSortableListProps<T>) {
  const containerRef = useRef<HTMLDivElement & HTMLOListElement & HTMLUListElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false,
  );
  const effectiveDragState =
    disabled ||
    (dragState !== null &&
      items[dragState.dragIndex] !== undefined &&
      getKey(items[dragState.dragIndex]!) !== dragState.itemId)
      ? null
      : dragState;

  const beginDrag = useCallback(
    (
      item: T,
      index: number,
      event: ReactPointerEvent<HTMLButtonElement>,
    ) => {
      if (disabled || event.button !== 0 || items.length < 2) return;
      if (isItemDraggable && !isItemDraggable(item, index)) return;
      event.preventDefault();
      event.stopPropagation();

      const host = containerRef.current;
      const nodeMap = new Map<string, HTMLElement>();
      if (host) {
        for (const child of Array.from(host.children)) {
          if (child instanceof HTMLElement && child.dataset.magneticItem) {
            nodeMap.set(child.dataset.magneticItem, child);
          }
        }
      }
      const midpoints = items.map((entry) => {
        const node = nodeMap.get(getKey(entry));
        if (!node) return 0;
        const rect = node.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      const firstNode = nodeMap.get(getKey(item)) ?? host;
      const scrollParent = findScrollParent(firstNode);

      event.currentTarget.setPointerCapture(event.pointerId);
      const next: DragState = {
        pointerId: event.pointerId,
        itemId: getKey(item),
        dragIndex: index,
        startY: event.clientY,
        deltaY: 0,
        activated: false,
        insertionSlot: index,
        midpoints,
        scrollParent,
        startScrollTop: scrollParent?.scrollTop ?? 0,
      };
      dragRef.current = next;
      setDragState(next);
    },
    [disabled, getKey, isItemDraggable, items],
  );

  const moveDrag = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;

    const scrollDelta = current.scrollParent
      ? current.scrollParent.scrollTop - current.startScrollTop
      : 0;
    const rawDeltaY = event.clientY - current.startY + scrollDelta;
    const activated =
      current.activated || Math.abs(rawDeltaY) >= DRAG_ACTIVATION_PX;
    const adjustedPointerY = event.clientY + scrollDelta;
    const insertionSlot = activated
      ? computeInsertionSlot(adjustedPointerY, current.midpoints)
      : current.dragIndex;

    const updated: DragState = {
      ...current,
      deltaY: rawDeltaY,
      activated,
      insertionSlot,
    };
    dragRef.current = updated;
    setDragState(updated);
  }, []);

  const finishDrag = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
      const current = dragRef.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragRef.current = null;
      setDragState(null);

      if (cancelled || !current.activated || disabled) return;
      const targetIndex = resolveTargetIndex(
        current.dragIndex,
        current.insertionSlot,
        items.length,
      );
      if (targetIndex === null) return;
      const draggedItem = items[current.dragIndex];
      if (!draggedItem || getKey(draggedItem) !== current.itemId) return;

      onReorder({
        item: draggedItem,
        itemId: current.itemId,
        fromIndex: current.dragIndex,
        toIndex: targetIndex,
      });
    },
    [disabled, getKey, items, onReorder],
  );

  const activeDrag = effectiveDragState?.activated ? effectiveDragState : null;
  const activeTargetIndex = activeDrag
    ? resolveTargetIndex(
        activeDrag.dragIndex,
        activeDrag.insertionSlot,
        items.length,
      )
    : null;
  const activeSlot =
    activeDrag && activeTargetIndex !== null ? activeDrag.insertionSlot : null;

  const ripples = useMemo(
    () =>
      activeDrag && activeSlot !== null
        ? computeMagneticRipples(items.length, activeDrag.dragIndex, activeSlot)
        : new Map(),
    [activeDrag, activeSlot, items.length],
  );

  const ContainerTag = as;
  const ItemTag = as === "div" ? "div" : "li";

  return (
    <ContainerTag
      ref={containerRef}
      className={[styles.list, className].filter(Boolean).join(" ")}
      data-magnetic-sortable="true"
      data-dragging={activeDrag ? "true" : "false"}
      {...listDataAttrs}
    >
      {items.map((item, index) => {
        const key = getKey(item);
        const canDrag =
          !disabled &&
          items.length >= 2 &&
          (isItemDraggable ? isItemDraggable(item, index) : true);
        const isGrabbing = effectiveDragState?.itemId === key;
        const isDragging = Boolean(activeDrag && activeDrag.itemId === key);
        const ripple = ripples.get(index);
        const shiftPx = reducedMotion ? 0 : (ripple?.shiftPx ?? 0);
        const delayMs = reducedMotion ? 0 : (ripple?.delayMs ?? 0);
        const label = dragHandleLabel(item, index);

        const handle = (
          <button
            type="button"
            className={styles.handle}
            disabled={!canDrag}
            aria-label={label}
            title={label}
            data-drag-handle={key}
            data-grabbing={isGrabbing ? "true" : "false"}
            onPointerDown={(event) => beginDrag(item, index, event)}
            onPointerMove={moveDrag}
            onPointerUp={(event) => finishDrag(event, false)}
            onPointerCancel={(event) => finishDrag(event, true)}
          >
            <GripVertical aria-hidden="true" />
          </button>
        );

        const showLineBefore = activeSlot === index;

        return (
          <Fragment key={key}>
            {showLineBefore && (
              <div className={styles.insertionLineWrap} aria-hidden="true">
                <div
                  className={styles.insertionLine}
                  data-magnetic-insertion-line={index}
                />
              </div>
            )}

            <ItemTag
              className={[
                styles.itemShell,
                isDragging ? styles.itemDragging : "",
                itemClassName,
              ]
                .filter(Boolean)
                .join(" ")}
              data-magnetic-item={key}
              data-magnetic-dragging={isDragging ? "true" : undefined}
              data-magnetic-distance={ripple ? ripple.distance : undefined}
              data-magnetic-shift={
                ripple ? Number(ripple.shiftPx.toFixed(2)) : undefined
              }
              data-magnetic-delay={ripple ? ripple.delayMs : undefined}
              style={
                isDragging
                  ? {
                      transform: `translate3d(0, ${activeDrag!.deltaY}px, 0) scale(1.012)`,
                    }
                  : ripple
                    ? {
                        transform: shiftPx
                          ? `translate3d(0, ${shiftPx}px, 0)`
                          : undefined,
                        transitionDelay: `${delayMs}ms`,
                      }
                    : undefined
              }
            >
              {renderItem({
                item,
                index,
                isDragging,
                canDrag,
                handle,
              })}
            </ItemTag>
          </Fragment>
        );
      })}

      {activeSlot === items.length && (
        <div className={styles.insertionLineWrap} aria-hidden="true">
          <div
            className={styles.insertionLine}
            data-magnetic-insertion-line={items.length}
          />
        </div>
      )}
    </ContainerTag>
  );
}
