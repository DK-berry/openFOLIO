"use client";

import { useEffect, useRef, useState } from "react";
import {
  buildClosedPath,
  buildCometArcPath,
  CHECKMARK_PATH,
  CROSS_PATH_A,
  CROSS_PATH_B,
  DEFAULT_SAMPLE_COUNT,
  easeStrongOut,
  formatElapsedCompact,
  getResampledCurve,
  isActiveCurveState,
  kineticsForState,
  MORPH_DURATION_MS,
  morphCurvePoints,
  type ActiveCurveState,
  type AgentCurveState,
  type Point2D,
} from "./agent-curve-math";
import styles from "./agent-curve-loader.module.css";

export type { AgentCurveState };

export type AgentCurveLoaderProps = Readonly<{
  state: AgentCurveState;
  /** Rendered pixel size (defaults to 20px, ~1.5x inline 13-14px text). */
  size?: number;
  tone?: "ink" | "accent";
  label?: string;
  className?: string;
}>;

type RenderSnapshot = Readonly<{
  trackPath: string;
  tailPath: string;
  midPath: string;
  headPath: string;
  tip: Point2D;
}>;

function buildSnapshot(
  points: readonly Point2D[],
  headFraction: number,
): RenderSnapshot {
  const trackPath = buildClosedPath(points);
  const tail = buildCometArcPath(points, headFraction, 0.28);
  const mid = buildCometArcPath(points, headFraction, 0.16);
  const head = buildCometArcPath(points, headFraction, 0.065);
  return {
    trackPath,
    tailPath: tail.path,
    midPath: mid.path,
    headPath: head.path,
    tip: head.tip,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function AgentCurveLoader({
  state,
  size = 20,
  tone = "ink",
  label,
  className,
}: AgentCurveLoaderProps) {
  const initialActive: ActiveCurveState = isActiveCurveState(state)
    ? state
    : "thinking";

  const [snapshot, setSnapshot] = useState<RenderSnapshot>(() =>
    buildSnapshot(getResampledCurve(initialActive, DEFAULT_SAMPLE_COUNT), 0.14),
  );

  const animRef = useRef<{
    currentPoints: Point2D[];
    fromPoints: Point2D[];
    targetState: ActiveCurveState;
    morphStartMs: number;
    morphProgress: number;
    headPhase: number;
    rotationRad: number;
    lastFrameMs: number;
  }>({
    currentPoints: [...getResampledCurve(initialActive, DEFAULT_SAMPLE_COUNT)],
    fromPoints: [...getResampledCurve(initialActive, DEFAULT_SAMPLE_COUNT)],
    targetState: initialActive,
    morphStartMs: 0,
    morphProgress: 1,
    headPhase: 0.14,
    rotationRad: 0,
    lastFrameMs: 0,
  });

  useEffect(() => {
    const active = isActiveCurveState(state);
    if (!active) return;

    const reduced = prefersReducedMotion();
    const targetCurve = getResampledCurve(state, DEFAULT_SAMPLE_COUNT);
    const anim = animRef.current;

    if (reduced) {
      anim.currentPoints = [...targetCurve];
      anim.fromPoints = [...targetCurve];
      anim.targetState = state;
      anim.morphProgress = 1;
      anim.rotationRad = 0;
      const frame = requestAnimationFrame(() => {
        setSnapshot(buildSnapshot(targetCurve, 0.14));
      });
      return () => cancelAnimationFrame(frame);
    }

    if (anim.targetState !== state) {
      anim.fromPoints = anim.currentPoints.map((pt) => ({ ...pt }));
      anim.targetState = state;
      anim.morphStartMs = performance.now();
      anim.morphProgress = 0;
    }

    let rafId = 0;
    anim.lastFrameMs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - anim.lastFrameMs) / 1000));
      anim.lastFrameMs = now;

      const kinetics = kineticsForState(anim.targetState);
      anim.headPhase = (anim.headPhase + kinetics.headRevPerSec * dt) % 1;
      if (kinetics.rotateRadPerSec > 0) {
        anim.rotationRad = (anim.rotationRad + kinetics.rotateRadPerSec * dt) % (Math.PI * 2);
      } else if (Math.abs(anim.rotationRad) > 0.002) {
        // Gently unwind rotation when transitioning out of working
        const shortest =
          ((anim.rotationRad + Math.PI) % (Math.PI * 2)) - Math.PI;
        anim.rotationRad -= shortest * Math.min(1, dt * 6);
      }

      const toCurve = getResampledCurve(anim.targetState, DEFAULT_SAMPLE_COUNT);
      if (anim.morphProgress < 1) {
        const rawT = (now - anim.morphStartMs) / MORPH_DURATION_MS;
        anim.morphProgress = Math.min(1, Math.max(0, rawT));
      }
      const eased = easeStrongOut(anim.morphProgress);
      const morphed = morphCurvePoints(
        anim.fromPoints,
        toCurve,
        eased,
        anim.rotationRad,
      );
      anim.currentPoints = morphed;
      setSnapshot(buildSnapshot(morphed, anim.headPhase));
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [state]);

  const isTerminal = !isActiveCurveState(state);

  return (
    <span
      className={[styles.loaderRoot, className].filter(Boolean).join(" ")}
      style={{ width: size, height: size }}
      data-agent-curve-loader="true"
      data-state={state}
      data-tone={tone}
      data-sample-count={DEFAULT_SAMPLE_COUNT}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <svg
        className={styles.svg}
        viewBox="0 0 64 64"
        width={size}
        height={size}
        focusable="false"
      >
        <g
          className={
            isTerminal
              ? `${styles.curveGroup} ${styles.curveGroupHidden}`
              : styles.curveGroup
          }
          data-curve-loop="true"
        >
          <path d={snapshot.trackPath} className={styles.trackPath} />
          <path d={snapshot.tailPath} className={styles.cometTail} />
          <path d={snapshot.midPath} className={styles.cometMid} />
          <path d={snapshot.headPath} className={styles.cometHead} />
          <circle
            cx={snapshot.tip.x}
            cy={snapshot.tip.y}
            r={2.15}
            className={styles.cometTip}
          />
        </g>

        {state === "done" && (
          <path
            d={CHECKMARK_PATH}
            pathLength={1}
            className={styles.checkPath}
            data-curve-terminal="done"
          />
        )}

        {state === "error" && (
          <g className={styles.crossGroup} data-curve-terminal="error">
            <path d={CROSS_PATH_A} pathLength={1} className={styles.crossPathA} />
            <path d={CROSS_PATH_B} pathLength={1} className={styles.crossPathB} />
          </g>
        )}
      </svg>
    </span>
  );
}

