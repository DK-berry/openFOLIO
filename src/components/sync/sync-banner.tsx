"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  X,
} from "lucide-react";
import { isIncompletePatrol, type JobProgress } from "@/shared";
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
  job: JobProgress,
  stalledReason: "network" | "timeout" | null,
): string {
  if (stalledReason === "network") {
    return "进度连接暂时中断，后台仍在继续处理";
  }
  if (stalledReason === "timeout") {
    return "同步耗时略长，后台仍在处理中";
  }
  if (job.stream === "latest" && job.lastError === "已取消") return "巡检已取消";
  if (isIncompletePatrol(job)) {
    const state = job.status === "failed" ? "巡检未完成" : "部分完成";
    const pending = `待补 ${job.remainingVenues ?? job.failedVenues.length} 个来源、${job.remainingScores ?? 0} 篇评分`;
    return (
      `${state} · 新增 ${job.inserted} 篇 · ${pending}` +
      (job.lastError ? " · " + job.lastError : "")
    );
  }
  if (job.status === "failed" || job.phase === "failed") {
    return `同步未完成${job.lastError ? ` · ${job.lastError}` : ""}`;
  }
  if (job.status === "succeeded" || job.phase === "done") {
    return `4/4 完成 · 新增 ${job.inserted} 篇高相关`;
  }
  switch (job.phase) {
    case "queued":
    case "fetch":
      return `1/4 抓取学术源 (${job.completedVenues}/${job.totalVenues}${job.currentVenue ? ` · ${job.currentVenue}` : ""})`;
    case "filter":
      return `2/4 去重与初筛（已扫 ${job.scanned} 篇）`;
    case "score":
      return `3/4 AI 画像精排（已评 ${job.scored} 篇）`;
    case "commit":
      return `4/4 正在写入精选结果（新增 ${job.inserted} 篇）`;
    default:
      return "正在准备同步任务…";
  }
}

export function SyncBanner() {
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
  const stageCopy = formatStageCopy(activeJob, stalledReason);
  const streamLabel = activeJob.stream === "backfill" ? "历史补档" : "文献巡检";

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
          <span>{retryPatrol ? "待补跑" : `${percent}%`}</span>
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
            {(isSucceeded || retryPatrol) && activeJob.failedVenues.length > 0 && (
              <button
                type="button"
                className={styles.warnBtn}
                aria-expanded={showFailures}
                onClick={() => {
                  const next = !showFailures;
                  setShowFailures(next);
                  pauseAutoDismiss(next);
                }}
                title="查看采集失败的学术源"
              >
                <AlertCircle size={13} />
                {activeJob.failedVenues.length} 个源暂未连上
              </button>
            )}

            {isSucceeded && (
              <button
                type="button"
                className={styles.pillBtn}
                onClick={handleViewNow}
              >
                立即查看
              </button>
            )}

            {stalledReason && isRunning && (
              <button
                type="button"
                className={styles.pillBtn}
                onClick={reconnectJob}
              >
                <RefreshCw size={12} />
                重连进度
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
                {retryPatrol ? "补跑未完成项" : "重试"}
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
                  收起
                </button>
                <button
                  type="button"
                  className={styles.ghostBtn}
                  disabled={cancelling}
                  onClick={() => void cancelActiveJob()}
                >
                  取消
                </button>
              </>
            )}

            {!isRunning && (
              <button
                type="button"
                className={styles.ghostBtn}
                aria-label="关闭同步提示"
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
