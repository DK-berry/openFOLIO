"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";

export const SHOW_AFTER = 300;
export const MIN_VISIBLE = 500;
export const UNDO_WINDOW = 5000;

// A resumed request owns the same visible interval. Clearing an effect only
// cancels its timer, never the pending request or the time already shown.
export function loadingClock(publish: (visible: boolean) => void) {
  let appeared: number | undefined;
  let timer: ReturnType<typeof setTimeout>;
  function cancel() {
    clearTimeout(timer);
  }
  function update(pending: boolean) {
    cancel();
    if (pending && appeared === undefined) {
      timer = setTimeout(() => {
        appeared = performance.now();
        publish(true);
      }, SHOW_AFTER);
    } else if (!pending && appeared !== undefined) {
      timer = setTimeout(() => {
        appeared = undefined;
        publish(false);
      }, Math.max(0, MIN_VISIBLE - (performance.now() - appeared)));
    }
    return cancel;
  }
  return update;
}

export function useDelayedLoading(pending: boolean) {
  const [visible, setVisible] = useState(false);
  const [update] = useState(() => loadingClock(setVisible));
  useEffect(() => update(pending), [pending, update]);
  return visible;
}

export function useDebouncedValue<T>(value: T, wait: number, paused = false) {
  const [result, setResult] = useState(value);
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => setResult(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait, paused]);
  return result;
}

export function StableLabel({ children, alternate = children }: {
  children: string;
  alternate?: string;
}) {
  return (
    <span className="folio-label">
      <span aria-hidden="true" data-width-label={children} />
      {alternate !== children && <span aria-hidden="true" data-width-label={alternate} />}
      <span>{children}</span>
    </span>
  );
}

export function BusyIcon({ children, pending }: { children: ReactNode; pending: boolean }) {
  const visible = useDelayedLoading(pending);
  return visible ? <LoaderCircle className="animate-spin" aria-hidden /> : children;
}

export function BusyLabel({ idle, busy, pending }: {
  idle: string;
  busy: string;
  pending: boolean;
}) {
  const visible = useDelayedLoading(pending);
  return <StableLabel alternate={visible ? idle : busy}>{visible ? busy : idle}</StableLabel>;
}

// Keep the current turn on completion, including cache hits.
export function RefreshIcon({ pending }: { pending: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!pending || !ref.current) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches) return;
    const duration = 640;
    const turn = ref.current.animate(
      [{ transform: "rotate(0)" }, { transform: "rotate(360deg)" }],
      { duration, iterations: Infinity },
    );
    const cancel = () => turn.cancel();
    reduce.addEventListener("change", cancel);
    return () => {
      reduce.removeEventListener("change", cancel);
      const turns = Math.ceil(Number(turn.currentTime) / duration);
      turn.effect?.updateTiming({ iterations: Math.max(1, turns) });
    };
  }, [pending]);
  return <RefreshCw ref={ref} aria-hidden="true" />;
}
