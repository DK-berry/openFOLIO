"use client";

import {
  INTEREST_SIGNAL_EVENT,
  INTEREST_TEMP_SESSION_EVENT,
  INTEREST_UPDATED_EVENT,
  TEMPORARY_SESSION_HEADER,
  interestSignalInput,
  interestSignalReceipt,
  type FeedViewMode,
  type InterestSignalInput,
  type InterestSignalReceipt,
} from "@/shared/interests";
import { libraryFetch, request } from "../api";

type TempSessionDetail = {
  action: "enter" | "leave";
  temporarySessionId: string;
};

type HostRuntimeState = {
  refCount: number;
  installed: boolean;
  onSignal: ((event: Event) => void) | null;
  onTempSession: ((event: Event) => void) | null;
  activeTemporarySessions: Set<string>;
  recentDispatchTimes: Map<string, number>;
  learningPausedHint: boolean;
  learningEpochHint: number | undefined;
  inFlight: Set<AbortController>;
};

const RUNTIME_SYMBOL = Symbol.for("openfolio.interestSignalHost.v1");

function getRuntime(): HostRuntimeState {
  const host = globalThis as typeof globalThis & {
    [RUNTIME_SYMBOL]?: HostRuntimeState;
  };
  return (host[RUNTIME_SYMBOL] ??= {
    refCount: 0,
    installed: false,
    onSignal: null,
    onTempSession: null,
    activeTemporarySessions: new Set(),
    recentDispatchTimes: new Map(),
    learningPausedHint: false,
    learningEpochHint: undefined,
    inFlight: new Set(),
  });
}

export function enterTemporarySession(temporarySessionId: string) {
  const clean = temporarySessionId.trim();
  if (!clean) return;
  const rt = getRuntime();
  rt.activeTemporarySessions.add(clean);
  // Abort any in-flight weak signal requests when entering temporary exploration.
  for (const ctrl of rt.inFlight) ctrl.abort();
  rt.inFlight.clear();
}

export function leaveTemporarySession(temporarySessionId: string) {
  const clean = temporarySessionId.trim();
  if (!clean) return;
  getRuntime().activeTemporarySessions.delete(clean);
}

function readTemporarySessionFromLocation(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const search = window.location?.search;
    if (!search) return undefined;
    const raw = new URLSearchParams(search).get("temporarySessionId")?.trim();
    return raw ? raw.slice(0, 128) : undefined;
  } catch {
    return undefined;
  }
}

export function getActiveTemporarySessionId(): string | undefined {
  const sessions = getRuntime().activeTemporarySessions;
  let last: string | undefined;
  for (const id of sessions) last = id;
  return last ?? readTemporarySessionFromLocation();
}

export function getTemporarySessionHeaders(): Record<string, string> {
  const id = getActiveTemporarySessionId();
  return id ? { [TEMPORARY_SESSION_HEADER]: id } : {};
}

export function isTemporaryExplorationActive(): boolean {
  return Boolean(getActiveTemporarySessionId());
}

export function syncInterestLearningHint(
  learningPaused: boolean,
  learningEpoch?: number,
) {
  const rt = getRuntime();
  rt.learningPausedHint = learningPaused;
  if (learningEpoch !== undefined) rt.learningEpochHint = learningEpoch;
  if (learningPaused) {
    for (const ctrl of rt.inFlight) ctrl.abort();
    rt.inFlight.clear();
  }
}

export function notifyInterestsUpdated() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(INTEREST_UPDATED_EVENT));
  }
}

function clientDedupeKey(payload: InterestSignalInput): string {
  return [
    payload.signalKind,
    payload.paperId ?? "",
    payload.radarItemId ?? "",
    payload.anchorId ?? "",
    payload.page ?? "",
    payload.view ?? "",
    (payload.facets ?? []).join(","),
    (payload.concepts ?? []).join(","),
  ].join("|");
}

/**
 * Sends a single fine-grained interest signal to the unified Track D backend.
 *
 * Safeguards:
 * - Stamps `occurredAt` at invocation time so async/delayed arrivals after pause
 *   or navigation backtrack are rejected server-side.
 * - Automatically attaches any active `temporarySessionId` and short-circuits
 *   temporary exploration without hitting the network or writing long-term state.
 * - Throttles duplicate client bursts within 800ms.
 * - Never logs raw hint text.
 */
