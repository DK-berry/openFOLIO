"use client";

import { presentGate } from "@/i18n/messages/work/presentation";
import { useWorkT } from "./messages";
import { useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, LoaderCircle, ShieldAlert } from "lucide-react";
import type { GateViewV1, WorkItemSnapshotV1 } from "@/shared/work-items-v1";
import { createWorkRequestId, submitWorkDecision } from "./work-api";
import styles from "./work.module.css";

export type NeedsYouGateCardProps = {
  gate: GateViewV1;
  onResolved: (item: WorkItemSnapshotV1, gate: GateViewV1) => void;
  onRefreshRequested: () => Promise<void> | void;
};

export function NeedsYouGateCard({
  gate: original,
  onResolved,
  onRefreshRequested,
}: NeedsYouGateCardProps) {
  const t = useWorkT();
  const gate = useMemo(() => presentGate(original, t), [original, t]);
  const defaultChoice = useMemo(
    () =>
      gate.options.find((opt) => opt.recommended)?.id ??
      gate.options[0]?.id ??
      "",
    [gate.options],
  );

  const gateScopeKey = `${gate.gateId}:${gate.revision}:${gate.planRev}`;
  const [choiceState, setChoiceState] = useState<{
    scope: string;
    values: string[];
  }>(() => ({
    scope: gateScopeKey,
    values: defaultChoice ? [defaultChoice] : [],
  }));
  const [paperState, setPaperState] = useState<{
    scope: string;
    values: string[];
  }>(() => ({
    scope: gateScopeKey,
    values: gate.selectablePaperIds ? [...gate.selectablePaperIds] : [],
  }));
  const [submitting, setSubmitting] = useState(false);
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const validOptionIds = useMemo(
    () => new Set(gate.options.map((opt) => opt.id)),
    [gate.options],
  );
  const selectedChoices = useMemo(() => {
    const raw =
      choiceState.scope === gateScopeKey
        ? choiceState.values.filter((id) => validOptionIds.has(id))
        : [];
    return raw.length > 0 ? raw : defaultChoice ? [defaultChoice] : [];
  }, [choiceState, defaultChoice, gateScopeKey, validOptionIds]);

  const selectedPaperIds = useMemo(
    () =>
      paperState.scope === gateScopeKey
        ? paperState.values
        : gate.selectablePaperIds
          ? [...gate.selectablePaperIds]
          : [],
    [gate.selectablePaperIds, gateScopeKey, paperState],
  );

  function toggleChoice(optionId: string) {
    setErrorMessage(null);
    const next = gate.allowMultiSelect
      ? selectedChoices.includes(optionId)
        ? selectedChoices.filter((id) => id !== optionId)
        : [...selectedChoices, optionId]
      : [optionId];
    setChoiceState({ scope: gateScopeKey, values: next });
  }

  function togglePaper(paperId: string) {
    const next = selectedPaperIds.includes(paperId)
      ? selectedPaperIds.filter((id) => id !== paperId)
      : [...selectedPaperIds, paperId];
    setPaperState({ scope: gateScopeKey, values: next });
  }

  async function handleConfirm() {
    if (submitting || selectedChoices.length === 0) return;
    setSubmitting(true);
    setConflictMessage(null);
    setErrorMessage(null);
    try {
      const key = JSON.stringify([gateScopeKey, selectedChoices, selectedPaperIds]);
      if (lastAttempt.current?.key !== key) {
        lastAttempt.current = { key, requestId: createWorkRequestId() };
      }
      const result = await submitWorkDecision(gate.itemId, {
        gateId: gate.gateId,
        revision: gate.revision,
        planRev: gate.planRev,
        choice: gate.allowMultiSelect
          ? selectedChoices.join(",")
          : selectedChoices[0]!,
        ...(gate.selectablePaperIds
          ? { selectedIds: selectedPaperIds }
          : gate.allowMultiSelect
            ? { selectedIds: selectedChoices }
            : {}),
        requestId: lastAttempt.current.requestId,
      });

      if (result.conflict) {
        lastAttempt.current = null;
        // Explicit 409 handling: notify user and refresh latest gate revision, NEVER silently retry.
        setConflictMessage(
          result.error ||
            t("outdatedGate"),
        );
        await onRefreshRequested();
        return;
      }

      onResolved(result.item, result.gate);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : t("decisionFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className={styles.gateCard}
      aria-label={t("decisionAria", { value: gate.title })}
      data-needs-you-gate={gate.gateId}
      data-gate-revision={gate.revision}
      data-gate-plan-rev={gate.planRev}
    >
      <div className={styles.gateHeader}>
        <span className={styles.gateEyebrow}>
          <ShieldAlert size={13} aria-hidden="true" />
          {t("decisionNeeded")}
        </span>
        <span className={styles.gateRevTag}>
          {t("planVersion")}{gate.planRev} {t("revision")}{gate.revision}
        </span>
      </div>

      <h3 className={styles.gateTitle}>{gate.title}</h3>
      <p className={styles.gateQuestion}>{gate.question}</p>

      {gate.impactSummary && (
        <div className={styles.gateImpact}>
          <strong>{t("impact")}</strong>
          {gate.impactSummary}
        </div>
      )}

      {conflictMessage && (
        <div
          className={styles.conflictBanner}
          role="alert"
          data-gate-conflict-banner="true"
        >
          <AlertTriangle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
          <span>{conflictMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className={styles.conflictBanner} role="alert">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      <div
        className={styles.gateOptions}
        role={gate.allowMultiSelect ? "group" : "radiogroup"}
        aria-label={gate.title}
      >
        {gate.options.map((option) => {
          const checked = selectedChoices.includes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role={gate.allowMultiSelect ? "checkbox" : "radio"}
              aria-checked={checked}
              disabled={submitting}
              data-gate-option={option.id}
              className={`${styles.gateOptionBtn} ${
                option.destructive ? styles.gateOptionDestructive : ""
              }`}
              onClick={() => toggleChoice(option.id)}
            >
              <div className={styles.gateOptionTop}>
                <span className={styles.gateOptionLabel}>{option.label}</span>
                {option.recommended && (
                  <span
                    className={styles.recommendedPill}
                    data-gate-recommended="true"
                  >
                    {t("recommended")}
                  </span>
                )}
              </div>
              {option.description && (
                <span className={styles.gateOptionDesc}>
                  {option.description}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {gate.selectablePaperIds && gate.selectablePaperIds.length > 0 && (
        <div className={styles.wizardField}>
          <span className={styles.wizardFieldTitle}>{t("affectedPapers")}</span>
          <div className={styles.selectableChips}>
            {gate.selectablePaperIds.map((pid) => {
              const active = selectedPaperIds.includes(pid);
              return (
                <button
                  key={pid}
                  type="button"
                  className={styles.selectChip}
                  aria-pressed={active}
                  disabled={submitting}
                  onClick={() => togglePaper(pid)}
                >
                  {pid.slice(0, 12)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className={styles.gateFooter}>
        <button
          type="button"
          className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
          disabled={submitting || selectedChoices.length === 0}
          data-gate-submit-btn="true"
          onClick={() => void handleConfirm()}
        >
          {submitting ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <CheckCircle2 aria-hidden="true" />
          )}
          <span>{submitting ? t("deciding") : t("confirmDecision")}</span>
        </button>
      </div>
    </section>
  );
}
