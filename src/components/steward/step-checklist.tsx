"use client";

import { useState } from "react";
import { Check, ChevronDown, CircleAlert, Minus } from "lucide-react";
import type { PlanStep } from "@/shared/steward-v7";
import styles from "./steward-v7.module.css";

export function isMultiStepPlan(steps?: readonly PlanStep[] | null): boolean {
  if (!steps || steps.length === 0) return false;
  if (steps.length >= 3) return true;
  return steps.some((step) => step.id !== "prepare" && step.id !== "answer");
}

function formatDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  if (ms < 1000) return `${Math.max(100, Math.round(ms / 100) * 100)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function StepIcon({ status }: { status: PlanStep["status"] }) {
  if (status === "done") {
    return (
      <span className={styles.stepDotDone} aria-label="已完成">
        <Check aria-hidden="true" />
      </span>
    );
  }
  if (status === "in_progress") {
    return <span className={styles.pulseDot} aria-label="进行中" />;
  }
  if (status === "failed") {
    return (
      <span className={styles.stepDotFailed} aria-label="未完成">
        <CircleAlert aria-hidden="true" />
      </span>
    );
  }
  if (status === "skipped") {
    return (
      <span className={styles.stepDotSkipped} aria-label="已跳过">
        <Minus aria-hidden="true" />
      </span>
    );
  }
  return <span className={styles.stepDotPending} aria-label="待执行" />;
}

export function StepChecklist({
  steps,
  elapsedMs,
  live = false,
  archived = false,
}: {
  steps: readonly PlanStep[];
  elapsedMs?: number;
  live?: boolean;
  archived?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  if (!isMultiStepPlan(steps)) return null;

  const total = steps.length;
  const doneCount = steps.filter((s) => s.status === "done").length;
  const failedStep = steps.find((s) => s.status === "failed");
  const activeStep = steps.find((s) => s.status === "in_progress");
  const waitingStep = steps.find((s) => s.detail?.startsWith("等待确认"));
  const totalElapsed =
    elapsedMs ??
    steps.reduce((acc, s) => acc + (s.elapsedMs ?? 0), 0);

  let headline: string;
  let leadIcon: "progress" | "done" | "failed" = "done";

  if (waitingStep) {
    leadIcon = "failed";
    headline = `等待确认 · ${waitingStep.title}`;
  } else if (live || activeStep) {
    leadIcon = "progress";
    const stepIndex = activeStep
      ? Math.min(total, steps.indexOf(activeStep) + 1)
      : Math.min(total, doneCount + 1);
    headline = activeStep
      ? `正在执行 ${stepIndex}/${total} · ${activeStep.title}`
      : `正在执行 ${stepIndex}/${total}`;
  } else if (failedStep) {
    leadIcon = "failed";
    headline = `已完成 ${doneCount}/${total} 步 · 部分步骤未完成`;
  } else {
    leadIcon = "done";
    headline = `已完成 ${doneCount}/${total} 步`;
  }

  return (
    <section
      className={
        archived
          ? `${styles.checklistWrap} ${styles.checklistArchived}`
          : styles.checklistWrap
      }
      aria-label="实时执行步骤"
      data-steward-checklist={archived ? "archived" : "live"}
    >
      <button
        type="button"
        className={styles.checklistToggle}
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        {leadIcon === "progress" ? (
          <span className={styles.pulseDot} aria-hidden="true" />
        ) : leadIcon === "failed" ? (
          <span className={styles.stepDotFailed} aria-hidden="true">
            <CircleAlert aria-hidden="true" />
          </span>
        ) : (
          <span className={styles.stepDotDone} aria-hidden="true">
            <Check aria-hidden="true" />
          </span>
        )}
        <span className={styles.checklistLabel} title={headline}>
          {headline}
        </span>
        {totalElapsed > 0 && (
          <span className={styles.checklistMeta}>
            {formatDuration(totalElapsed)}
          </span>
        )}
        <ChevronDown className={styles.checklistChevron} aria-hidden="true" />
      </button>

      {expanded && (
        <ol className={styles.checklistBody} aria-label="步骤明细">
          {steps.map((step) => (
            <li
              key={step.id}
              className={styles.stepRow}
              data-status={step.status}
              data-step-id={step.id}
            >
              <StepIcon status={step.status} />
              <div className={styles.stepTextWrap}>
                <span className={styles.stepTitle}>{step.title}</span>
                {step.detail && (
                  <span className={styles.stepDetail}>{step.detail}</span>
                )}
              </div>
              <span className={styles.stepElapsed}>
                {step.status === "in_progress"
                  ? "进行中"
                  : step.elapsedMs
                    ? formatDuration(step.elapsedMs)
                    : ""}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