export async function emitInterestSignal(
  raw: InterestSignalInput,
  options?: { signal?: AbortSignal },
): Promise<InterestSignalReceipt | null> {
  const parsed = interestSignalInput.safeParse(raw);
  if (!parsed.success) return null;

  const rt = getRuntime();
  const activeTemp = parsed.data.temporarySessionId ?? getActiveTemporarySessionId();
  if (activeTemp) {
    return {
      ok: true,
      recorded: false,
      ignoredReason: "temporary_session",
      signalIds: [],
      learningPaused: rt.learningPausedHint,
      learningEpoch: rt.learningEpochHint ?? 1,
    };
  }

  if (rt.learningPausedHint) {
    return {
      ok: true,
      recorded: false,
      ignoredReason: "learning_paused",
      signalIds: [],
      learningPaused: true,
      learningEpoch: rt.learningEpochHint ?? 1,
    };
  }

  const now = Date.now();
  const payload: InterestSignalInput = {
    ...parsed.data,
    occurredAt: parsed.data.occurredAt ?? now,
    ...(parsed.data.learningEpoch === undefined && rt.learningEpochHint !== undefined
      ? { learningEpoch: rt.learningEpochHint }
      : {}),
  };

  // Dedupe rapid duplicate bursts from UI double-triggers (except explicit save_reason edits)
  if (payload.signalKind !== "save_reason") {
    const key = clientDedupeKey(payload);
    const last = rt.recentDispatchTimes.get(key);
    if (last !== undefined && now - last < 800) {
      return null;
    }
    if (rt.recentDispatchTimes.size >= 128) {
      rt.recentDispatchTimes.clear();
    }
    rt.recentDispatchTimes.set(key, now);
  }

  const controller = new AbortController();
  const isWeak =
    payload.signalKind === "figure_zoom" ||
    payload.signalKind === "formula_revisit" ||
    payload.signalKind === "passage_select" ||
    payload.signalKind === "view_dwell";
  if (isWeak) rt.inFlight.add(controller);

  const combinedSignal =
    options?.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([options.signal, controller.signal])
      : (options?.signal ?? controller.signal);

  try {
    const receipt = await request(
      "/api/profile/interests/signals",
      interestSignalReceipt,
      "POST",
      payload,
      { fetcher: libraryFetch, signal: combinedSignal },
    );
    syncInterestLearningHint(receipt.learningPaused, receipt.learningEpoch);
    if (receipt.recorded) {
      notifyInterestsUpdated();
    }
    return receipt;
  } catch {
    return null;
  } finally {
    rt.inFlight.delete(controller);
  }
}

/**
 * Convenience helper for A / B / C to emit a non-overview view dwell signal
 * safely. Cancels automatically on unmount, tab hide, navigation, pause, or
 * temporary exploration.
 */
export function startDwellTracker(params: {
  paperId?: string;
  radarItemId?: string;
  view: FeedViewMode;
  sourceSurface?: InterestSignalInput["sourceSurface"];
  temporarySessionId?: string;
  thresholdMs?: number;
}): () => void {
  if (
    params.view === "overview" ||
    params.temporarySessionId ||
    isTemporaryExplorationActive()
  ) {
    return () => {};
  }
  const threshold = Math.max(4_000, params.thresholdMs ?? 6_000);
  const startedAt = Date.now();
  let stopped = false;

  const timer = globalThis.setTimeout(() => {
    if (stopped) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    if (params.temporarySessionId || isTemporaryExplorationActive()) return;
    void emitInterestSignal({
      signalKind: "view_dwell",
      paperId: params.paperId,
      radarItemId: params.radarItemId,
      view: params.view,
      dwellMs: Date.now() - startedAt,
      sourceSurface: params.sourceSurface ?? "feed_card",
      occurredAt: startedAt,
    });
  }, threshold);

  const cancel = () => {
    if (stopped) return;
    stopped = true;
    globalThis.clearTimeout(timer);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", cancel);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", cancel);
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", cancel);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", cancel);
  }

  return cancel;
}

/**
 * Window-level ref-counted singleton listener installer.
 * Even if invoked from multiple mounts or React StrictMode, attaches strictly
 * ONE `folio:interest-signal` and ONE `folio:temporary-session` handler.
 */
export function installInterestSignalListener(): () => void {
  if (typeof window === "undefined") return () => {};
  const rt = getRuntime();
  rt.refCount += 1;

  if (!rt.installed) {
    rt.onSignal = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== "object") return;
      void emitInterestSignal(detail as InterestSignalInput);
    };
    rt.onTempSession = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail as
        | Partial<TempSessionDetail>
        | undefined;
      if (!detail || typeof detail.temporarySessionId !== "string") return;
      if (detail.action === "enter") {
        enterTemporarySession(detail.temporarySessionId);
      } else if (detail.action === "leave") {
        leaveTemporarySession(detail.temporarySessionId);
      }
    };
    window.addEventListener(INTEREST_SIGNAL_EVENT, rt.onSignal);
    window.addEventListener(INTEREST_TEMP_SESSION_EVENT, rt.onTempSession);
    rt.installed = true;
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    rt.refCount = Math.max(0, rt.refCount - 1);
    if (rt.refCount === 0 && rt.installed) {
      if (rt.onSignal) {
        window.removeEventListener(INTEREST_SIGNAL_EVENT, rt.onSignal);
      }
      if (rt.onTempSession) {
        window.removeEventListener(INTEREST_TEMP_SESSION_EVENT, rt.onTempSession);
      }
      rt.onSignal = null;
      rt.onTempSession = null;
      rt.installed = false;
    }
  };
}

export function getInterestHostStatsForTests() {
  const rt = getRuntime();
  return {
    refCount: rt.refCount,
    installed: rt.installed,
    activeTemporarySessions: [...rt.activeTemporarySessions],
    learningPausedHint: rt.learningPausedHint,
    learningEpochHint: rt.learningEpochHint,
  };
}

export function resetInterestHostForTests() {
  const rt = getRuntime();
  if (typeof window !== "undefined" && rt.installed) {
    if (rt.onSignal) {
      window.removeEventListener(INTEREST_SIGNAL_EVENT, rt.onSignal);
    }
    if (rt.onTempSession) {
      window.removeEventListener(INTEREST_TEMP_SESSION_EVENT, rt.onTempSession);
    }
  }
  rt.refCount = 0;
  rt.installed = false;
  rt.onSignal = null;
  rt.onTempSession = null;
  rt.activeTemporarySessions.clear();
  rt.recentDispatchTimes.clear();
  rt.learningPausedHint = false;
  rt.learningEpochHint = undefined;
  for (const ctrl of rt.inFlight) ctrl.abort();
  rt.inFlight.clear();
}
