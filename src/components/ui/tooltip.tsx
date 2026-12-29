"use client";

import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode,
} from "react";
import { FloatingPanel } from "./floating-panel";
import { middleEllipsis, movingToPanel, overflows } from "./geometry";

const groups = new WeakMap<Element, { id: string; until: number; close: () => void }>();
const HOVER_DELAY = 400;
const LEAVE_DELAY = 200;

type Props = { text: string; className?: string; children?: ReactNode };
export function Tooltip({
  text, children, className, onlyClipped = false, shortened = false,
}: Props & { onlyClipped?: boolean; shortened?: boolean }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const endTracking = useRef<() => void>(undefined);

  const release = useRef<() => void>(undefined);

  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    endTracking.current?.();
    endTracking.current = undefined;
  }, []);
  const reset = useCallback(() => {
    cancel();
    release.current?.();
    release.current = undefined;
  }, [cancel]);
  useEffect(() => reset, [reset]);

  const close = useCallback(() => {
    reset();
    setHost(undefined);
  }, [reset]);

  useLayoutEffect(() => {
    const node = anchor.current;
    if (!host || !node || !onlyClipped || shortened) return;
    const resize = new ResizeObserver(() => { if (!overflows(node)) close(); });
    resize.observe(node);
    return () => resize.disconnect();
  }, [close, host, onlyClipped, shortened, text]);

  function enter() {
    cancel();
    const node = anchor.current;
    if (!node || !text || (onlyClipped && !shortened && !overflows(node))) return;
    const group = node.closest('[role="group"], [role="toolbar"], nav, [data-tooltip-group]') ?? node.parentElement!;
    const previous = groups.get(group);
    const show = () => {
      if (onlyClipped && !shortened && !overflows(node)) return;
      const current = groups.get(group);
      if (current?.id !== id) current?.close();
      groups.set(group, { id, until: Infinity, close });
      release.current = () => {
        if (groups.get(group)?.id === id) groups.delete(group);
      };
      setHost(node.closest("dialog") ?? document.body);
    };
    if (previous && previous.until > performance.now()) show();
    else timer.current = setTimeout(show, HOVER_DELAY);
  }

  function leave() {
    cancel();
    const group = anchor.current?.closest('[role="group"], [role="toolbar"], nav, [data-tooltip-group]') ?? anchor.current?.parentElement;
    const active = group && groups.get(group);
    if (group && active?.id === id) {
      groups.set(group, { ...active, until: performance.now() + LEAVE_DELAY });
    }
    timer.current = setTimeout(close, LEAVE_DELAY);
  }

  return (
    <span
      ref={anchor}
      className={className ?? "folio-trigger"}
      aria-describedby={host ? id : undefined}
      onFocus={enter}
      onBlur={leave}
      onPointerEnter={(e) => { if (e.pointerType !== "touch") enter(); }}
      onPointerLeave={(e) => {
        leave();
        const destination = document.getElementById(id);
        if (!destination) return;
        const from = { x: e.clientX, y: e.clientY };
        const rect = destination.getBoundingClientRect();
        const track = (move: PointerEvent) => {
          if (movingToPanel(from, { x: move.clientX, y: move.clientY }, rect)) {
            clearTimeout(timer.current);
            timer.current = setTimeout(close, LEAVE_DELAY);
          }
        };
        window.addEventListener("pointermove", track);
        endTracking.current = () => window.removeEventListener("pointermove", track);
      }}
    >
      {children ?? text}
      {host && (
        <FloatingPanel
          anchor={anchor}
          host={host}
          align="center"
          preferred="top"
          role="tooltip"
          id={id}
          className="folio-tooltip"
          onDismiss={close}
          onPointerEnter={enter}
          onPointerLeave={leave}
        >
          <div>{text}</div>
        </FloatingPanel>
      )}
    </span>
  );
}

export function SmartTruncate({ text, className = "folio-truncate" }: Omit<Props, "children">) {
  return <Tooltip text={text} className={className} onlyClipped />;
}

export function MiddleEllipsis({ text }: { text: string }) {
  const outer = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState(text);
  useLayoutEffect(() => {
    const node = outer.current!;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const resize = new ResizeObserver(() => {
      const style = getComputedStyle(node);
      context.font = style.font || [style.fontWeight, style.fontSize, style.fontFamily].join(" ");
      context.letterSpacing = style.letterSpacing;
      const width = node.clientWidth;
      setValue(middleEllipsis(text, (candidate) => context.measureText(candidate).width <= width));
    });
    resize.observe(node);
    return () => resize.disconnect();
  }, [text]);
  return (
    <span ref={outer} className="folio-identifier" aria-label={text}>
      <Tooltip text={text} onlyClipped shortened={value !== text} className="folio-truncate">
        {value}
      </Tooltip>
    </span>
  );
}
