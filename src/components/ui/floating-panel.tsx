"use client";

import {
  useEffectEvent, useLayoutEffect, useRef, type ComponentPropsWithoutRef, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { GUTTER, placePanel, type Side } from "./geometry";

function workArea(anchor: HTMLElement) {
  const view = window.visualViewport;
  const left = view?.offsetLeft ?? 0;
  const top = view?.offsetTop ?? 0;
  const right = left + (view?.width ?? window.innerWidth);
  let bottom = top + (view?.height ?? window.innerHeight);
  let start = top;
  const center = anchor.getBoundingClientRect();
  const root = anchor.closest("dialog") ?? document;
  root.querySelectorAll(".toolbar, header:has([data-reader-echo-btn]), [data-folio-bar]").forEach((bar) => {
    const rect = bar.getBoundingClientRect();
    if (rect.width === 0 || rect.right < center.left || rect.left > center.right) return;
    if (bar.getAttribute("data-folio-bar") === "bottom") bottom = Math.min(bottom, rect.top);
    else start = Math.max(start, rect.bottom);
  });
  return { left, right, top: start, bottom };
}

type Props = ComponentPropsWithoutRef<"div"> & {
  anchor: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  scrollDismissal?: "outside" | "ancestors";
  align?: "start" | "end" | "center";
  preferred?: Side;
  host?: HTMLElement;
};

// Mount on demand. Keep the portal inside a modal's active subtree when one
// owns the trigger. Popover promotion also escapes dialog overflow clipping.
export function FloatingPanel({
  anchor, onDismiss, scrollDismissal = "outside", align = "start", preferred, host, ...props
}: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(onDismiss);
  const tooltip = props.role === "tooltip";
  useLayoutEffect(() => {
    const el = panel.current;
    const trigger = anchor.current;
    if (!el || !trigger) return;
    el.showPopover?.();
    const limit = parseFloat(getComputedStyle(el).maxHeight) || Infinity;

    function place() {
      if (!trigger || !el) return;
      const area = workArea(trigger);
      el.style.maxWidth = Math.max(0, area.right - area.left - 2 * GUTTER) + "px";
      const size = { width: el.offsetWidth, height: Math.min(limit, Math.max(el.offsetHeight, el.scrollHeight)) };
      const result = placePanel(trigger.getBoundingClientRect(), size, area, preferred, align);
      el.dataset.side = result.side;
      Object.assign(el.style, {
        left: result.left + "px",
        top: result.top + "px",
        maxHeight: Math.min(limit, result.maxHeight) + "px",
      });
    }
    place();
    const resize = new ResizeObserver(place);
    resize.observe(trigger);
    resize.observe(el);
    const outside = (event: Event) => {
      if (event.target instanceof Node && el.contains(event.target)) return;
      if (event.type === "pointerdown" && event.target instanceof Node && trigger.contains(event.target)) return;
      if (event.type === "scroll" && scrollDismissal === "ancestors" &&
        event.target instanceof Element && !event.target.contains(trigger)) return;
      if (event.type !== "pointerdown" && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        if (el.dataset.leaving) return;
        el.dataset.leaving = "true";
        const fade = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 100, fill: "forwards" });
        fade.onfinish = () => { if (el.isConnected) dismiss(); };
      } else dismiss();
    };
    const view = window.visualViewport;
    window.addEventListener("resize", place);
    view?.addEventListener("resize", place);
    view?.addEventListener("scroll", place);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      view?.removeEventListener("resize", place);
      view?.removeEventListener("scroll", place);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      if (el.hidePopover && el.matches(":popover-open")) el.hidePopover();
    };
  }, [anchor, align, preferred, scrollDismissal]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      {...props}
      ref={panel}
      popover={tooltip ? "manual" : "auto"}
      onToggle={(e) => { if (e.newState === "closed") onDismiss(); }}
      data-folio-panel=""
      style={{
        position: "fixed", inset: "auto", margin: 0,
        overflow: tooltip ? "visible" : "auto", overscrollBehavior: "contain",
        zIndex: "calc(var(--z-overlay) + 1)",
      }}
    />,
    host ?? document.body,
  );
}
