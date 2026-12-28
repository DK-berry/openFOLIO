"use client";
import { useT } from "@/i18n/client/use-t";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  isIncompletePatrol,
  jobProgress,
  jobTicket,
  type JobProgress,
} from "@/shared";
import { libraryFetch, formatHttpErrorMessage } from "../api";
import { useToast } from "../ui/feedback";

const SESSION_JOB_KEY = "folio:active-sync-job-id";
const POLL_INTERVAL_MS = 1000;
const LATEST_STALL_MS = 40_000;
const MAX_CONSECUTIVE_ERRORS = 3;
const AUTO_DISMISS_MS = 6000;

import { minYear, maxYear } from "@/shared/backfill-range";
export type BackfillStartOptions = {
  year?: number;
  fromYear?: number;
  toYear?: number;
  missingOnly?: boolean;
  mode?: "exhaustive_venue_sweep" | "direction_slices" | "single_venue";
  yearFrom?: number;
  yearTo?: number;
  years?: number[];
  venueIds?: string[];
  includeClassics?: boolean;
  directionIds?: string[];
  useLlm?: boolean;
};

export type SyncStallReason = "network" | "timeout" | null;

type SyncContextValue = {
  activeJob: JobProgress | null;
  visible: boolean;
  collapsed: boolean;
  stalledReason: SyncStallReason;
  cancelling: boolean;
  isSyncingLatest: boolean;
  isSyncingBackfill: boolean;
  setCollapsed: (collapsed: boolean) => void;
  startLatestSync: () => Promise<boolean>;
  triggerPatrol: (options?: {
    retryId?: string;
    fresh?: boolean;
  }) => Promise<boolean>;
  startBackfill: (options?: BackfillStartOptions) => Promise<boolean>;
  startVenueBackfill: (venueId: string, venueAbbr?: string) => Promise<boolean>;
  cancelActiveJob: () => Promise<void>;
  reconnectJob: () => void;
  dismissBanner: () => void;
  pauseAutoDismiss: (paused: boolean) => void;
};

const SyncContext = createContext<SyncContextValue | null>(null);

const activeJobsSchema = z.array(jobProgress);

function readSavedJobId(): string | null {
  try {
    return window.sessionStorage.getItem(SESSION_JOB_KEY);
  } catch {
    return null;
  }
}

