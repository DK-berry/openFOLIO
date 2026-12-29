/**
 * Mathematical curve generators, uniform arc-length resampling, and morph interpolation
 * for the 5-state AgentCurveLoader (#031) on a 64x64 coordinate canvas.
 */

export type AgentCurveState =
  | "thinking"
  | "working"
  | "waiting"
  | "done"
  | "error";

export type ActiveCurveState = "thinking" | "working" | "waiting";

export type Point2D = Readonly<{ x: number; y: number }>;

export const CANVAS_SIZE = 64;
export const CANVAS_CENTER = 32;
export const DEFAULT_SAMPLE_COUNT = 200; // within [180, 240]
export const MORPH_DURATION_MS = 520;
export const TERMINAL_FADE_MS = 240;
export const TERMINAL_DRAW_MS = 420;

export const CHECKMARK_PATH = "M 18 33.5 L 27.5 43 L 46.5 22.5";
export const CROSS_PATH_A = "M 21 21 L 43 43";
export const CROSS_PATH_B = "M 43 21 L 21 43";

/**
 * Evaluates cubic-bezier(0.32, 0.72, 0, 1) — Apple strong-out easing.
 */
export function easeStrongOut(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped === 0 || clamped === 1) return clamped;
  // Solve x(u) = clamped for u in [0, 1] with P1x = 0.32, P2x = 0
  let u = clamped;
  for (let i = 0; i < 6; i += 1) {
    const inv = 1 - u;
    const x = 3 * inv * inv * u * 0.32 + u * u * u;
    const dx = 3 * inv * inv * 0.32 - 6 * inv * u * 0.32 + 3 * u * u;
    if (Math.abs(dx) < 1e-6) break;
    u = Math.max(0, Math.min(1, u - (x - clamped) / dx));
  }
  const inv = 1 - u;
  // P1y = 0.72, P2y = 1
  return 3 * inv * inv * u * 0.72 + 3 * inv * u * u * 1 + u * u * u;
}

/**
 * Parametric closed-loop point generators starting at 12 o'clock (angle = -PI/2)
 * and winding clockwise so morphing between states has zero twist.
 */
export function rawCurvePoint(state: ActiveCurveState, phase: number): Point2D {
  const theta = phase - Math.PI / 2;
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (state === "waiting") {
    // Pure tranquil circle (simplest resting geometry)
    const r = 17.5;
    return { x: CANVAS_CENTER + r * c, y: CANVAS_CENTER + r * s };
  }

  if (state === "thinking") {
    // Superellipse (squircle): |x/r|^p + |y/r|^p = 1 with p = 2.8
    const r = 19.2;
    const exp = 2 / 2.8;
    const sx = Math.sign(c) * Math.pow(Math.abs(c), exp);
    const sy = Math.sign(s) * Math.pow(Math.abs(s), exp);
    return { x: CANVAS_CENTER + r * sx, y: CANVAS_CENTER + r * sy };
  }

  // "working": 3-lobe harmonic rose-knot (intricate symmetric order, zero awkward cusps)
  const r = 16.0 + 4.8 * Math.cos(3 * phase);
  return { x: CANVAS_CENTER + r * c, y: CANVAS_CENTER + r * s };
}

/**
 * Uniformly resamples a closed curve by Euclidean arc length to `count` points.
 */
export function resampleCurveByArcLength(
  state: ActiveCurveState,
  count = DEFAULT_SAMPLE_COUNT,
  oversample = 1600,
): Point2D[] {
  const safeCount = Math.max(16, Math.round(count));
  const dense: Point2D[] = [];
  const cumLen: number[] = [0];
  let total = 0;

  for (let i = 0; i <= oversample; i += 1) {
    const phase = (i / oversample) * Math.PI * 2;
    const pt = rawCurvePoint(state, phase);
    dense.push(pt);
    if (i > 0) {
      const prev = dense[i - 1]!;
      total += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      cumLen.push(total);
    }
  }

  const resampled: Point2D[] = [];
  let cursor = 0;
  for (let k = 0; k < safeCount; k += 1) {
    const target = (k / safeCount) * total;
    while (cursor < oversample - 1 && cumLen[cursor + 1]! < target) {
      cursor += 1;
    }
    const lenA = cumLen[cursor]!;
    const lenB = cumLen[cursor + 1]!;
    const span = Math.max(1e-9, lenB - lenA);
    const localT = (target - lenA) / span;
    const a = dense[cursor]!;
    const b = dense[cursor + 1]!;
    resampled.push({
      x: a.x + (b.x - a.x) * localT,
      y: a.y + (b.y - a.y) * localT,
    });
  }

  return resampled;
}

