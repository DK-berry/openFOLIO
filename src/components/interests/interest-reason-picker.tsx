"use client";

import { useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { useSWRConfig } from "swr";
import {
  INTEREST_FACETS,
  type InterestFacet,
  type InterestSignalInput,
} from "@/shared/interests";
import { useToast } from "../ui/feedback";
import { getFacetLabel, useInterestsT } from "./i18n";
import {
  emitInterestSignal,
  isTemporaryExplorationActive,
} from "./signal-adapter";
import styles from "./interests.module.css";

export type InterestReasonPickerProps = {
  paperId?: string;
  radarItemId?: string;
  initialFacets?: readonly InterestFacet[];
  initialConcepts?: readonly string[];
  learningPaused?: boolean;
  temporarySessionId?: string;
  sourceSurface?: InterestSignalInput["sourceSurface"];
  compact?: boolean;
  onSaved?: (facets: InterestFacet[], concepts: string[]) => void;
  onClose?: () => void;
};

export function InterestReasonPicker({
  paperId,
  radarItemId,
  initialFacets = [],
  initialConcepts = [],
  learningPaused = false,
  temporarySessionId,
  sourceSurface = "triage",
  compact = false,
  onSaved,
  onClose,
}: InterestReasonPickerProps) {
  const { t } = useInterestsT();
  const toast = useToast();
  const { mutate } = useSWRConfig();

  const [selectedFacets, setSelectedFacets] = useState<InterestFacet[]>(() => [
    ...new Set(initialFacets),
  ]);
  const [concepts, setConcepts] = useState<string[]>(() => [
    ...new Set(initialConcepts.filter(Boolean)),
  ]);
  const [draftConcept, setDraftConcept] = useState("");
  const [busy, setBusy] = useState(false);

  const isTemp = Boolean(temporarySessionId) || isTemporaryExplorationActive();
  const disabled = busy || learningPaused || isTemp || (!paperId && !radarItemId);

  function toggleFacet(facet: InterestFacet) {
    setSelectedFacets((prev) =>
      prev.includes(facet) ? prev.filter((f) => f !== facet) : [...prev, facet],
    );
  }

  function addDraftConcept() {
    const cleaned = draftConcept.trim().slice(0, 64);
    if (!cleaned) return;
    if (!concepts.includes(cleaned) && concepts.length < 4) {
      setConcepts((prev) => [...prev, cleaned]);
    }
    setDraftConcept("");
  }

  function removeConcept(index: number) {
    setConcepts((prev) => prev.filter((_, i) => i !== index));
  }

  async function revalidateFeeds() {
    await mutate(
      (key) =>
        typeof key === "string" &&
        (key.startsWith("/api/radar") ||
          key.startsWith("/api/profile/interests")),
    );
  }

  async function save(nextFacets: InterestFacet[], nextConcepts: string[]) {
    if (disabled) return;
    setBusy(true);
    try {
      const mergedConcepts = draftConcept.trim()
        ? [...new Set([...nextConcepts, draftConcept.trim().slice(0, 64)])].slice(0, 4)
        : nextConcepts;
      const receipt = await emitInterestSignal({
        signalKind: "save_reason",
        paperId,
        radarItemId,
        facets: nextFacets,
        concepts: mergedConcepts,
        sourceSurface,
        temporarySessionId,
      });
      if (!receipt || !receipt.recorded) {
        toast(t("reasonFailedToast"), true);
        return;
      }
      setDraftConcept("");
      setConcepts(mergedConcepts);
      await revalidateFeeds();
      toast(
        nextFacets.length === 0 && mergedConcepts.length === 0
          ? t("reasonClearedToast")
          : t("reasonSavedToast"),
      );
      onSaved?.(nextFacets, mergedConcepts);
      if (compact) onClose?.();
    } catch {
      toast(t("reasonFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={styles.pickerRoot}
      data-interest-reason-picker="true"
      data-compact={compact ? "true" : "false"}
    >
      <div className={styles.pickerHeader}>
        <span className={styles.pickerTitle}>{t("reasonPickerTitle")}</span>
        {selectedFacets.length > 0 && (
          <span className={styles.pickerHint}>
            {t("reasonSelectedCount", { count: selectedFacets.length })}
          </span>
        )}
      </div>

      {!compact && <p className={styles.pickerHint}>{t("reasonPickerHint")}</p>}

      {isTemp && (
        <div className={styles.noticeBox} role="status" data-interest-temp-notice="true">
          {t("reasonTempNotice")}
        </div>
      )}

      {!isTemp && learningPaused && (
        <div className={styles.noticeBox} role="status" data-interest-paused-notice="true">
          {t("reasonPausedNotice")}
        </div>
      )}

      <div
        className={styles.facetChipRow}
        role="group"
        aria-label={t("reasonPickerTitle")}
      >
        {INTEREST_FACETS.map((facet) => {
          const active = selectedFacets.includes(facet);
          return (
            <button
              key={facet}
              type="button"
              className={styles.facetToggle}
              aria-pressed={active}
              disabled={disabled}
              data-interest-facet-option={facet}
              onClick={() => toggleFacet(facet)}
            >
              {active && <Check size={12} aria-hidden="true" />}
              <span>{getFacetLabel(facet, t)}</span>
            </button>
          );
        })}
      </div>

      <div className={styles.conceptInputRow}>
        <input
          type="text"
          className={styles.conceptInput}
          maxLength={64}
          disabled={disabled}
          aria-label={t("reasonConceptPlaceholder")}
          placeholder={t("reasonConceptPlaceholder")}
          value={draftConcept}
          data-interest-concept-input="true"
          onChange={(e) => setDraftConcept(e.target.value)}
        />
        <button
          type="button"
          className={`secondary ${styles.miniBtn}`}
          disabled={disabled || !draftConcept.trim() || concepts.length >= 4}
          data-interest-concept-add="true"
          onClick={addDraftConcept}
        >
          <Plus size={12} aria-hidden="true" />
          {t("reasonAddConceptBtn")}
        </button>
      </div>

      {concepts.length > 0 && (
        <div className={styles.conceptChips}>
          {concepts.map((term, idx) => (
            <span key={`${term}-${idx}`} className={styles.conceptTag}>
              <span>{term}</span>
              <button
                type="button"
                className={styles.conceptTagRemove}
                disabled={disabled}
                aria-label={`${t("reasonClearBtn")}: ${term}`}
                onClick={() => removeConcept(idx)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className={styles.pickerFooter}>
        <div className={styles.pickerFooterBtns}>
          <button
            type="button"
            className={`primary ${styles.miniBtn}`}
            disabled={disabled || (selectedFacets.length === 0 && concepts.length === 0 && !draftConcept.trim())}
            data-interest-reason-save="true"
            onClick={() => void save(selectedFacets, concepts)}
          >
            {t("reasonSaveBtn")}
          </button>
          {(initialFacets.length > 0 ||
            initialConcepts.length > 0 ||
            selectedFacets.length > 0 ||
            concepts.length > 0) && (
            <button
              type="button"
              className={`secondary ${styles.miniBtn}`}
              disabled={disabled}
              data-interest-reason-clear="true"
              onClick={() => {
                setSelectedFacets([]);
                setConcepts([]);
                setDraftConcept("");
                void save([], []);
              }}
            >
              {t("reasonClearBtn")}
            </button>
          )}
        </div>
        {onClose && (
          <button
            type="button"
            className={styles.inlineActionBtn}
            onClick={onClose}
          >
            {t("centerCancel")}
          </button>
        )}
      </div>
    </div>
  );
}