export type CompletedStepEntry = Readonly<{
  id: string;
  label: string;
  elapsedMs?: number;
  ok?: boolean;
}>;

/**
 * Minimalist agent progress block: completed steps print cleanly as plain text rows
 * with durations above, leaving ONLY ONE morphing AgentCurveLoader at the bottom.
 */
export function AgentStepStatus({
  state,
  statusText,
  completedSteps = [],
  loaderSize = 20,
  tone = "ink",
}: Readonly<{
  state: AgentCurveState;
  statusText: string;
  completedSteps?: readonly CompletedStepEntry[];
  loaderSize?: number;
  tone?: "ink" | "accent";
}>) {
  return (
    <div
      className={styles.statusBlock}
      role="status"
      data-agent-step-status="true"
      data-state={state}
    >
      {completedSteps.length > 0 && (
        <ol className={styles.completedList} data-completed-steps="true">
          {completedSteps.map((step) => (
            <li
              key={step.id}
              className={styles.completedRow}
              data-ok={step.ok === false ? "false" : "true"}
            >
              <span className={styles.completedLabel} title={step.label}>
                {step.label}
              </span>
              {step.elapsedMs !== undefined && (
                <span className={styles.completedDuration}>
                  {formatElapsedCompact(step.elapsedMs)}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className={styles.activeStatusLine}>
        <AgentCurveLoader state={state} size={loaderSize} tone={tone} />
        <span className={styles.activeStatusText}>{statusText}</span>
      </div>
    </div>
  );
}