const curveCache = new Map<string, Point2D[]>();

export function getResampledCurve(
  state: ActiveCurveState,
  count = DEFAULT_SAMPLE_COUNT,
): readonly Point2D[] {
  const key = `${state}:${count}`;
  const cached = curveCache.get(key);
  if (cached) return cached;
  const computed = resampleCurveByArcLength(state, count);
  curveCache.set(key, computed);
  return computed;
}

/**
 * Linearly interpolates two equal-length point arrays with optional rotation around (32, 32).
 */
export function morphCurvePoints(
  from: readonly Point2D[],
  to: readonly Point2D[],
  progress: number,
  rotationRad = 0,
): Point2D[] {
  const t = Math.max(0, Math.min(1, progress));
  const cosR = rotationRad ? Math.cos(rotationRad) : 1;
  const sinR = rotationRad ? Math.sin(rotationRad) : 0;
  const len = Math.min(from.length, to.length);
  const out: Point2D[] = new Array(len);

  for (let i = 0; i < len; i += 1) {
    const a = from[i]!;
    const b = to[i]!;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (rotationRad) {
      const dx = x - CANVAS_CENTER;
      const dy = y - CANVAS_CENTER;
      out[i] = {
        x: CANVAS_CENTER + dx * cosR - dy * sinR,
        y: CANVAS_CENTER + dx * sinR + dy * cosR,
      };
    } else {
      out[i] = { x, y };
    }
  }
  return out;
}

/**
 * Builds a closed SVG path string from sampled points.
 */
export function buildClosedPath(points: readonly Point2D[]): string {
  if (points.length === 0) return "";
  let d = `M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`;
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i]!;
    d += ` L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
  }
  return `${d} Z`;
}

/**
 * Builds an open SVG path slice along the cyclic loop ending at `headFraction` (0..1)
 * spanning `arcFraction` backwards along the curve for the illuminated leading head.
 */
export function buildCometArcPath(
  points: readonly Point2D[],
  headFraction: number,
  arcFraction: number,
): { path: string; tip: Point2D } {
  const n = points.length;
  if (n === 0) return { path: "", tip: { x: CANVAS_CENTER, y: CANVAS_CENTER } };
  const normHead = ((headFraction % 1) + 1) % 1;
  const steps = Math.max(2, Math.round(clampArc(arcFraction) * n));
  const headFloat = normHead * n;
  const startFloat = headFloat - steps;

  const sampleAt = (idxFloat: number): Point2D => {
    const wrapped = ((idxFloat % n) + n) % n;
    const i0 = Math.floor(wrapped);
    const i1 = (i0 + 1) % n;
    const frac = wrapped - i0;
    const a = points[i0]!;
    const b = points[i1]!;
    return { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac };
  };

  const first = sampleAt(startFloat);
  let d = `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
  for (let step = 1; step <= steps; step += 1) {
    const pt = sampleAt(startFloat + step);
    d += ` L ${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`;
  }
  return { path: d, tip: sampleAt(headFloat) };
}

function clampArc(v: number): number {
  return Math.max(0.02, Math.min(0.95, v));
}

/**
 * Per-state kinetic parameters: head revolution speed (rev/s) & curve rotation speed (rad/s).
 */
export function kineticsForState(state: ActiveCurveState): Readonly<{
  headRevPerSec: number;
  rotateRadPerSec: number;
}> {
  if (state === "working") {
    return { headRevPerSec: 0.78, rotateRadPerSec: 0.34 };
  }
  if (state === "waiting") {
    return { headRevPerSec: 0.24, rotateRadPerSec: 0 };
  }
  return { headRevPerSec: 0.46, rotateRadPerSec: 0 };
}

export function isActiveCurveState(state: AgentCurveState): state is ActiveCurveState {
  return state === "thinking" || state === "working" || state === "waiting";
}

export function formatElapsedCompact(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 950) return `${Math.max(100, Math.round(ms / 100) * 100)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