function writeSavedJobId(jobId: string | null) {
  try {
    if (jobId) window.sessionStorage.setItem(SESSION_JOB_KEY, jobId);
    else window.sessionStorage.removeItem(SESSION_JOB_KEY);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function isRunningStatus(status: JobProgress["status"]): boolean {
  return status === "pending" || status === "running";
}

function makeInitialProgress(
  jobId: string,
  stream: "latest" | "backfill",
): JobProgress {
  return {
    jobId,
    stream,
    status: "pending",
    phase: "queued",
    completedVenues: 0,
    totalVenues: 0,
    currentVenue: null,
    scanned: 0,
    filtered: 0,
    scored: 0,
    inserted: 0,
    duplicates: 0,
    updated: 0,
    failedVenues: [],
    partial: false,
    updatedAt: new Date().toISOString(),
    lastError: null,
    result: null,
  };
}

export function SyncJobProvider({ children }: { children: ReactNode }) {
  const t = useT("shell");
  const { mutate } = useSWRConfig();
  const toast = useToast();

  const [activeJob, setActiveJob] = useState<JobProgress | null>(null);
  const [visible, setVisible] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [stalledReason, setStalledReason] = useState<SyncStallReason>(null);
  const [cancelling, setCancelling] = useState(false);
  const [autoDismissPaused, setAutoDismissPaused] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const notifiedDoneJobIdRef = useRef<string | null>(null);
  const currentJobIdRef = useRef<string | null>(null);
  const startingJobsRef = useRef<Set<string>>(new Set());

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const clearDismissTimer = useCallback(() => {
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const revalidateStreams = useCallback(async () => {
    await mutate(
      (key) =>
        typeof key === "string" &&
        (key === "/api/radar" ||
          key.startsWith("/api/radar?") ||
          key === "/api/backfill/status" ||
          key.startsWith("/api/backfill/status?") ||
          key === "/api/patrol/status"),
      undefined,
      { revalidate: true },
    );
  }, [mutate]);

  const pollJobRef = useRef<((jobId: string) => Promise<void>) | null>(null);

  const pollJobOnce = useCallback(
    async (jobId: string) => {
      if (currentJobIdRef.current !== jobId) return;

      try {
        const res = await libraryFetch(
          `/api/jobs/${encodeURIComponent(jobId)}`,
          {
            cache: "no-store",
          },
        );
        if (res.status === 404 && currentJobIdRef.current === jobId) {
          writeSavedJobId(null);
          currentJobIdRef.current = null;
          setVisible(false);
          return;
        }
        const json = await res.json();
        if (!res.ok) {
          throw new Error("poll failed");
        }
        const parsed = jobProgress.parse(json);
        if (currentJobIdRef.current !== jobId) return;

        consecutiveErrorsRef.current = 0;
        if (parsed.continuedBy) {
          const next = parsed.continuedBy;
          currentJobIdRef.current = next;
          writeSavedJobId(next);
          setActiveJob(makeInitialProgress(next, parsed.stream));
          void pollJobRef.current?.(next);
          return;
        }
        setActiveJob(parsed);
        setVisible(true);

        if (isRunningStatus(parsed.status)) {
          if (
            parsed.stream === "latest" &&
            parsed.status === "running" &&
            Date.now() - Date.parse(parsed.updatedAt) >= LATEST_STALL_MS
          ) {
            setStalledReason("timeout");
            clearPollTimer();
            return;
          }
          clearPollTimer();
          pollTimerRef.current = setTimeout(() => {
            void pollJobRef.current?.(jobId);
          }, POLL_INTERVAL_MS);
        } else {
          clearPollTimer();
          writeSavedJobId(isIncompletePatrol(parsed) ? jobId : null);
          setStalledReason(null);
          if (
            (parsed.status === "succeeded" || parsed.stream === "latest") &&
            notifiedDoneJobIdRef.current !== parsed.jobId
          ) {
            notifiedDoneJobIdRef.current = parsed.jobId;
            await revalidateStreams();
            window.dispatchEvent(
              new CustomEvent<JobProgress>("folio:sync-completed", {
                detail: parsed,
              }),
            );
          }
        }
      } catch {
        if (currentJobIdRef.current !== jobId) return;
        consecutiveErrorsRef.current += 1;
        if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_ERRORS) {
          setStalledReason("network");
          clearPollTimer();
          return;
        }
        clearPollTimer();
        pollTimerRef.current = setTimeout(() => {
          void pollJobRef.current?.(jobId);
        }, POLL_INTERVAL_MS);
      }
    },
    [clearPollTimer, revalidateStreams],
  );

  useEffect(() => {
    pollJobRef.current = pollJobOnce;
  }, [pollJobOnce]);

  const attachJob = useCallback(
    (initial: JobProgress) => {
      clearPollTimer();
      clearDismissTimer();
      currentJobIdRef.current = initial.jobId;
      consecutiveErrorsRef.current = 0;
      setStalledReason(null);
      setCollapsed(false);
      setActiveJob(initial);
      setVisible(true);

      if (isRunningStatus(initial.status)) {
        writeSavedJobId(initial.jobId);
        pollTimerRef.current = setTimeout(() => {
          void pollJobOnce(initial.jobId);
        }, 120);
      } else {
        writeSavedJobId(null);
      }
    },
    [clearDismissTimer, clearPollTimer, pollJobOnce],
  );

  // Resume any active server job or sessionStorage job on mount
  useEffect(() => {
    let cancelled = false;
    async function resume() {
      try {
        const res = await libraryFetch("/api/jobs?active=1", {
          cache: "no-store",
        });
        if (res.ok && !cancelled) {
          const json = await res.json();
          const parsed = activeJobsSchema.safeParse(json);
          if (parsed.success && parsed.data.length > 0) {
            const preferred =
              parsed.data.find((j) => isRunningStatus(j.status)) ??
              parsed.data[0];
            if (preferred && !cancelled && !currentJobIdRef.current) {
              attachJob(preferred);
              return;
            }
          }
        }
      } catch {
        // Ignore resume probe failures
      }

      const savedId = readSavedJobId();
      if (!savedId || cancelled || currentJobIdRef.current) return;
      // A disconnected client may have missed the terminal event or an
      // automatic continuation. Reuse normal polling to follow either case.
      currentJobIdRef.current = savedId;
      await pollJobOnce(savedId);
    }
    void resume();

    return () => {
      cancelled = true;
      currentJobIdRef.current = null;
      clearPollTimer();
      clearDismissTimer();
    };
  }, [attachJob, clearDismissTimer, clearPollTimer, pollJobOnce]);

  // Auto-fade succeeded banner after 6s unless paused by user interaction
  useEffect(() => {
    clearDismissTimer();
    if (
      !visible ||
      !activeJob ||
      activeJob.status !== "succeeded" ||
      isIncompletePatrol(activeJob) ||
      autoDismissPaused
    ) {
      return;
    }
    dismissTimerRef.current = setTimeout(() => {
      setVisible(false);
    }, AUTO_DISMISS_MS);
    return clearDismissTimer;
  }, [activeJob, autoDismissPaused, clearDismissTimer, visible]);

  const startLatestSync = useCallback(async () => {
    if (startingJobsRef.current.has("latest")) return false;
    startingJobsRef.current.add("latest");
    try {
      const response = await libraryFetch("/api/radar/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stream: "latest", async: true }),
      });
      const json: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        toast(
          response.headers.get("X-OpenFOLIO-Reason") === "DIRECTION_REQUIRED"
            ? t("enableInterestFirst")
            : formatHttpErrorMessage(response.status, json, response.headers),
          true,
        );
        return false;
      }
      const ticket = jobTicket.safeParse(json);
      if (ticket.success) {
        attachJob(makeInitialProgress(ticket.data.jobId, ticket.data.stream));
        return true;
      }
      // Graceful fallback if synchronous result returned
      await revalidateStreams();
      toast(t("refreshed"));
      return true;
    } catch {
      toast(t("refreshNetwork"), true);
      return false;
    } finally {
      startingJobsRef.current.delete("latest");
    }
  }, [attachJob, revalidateStreams, toast, t]);

  const startBackfill = useCallback(
    async (options?: BackfillStartOptions) => {
      if (startingJobsRef.current.has("backfill")) return false;
      startingJobsRef.current.add("backfill");
      try {
        const response = await libraryFetch("/api/backfill/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options ?? {}),
        });
        const json: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          toast(
            formatHttpErrorMessage(response.status, json, response.headers),
            true,
          );
          return false;
        }
        const ticket = jobTicket.parse(json);
        attachJob(makeInitialProgress(ticket.jobId, ticket.stream));
        return true;
      } catch {
        toast(t("backfillLater"), true);
        return false;
      } finally {
        startingJobsRef.current.delete("backfill");
      }
    },
    [attachJob, toast, t],
  );

  const triggerPatrol = useCallback(
    async (options?: { retryId?: string; fresh?: boolean }) => {
      if (startingJobsRef.current.has("patrol")) return false;
      startingJobsRef.current.add("patrol");
      try {
        const path = options?.retryId
          ? `/api/jobs/${encodeURIComponent(options.retryId)}/retry`
          : "/api/patrol/trigger" + (options?.fresh ? "?fresh=1" : "");
        const response = await libraryFetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const json: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          toast(
            formatHttpErrorMessage(response.status, json, response.headers),
            true,
          );
          return false;
        }
        const ticket = jobTicket.parse(json);
        attachJob(makeInitialProgress(ticket.jobId, ticket.stream));
        toast(options?.retryId ? t("retryConnected") : t("patrolStarted"));
        return true;
      } catch {
        toast(t("patrolNetwork"), true);
        return false;
      } finally {
        startingJobsRef.current.delete("patrol");
      }
    },
    [attachJob, toast, t],
  );

  const startVenueBackfill = useCallback(
    async (venueId: string, venueAbbr?: string) => {
      const lockKey = `venue:${venueId}`;
      if (
        startingJobsRef.current.has(lockKey) ||
        startingJobsRef.current.has("backfill")
      ) {
        return false;
      }
      startingJobsRef.current.add(lockKey);
      try {
        const response = await libraryFetch(
          `/api/venues/${encodeURIComponent(venueId)}/backfill`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ yearFrom: minYear, yearTo: maxYear() }),
          },
        );
        const json: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          toast(
            formatHttpErrorMessage(response.status, json, response.headers),
            true,
          );
          return false;
        }
        const ticket = jobTicket.parse(json);
        attachJob(makeInitialProgress(ticket.jobId, ticket.stream));
        toast(
          venueAbbr
            ? t("venueStarted", {
                venue: venueAbbr,
                start: String(minYear),
                end: String(maxYear()),
              })
            : t("venueYears", {
                start: String(minYear),
                end: String(maxYear()),
              }),
        );
        return true;
      } catch {
        toast(t("venueLater"), true);
        return false;
      } finally {
        startingJobsRef.current.delete(lockKey);
      }
    },
    [attachJob, toast, t],
  );

  const cancelActiveJob = useCallback(async () => {
    if (!activeJob || cancelling) return;
    setCancelling(true);
    try {
      const res = await libraryFetch(
        `/api/jobs/${encodeURIComponent(activeJob.jobId)}/cancel`,
        { method: "POST" },
      );
      if (res.ok) {
        const parsed = jobProgress.safeParse(await res.json());
        clearPollTimer();
        writeSavedJobId(null);
        setStalledReason(null);
        if (parsed.success) {
          setActiveJob(parsed.data);
        }
        await revalidateStreams();
        toast(t("cancelled"));
      } else {
        toast(t("cancelFailed"), true);
      }
    } catch {
      toast(t("cancelFailed"), true);
    } finally {
      setCancelling(false);
    }
  }, [activeJob, cancelling, clearPollTimer, revalidateStreams, toast, t]);

  const reconnectJob = useCallback(() => {
    if (!activeJob) return;
    consecutiveErrorsRef.current = 0;
    setStalledReason(null);
    currentJobIdRef.current = activeJob.jobId;
    void pollJobOnce(activeJob.jobId);
  }, [activeJob, pollJobOnce]);

  const dismissBanner = useCallback(() => {
    clearDismissTimer();
    writeSavedJobId(null);
    setVisible(false);
  }, [clearDismissTimer]);

  const isRunning = Boolean(
    activeJob && isRunningStatus(activeJob.status) && !stalledReason,
  );
  const isSyncingLatest = isRunning && activeJob?.stream === "latest";
  const isSyncingBackfill = isRunning && activeJob?.stream === "backfill";

  const value = useMemo<SyncContextValue>(
    () => ({
      activeJob,
      visible,
      collapsed,
      stalledReason,
      cancelling,
      isSyncingLatest,
      isSyncingBackfill,
      setCollapsed,
      startLatestSync,
      triggerPatrol,
      startBackfill,
      startVenueBackfill,
      cancelActiveJob,
      reconnectJob,
      dismissBanner,
      pauseAutoDismiss: setAutoDismissPaused,
    }),
    [
      activeJob,
      visible,
      collapsed,
      stalledReason,
      cancelling,
      isSyncingLatest,
      isSyncingBackfill,
      startLatestSync,
      triggerPatrol,
      startBackfill,
      startVenueBackfill,
      cancelActiveJob,
      reconnectJob,
      dismissBanner,
    ],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSyncJobs(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error("useSyncJobs must be used inside SyncJobProvider");
  }
  return ctx;
}
