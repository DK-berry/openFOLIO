"use client";
import { useT } from "@/i18n/client/use-t";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  X,
} from "lucide-react";
import {
  jobFailureReason,
  isIncompletePatrol,
  type JobProgress,
} from "@/shared";
import { useSyncJobs } from "./sync-context";
import styles from "./sync-banner.module.css";

function getProgressPercent(job: JobProgress): number {
  if (job.status === "succeeded" || job.phase === "done") return 100;
  if (job.status === "failed" || job.phase === "failed") return 100;
  switch (job.phase) {
    case "queued":
      return 8;
    case "fetch": {
      const ratio =
        job.totalVenues > 0
          ? Math.min(1, job.completedVenues / job.totalVenues)
          : 0.25;
      return Math.round(12 + ratio * 43);
    }
    case "filter":
      return 64;
    case "score": {
      const denom = Math.max(1, job.filtered || job.scanned || 1);
      const ratio = Math.min(1, job.scored / denom);
      return Math.round(70 + ratio * 22);
    }
    case "commit":
      return 96;
    default:
      return 12;
  }
}

function formatStageCopy(
  t: ReturnType<typeof useT<"shell">>,
  job: JobProgress,
  stalledReason: "network" | "timeout" | null,
): string {
  if (stalledReason === "network") {
    return t("syncOffline");
  }
  if (stalledReason === "timeout") {
    return t("syncSlow");
  }
  if (jobFailureReason(job) === "cancelled") return t("patrolCancelled");
  if (isIncompletePatrol(job)) {
    const state =
      job.status === "failed" ? t("patrolIncomplete") : t("partial");
    const pending = t("remaining", {
      venues: job.remainingVenues ?? job.failedVenues.length,
      scores: job.remainingScores ?? 0,
    });
    return t("patrolProgress", {
      state: state,
      added: job.inserted,
      pending: pending,
    });
  }
  if (job.status === "failed" || job.phase === "failed") {
    return t("syncFailed");
  }
  if (job.status === "succeeded" || job.phase === "done") {
    return t("synced", { added: job.inserted });
  }
  switch (job.phase) {
    case "queued":
    case "fetch":
      return t("fetching", {
        done: job.completedVenues,
        total: job.totalVenues,
        venue: job.currentVenue ? ` · ${job.currentVenue}` : "",
      });
    case "filter":
      return t("filtering", { scanned: job.scanned });
    case "score":
      return t("ranking", { scored: job.scored });
    case "commit":
      return t("committing", { added: job.inserted });
    default:
      return t("preparing");
  }
}

export function SyncBanner() {
  const t = useT("shell");
  const router = useRouter();
  const pathname = usePathname();
  const {
    activeJob,
    visible,
    collapsed,
    stalledReason,
    cancelling,
    setCollapsed,
    cancelActiveJob,
    reconnectJob,
    dismissBanner,
    triggerPatrol,
    startBackfill,
    pauseAutoDismiss,
  } = useSyncJobs();

  const [showFailures, setShowFailures] = useState(false);

  if (!visible || !activeJob) return null;

  const isRunning =
    activeJob.status === "pending" || activeJob.status === "running";
  const isSucceeded = activeJob.status === "succeeded";
  const isFailed = activeJob.status === "failed";
  const retryPatrol = isIncompletePatrol(activeJob);
  const visualState =
    stalledReason || retryPatrol
      ? "stalled"
      : isSucceeded
        ? "succeeded"
        : isFailed
          ? "failed"
          : "running";
  const percent = getProgressPercent(activeJob);
  const stageCopy = formatStageCopy(t, activeJob, stalledReason);
  const streamLabel =
    activeJob.stream === "backfill" ? t("backfill") : t("patrol");

  if (collapsed) {
    return (
      <div className={styles.collapsedBar} data-sync-banner="collapsed">
        <button
          type="button"
          className={styles.collapsedChip}
          onClick={() => setCollapsed(false)}
        >
          <span className={styles.dot} data-state={visualState} />
          <span>{streamLabel}</span>
          <span>{retryPatrol ? t("retryPending") : `${percent}%`}</span>
          <ChevronDown size={14} />
        </button>
      </div>
    );
  }

  function handleViewNow() {
    const target = activeJob?.stream === "backfill" ? "/backfill" : "/triage";
    dismissBanner();
    window.dispatchEvent(new CustomEvent("folio:view-new-sync"));
    if (pathname !== target) {
      router.push(target);
    }
  }

  return (
    <div
      className={styles.bannerWrap}
      data-sync-banner="expanded"
      data-sync-status={activeJob.status}
      onMouseEnter={() => pauseAutoDismiss(true)}
      onMouseLeave={() => {
        if (!showFailures) pauseAutoDismiss(false);
      }}
    >
      <div className={styles.banner} role="status" aria-live="polite">
        <div className={styles.row}>
          <span
            className={styles.dot}
            data-state={visualState}
            aria-hidden="true"
          />
          <span className={styles.streamTag}>{streamLabel}</span>
          <span className={styles.copy} title={stageCopy}>
            {stageCopy}
          </span>

          <div className={styles.actions}>
            {(isSucceeded || retryPatrol) &&
              activeJob.failedVenues.length > 0 && (
                <button
                  type="button"
                  className={styles.warnBtn}
                  aria-expanded={showFailures}
                  onClick={() => {
                    const next = !showFailures;
                    setShowFailures(next);
                    pauseAutoDismiss(next);
                  }}
                  title={t("showFailures")}
                >
                  <AlertCircle size={13} />
                  {t("failedVenues", { total: activeJob.failedVenues.length })}
                </button>
              )}

            {isSucceeded && (
              <button
                type="button"
                className={styles.pillBtn}
                onClick={handleViewNow}
              >
                {t("viewNow")}
              </button>
            )}

            {stalledReason && isRunning && (
              <button
                type="button"
                className={styles.pillBtn}
                onClick={reconnectJob}
              >
                <RefreshCw size={12} />
                {t("reconnect")}
              </button>
            )}

            {(retryPatrol || (isFailed && activeJob.stream === "backfill")) && (
              <button
                type="button"
                className={styles.pillBtn}
                onClick={() =>
                  void (activeJob.stream === "backfill"
                    ? startBackfill()
                    : triggerPatrol({ retryId: activeJob.jobId }))
                }
              >
                <RefreshCw size={12} />
                {retryPatrol ? t("retryIncomplete") : t("retry")}
              </button>
            )}

            {isRunning && (
              <>
                <button
                  type="button"
                  className={styles.ghostBtn}
                  onClick={() => setCollapsed(true)}
                >
                  <ChevronUp size={13} />
                  {t("collapseBanner")}
                </button>
                <button
                  type="button"
                  className={styles.ghostBtn}
                  disabled={cancelling}
                  onClick={() => void cancelActiveJob()}
                >
                  {t("cancel")}
                </button>
              </>
            )}

            {!isRunning && (
              <button
                type="button"
                className={styles.ghostBtn}
                aria-label={t("dismissSync")}
                onClick={dismissBanner}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {showFailures && activeJob.failedVenues.length > 0 && (
          <div className={styles.failedList}>
            {activeJob.failedVenues.map((fv) => (
              <span key={`${fv.id}-${fv.abbr}`} className={styles.failedItem}>
                <strong>{fv.abbr}</strong>：{fv.reason}
              </span>
            ))}
          </div>
        )}

        <div className={styles.progressTrack} aria-hidden="true">
          <div
            className={styles.progressFill}
            data-state={visualState}
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
    </div>
  );
}
