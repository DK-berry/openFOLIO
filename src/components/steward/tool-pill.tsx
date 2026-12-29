"use client";

import { getStewardT, useStewardT } from "./messages";
import { useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
} from "lucide-react";
import type { ToolActivityItem } from "@/shared/steward-v7";
import styles from "./steward-v7.module.css";

export type LiveToolActivity = {
  callId: string;
  labelZh: string;
  state: "running" | "done" | "failed";
  summary?: string;
  elapsedMs?: number;
  filterSummaryZh?: string;
  displayItems?: ToolActivityItem["displayItems"];
};

export function sanitizeHumanSummary(
  labelZh: string,
  summary?: string,
  ok = true,
  t = getStewardT(),
): string {
  const cleaned = summary?.replace(/\s+/g, " ").trim() ?? "";
  if (
    !cleaned ||
    /^\s*[[{]/.test(cleaned) ||
    /"[\w_]+"\s*:/.test(cleaned) ||
    /\b[a-z]{2,}_[a-z]{2,}(?:_[a-z]+)?\b/.test(cleaned)
  ) {
    return ok ? t("toolDone", { value: labelZh }) : t("toolIncomplete", { value: labelZh });
  }
  const firstLine = cleaned.split(/\r?\n/)[0]?.trim() ?? cleaned;
  const trimmed =
    firstLine.length > 72 ? `${firstLine.slice(0, 72).trimEnd()}…` : firstLine;
  if (trimmed.startsWith(labelZh)) return trimmed;
  return `${labelZh} · ${trimmed}`;
}

function formatMs(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  if (ms < 950) return `${Math.max(100, Math.round(ms / 100) * 100)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ToolActivityPill({
  activity,
  onNavigate,
  suppressRunningSpinner = false,
}: {
  activity: LiveToolActivity;
  onNavigate?: (path: string) => void;
  suppressRunningSpinner?: boolean;
}) {
  const t = useStewardT();
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const items = activity.displayItems ?? [];
  const hasDetails =
    activity.state !== "running" &&
    (Boolean(activity.filterSummaryZh) || items.length > 0);
  const visibleItems = showAll ? items : items.slice(0, 6);

  const headline =
    activity.state === "running"
      ? t("working", { value: activity.labelZh })
      : sanitizeHumanSummary(
          activity.labelZh,
          activity.summary,
          activity.state === "done",
          t,
        );

  return (
    <div
      className={styles.toolPillCard}
      data-state={activity.state}
      data-tool-pill="true"
    >
      <button
        type="button"
        className={styles.toolPillBtn}
        data-expandable={hasDetails ? "true" : "false"}
        aria-expanded={hasDetails ? expanded : undefined}
        onClick={() => {
          if (hasDetails) setExpanded((prev) => !prev);
        }}
      >
        {activity.state === "running" ? (
          suppressRunningSpinner ? (
            <span className={styles.stepDotPending} aria-hidden="true" />
          ) : (
            <LoaderCircle
              className={`${styles.toolPillIcon} ${styles.toolPillIconRun} animate-spin motion-reduce:animate-none`}
              aria-hidden="true"
            />
          )
        ) : activity.state === "done" ? (
          <Check
            className={`${styles.toolPillIcon} ${styles.toolPillIconOk}`}
            aria-label={t("done")}
          />
        ) : (
          <CircleAlert
            className={`${styles.toolPillIcon} ${styles.toolPillIconFail}`}
            aria-label={t("incomplete")}
          />
        )}
        <span className={styles.toolPillText} title={headline}>
          {headline}
        </span>
        {activity.elapsedMs !== undefined && activity.state !== "running" && (
          <span className={styles.toolPillTime}>
            {formatMs(activity.elapsedMs)}
          </span>
        )}
        {hasDetails && (
          <ChevronRight className={styles.toolPillChevron} aria-hidden="true" />
        )}
      </button>

      {hasDetails && expanded && (
        <div className={styles.toolPillDetails} data-tool-pill-details="true">
          {activity.filterSummaryZh && (
            <p className={styles.toolFilterEcho}>{activity.filterSummaryZh}</p>
          )}
          {visibleItems.length > 0 && (
            <ul className={styles.toolItemList}>
              {visibleItems.map((item, idx) => (
                <li
                  key={`${item.paperId ?? item.title}-${idx}`}
                  className={styles.toolItemRow}
                >
                  <div className={styles.toolItemBody}>
                    <span className={styles.toolItemTitle}>{item.title}</span>
                    {item.subtitle && (
                      <span className={styles.toolItemSub}>{item.subtitle}</span>
                    )}
                  </div>
                  {item.paperId && onNavigate ? (
                    <button
                      type="button"
                      className={styles.toolItemLink}
                      onClick={() => onNavigate(`/reader/${item.paperId}`)}
                    >
                      <BookOpen aria-hidden="true" />
                      {t("read")}
                    </button>
                  ) : item.href ? (
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      className={styles.toolItemLink}
                    >
                      {t("original")}
                      <ArrowUpRight aria-hidden="true" />
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {items.length > 6 && (
            <button
              type="button"
              className={styles.toolMoreBtn}
              onClick={() => setShowAll((prev) => !prev)}
            >
              {showAll ? t("collapse") : t("expandMore", { value: items.length - 6 })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function ToolActivityGroup({
  activities,
  onNavigate,
  suppressRunningSpinner = false,
}: {
  activities: readonly LiveToolActivity[];
  onNavigate?: (path: string) => void;
  suppressRunningSpinner?: boolean;
}) {
  const t = useStewardT();
  if (activities.length === 0) return null;
  return (
    <div
      className={
        activities.length > 1
          ? styles.toolGroup
          : `${styles.toolGroup} ${styles.toolGroupSingle}`
      }
      role="group"
      aria-label={t("toolHistory")}
      data-tool-activity-group="true"
    >
      {activities.map((activity) => (
        <ToolActivityPill
          key={activity.callId}
          activity={activity}
          onNavigate={onNavigate}
          suppressRunningSpinner={suppressRunningSpinner}
        />
      ))}
    </div>
  );
}

export function toLiveToolActivities(
  items?: readonly ToolActivityItem[],
): LiveToolActivity[] {
  if (!items?.length) return [];
  return items.map((item, idx) => ({
    callId: item.callId ?? `${item.labelZh}-${idx}`,
    labelZh: item.labelZh,
    state: item.ok ? "done" : "failed",
    summary: item.summary,
    elapsedMs: item.elapsedMs,
    filterSummaryZh: item.filterSummaryZh,
    displayItems: item.displayItems,
  }));
}
