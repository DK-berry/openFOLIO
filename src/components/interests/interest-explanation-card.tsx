"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronUp,
  EyeOff,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  INTEREST_FACETS,
  interestExplainBatchResponse,
  type InterestExplanation,
  type InterestExplanationReason,
  type InterestFacet,
} from "@/shared/interests";
import { request, useResource } from "../api";
import { Select } from "../ui/select";
import { useToast } from "../ui/feedback";
import { getFacetLabel, getSignalKindLabel, useInterestsT } from "./i18n";
import { notifyInterestsUpdated } from "./signal-adapter";
import styles from "./interests.module.css";

const mutationSchema = z.object({ ok: z.boolean() });

export type InterestExplanationBadgeProps = {
  radarItemId: string;
  explanation?: InterestExplanation;
  defaultExpanded?: boolean;
  onChanged?: () => void;
};

export function InterestExplanationBadge({
  radarItemId,
  explanation: provided,
  defaultExpanded = false,
  onChanged,
}: InterestExplanationBadgeProps) {
  const { locale, t } = useInterestsT();
  const toast = useToast();
  const { mutate } = useSWRConfig();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [targetFacet, setTargetFacet] = useState<InterestFacet>("model");

  const fetched = useResource(
    provided
      ? null
      : `/api/profile/interests/explain?ids=${encodeURIComponent(radarItemId)}`,
    interestExplainBatchResponse,
  );

  const explanation = provided ?? fetched.data?.items[radarItemId];
  if (!explanation) return null;

  const summary =
    locale === "en-US" ? explanation.summaryEn : explanation.summaryZh;
  const tone =
    explanation.delta >= 0.5
      ? "boost"
      : explanation.delta <= -0.5
        ? "mute"
        : "neutral";
  const formattedDelta =
    explanation.delta > 0
      ? `+${explanation.delta.toFixed(1)}`
      : explanation.delta.toFixed(1);
  const hasCrossDiscipline = explanation.reasons.some((r) => r.crossDiscipline);

  async function refreshAll() {
    notifyInterestsUpdated();
    await mutate(
      (key) =>
        typeof key === "string" &&
        (key.startsWith("/api/radar") ||
          key.startsWith("/api/profile/interests")),
    );
    onChanged?.();
  }

  async function handleMute(reason: InterestExplanationReason) {
    if (busyKey) return;
    setBusyKey(reason.interestKey);
    try {
      await request(
        `/api/profile/interests/${encodeURIComponent(reason.interestKey)}`,
        mutationSchema,
        "PATCH",
        { action: "mute" },
      );
      await refreshAll();
      toast(t("explainMutedToast"));
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleWeaken(reason: InterestExplanationReason) {
    if (busyKey) return;
    setBusyKey(reason.interestKey);
    try {
      await request(
        `/api/profile/interests/${encodeURIComponent(reason.interestKey)}`,
        mutationSchema,
        "PATCH",
        { action: "weaken" },
      );
      await refreshAll();
      toast(t("explainCorrectedToast"));
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSwitchFacet(reason: InterestExplanationReason) {
    if (busyKey) return;
    setBusyKey(reason.interestKey);
    try {
      await request(
        `/api/profile/interests/${encodeURIComponent(reason.interestKey)}`,
        mutationSchema,
        "PATCH",
        { facet: targetFacet },
      );
      setSwitchingKey(null);
      await refreshAll();
      toast(t("explainCorrectedToast"));
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRemove(reason: InterestExplanationReason) {
    if (busyKey) return;
    setBusyKey(reason.interestKey);
    try {
      await request(
        `/api/profile/interests/${encodeURIComponent(reason.interestKey)}`,
        mutationSchema,
        "DELETE",
      );
      await refreshAll();
      toast(t("explainRemovedToast"));
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div
      className={styles.explainWrap}
      data-interest-explanation={radarItemId}
      data-interest-mode={explanation.mode}
    >
      <button
        type="button"
        className={styles.explainPill}
        data-tone={tone}
        aria-expanded={expanded}
        data-interest-explain-toggle="true"
        onClick={() => setExpanded((prev) => !prev)}
      >
        <Sparkles className={styles.explainPillIcon} aria-hidden="true" />
        <span className={styles.explainPillText}>{summary}</span>
        {hasCrossDiscipline && (
          <span className={styles.crossBadge}>
            {t("explainCrossDisciplineBadge")}
          </span>
        )}
        {Math.abs(explanation.delta) >= 0.25 && (
          <span
            className={styles.deltaChip}
            data-dir={explanation.delta > 0 ? "up" : "down"}
            data-interest-delta={formattedDelta}
          >
            {formattedDelta}
          </span>
        )}
        {expanded ? (
          <ChevronUp size={13} aria-hidden="true" />
        ) : (
          <ChevronDown size={13} aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div
          className={styles.explainPanel}
          role="region"
          aria-label={t("explainLabel")}
          data-interest-explain-panel="true"
        >
          <div className={styles.explainPanelHeader}>
            <span className={styles.explainPanelTitle}>{t("explainLabel")}</span>
            <Link
              href="/settings?tab=research#interests"
              className={styles.inlineActionBtn}
            >
              <SlidersHorizontal size={11} aria-hidden="true" />
              {t("explainManageLink")}
            </Link>
          </div>

          <p className={styles.explainSummary}>{summary}</p>

          {explanation.reasons.length === 0 ? (
            <p className={styles.reasonEvidence}>{t("explainNoDetails")}</p>
          ) : (
            <div className={styles.reasonList}>
              {explanation.reasons.map((reason) => {
                const label =
                  locale === "en-US" && reason.conceptLabelEn
                    ? reason.conceptLabelEn
                    : reason.conceptLabel || getFacetLabel(reason.facet, t);
                const strengthText =
                  reason.strength === "explicit"
                    ? t("strengthExplicit")
                    : reason.strength === "weak"
                      ? t("strengthWeak")
                      : t("strengthMixed");
                const isSwitching = switchingKey === reason.interestKey;
                const busy = busyKey === reason.interestKey;
                const contribText =
                  reason.contribution > 0
                    ? `+${reason.contribution.toFixed(1)}`
                    : reason.contribution.toFixed(1);

                return (
                  <div
                    key={reason.interestKey}
                    className={styles.reasonItem}
                    data-explain-reason={reason.interestKey}
                  >
                    <div className={styles.reasonItemTop}>
                      <span className={styles.facetBadge}>
                        {getFacetLabel(reason.facet, t)}
                      </span>
                      <span className={styles.reasonConceptTitle}>{label}</span>
                      <span
                        className={styles.strengthBadge}
                        data-strength={reason.strength}
                      >
                        {strengthText}
                      </span>
                      {reason.crossDiscipline && (
                        <span className={styles.crossBadge}>
                          {t("explainCrossDisciplineBadge")}
                        </span>
                      )}
                      <span
                        className={styles.deltaChip}
                        data-dir={reason.contribution >= 0 ? "up" : "down"}
                      >
                        {t("explainDeltaLabel", { delta: contribText })}
                      </span>
                    </div>

                    {reason.matchedTerms.length > 0 && (
                      <p className={styles.reasonEvidence}>
                        {t("explainMatchedTerms", {
                          terms: reason.matchedTerms.join(" · "),
                        })}
                      </p>
                    )}

                    {reason.sourcePapers.length > 0 && (
                      <div className={styles.reasonSources}>
                        <span>{t("explainSourceHeading")}:</span>
                        {reason.sourcePapers.map((src) => (
                          <span key={src.signalId}>
                            · {getSignalKindLabel(src.signalKind, t)}
                            {src.title ? ` · ${src.title}` : ""}
                            {src.page
                              ? ` (${t("explainPageRef", { page: src.page })})`
                              : ""}
                          </span>
                        ))}
                      </div>
                    )}

                    {isSwitching ? (
                      <div className={styles.reasonActions}>
                        <Select
                          size="sm"
                          aria-label={t("explainActionSwitchFacet")}
                          value={targetFacet}
                          onChange={(e) =>
                            setTargetFacet(e.target.value as InterestFacet)
                          }
                        >
                          {INTEREST_FACETS.map((f) => (
                            <option key={f} value={f}>
                              {getFacetLabel(f, t)}
                            </option>
                          ))}
                        </Select>
                        <button
                          type="button"
                          className={`primary ${styles.miniBtn}`}
                          disabled={busy}
                          onClick={() => void handleSwitchFacet(reason)}
                        >
                          {t("centerSaveEditBtn")}
                        </button>
                        <button
                          type="button"
                          className={styles.inlineActionBtn}
                          disabled={busy}
                          onClick={() => setSwitchingKey(null)}
                        >
                          {t("centerCancel")}
                        </button>
                      </div>
                    ) : (
                      <div className={styles.reasonActions}>
                        <button
                          type="button"
                          className={styles.inlineActionBtn}
                          disabled={busy}
                          data-explain-mute={reason.interestKey}
                          onClick={() => void handleMute(reason)}
                        >
                          <EyeOff aria-hidden="true" />
                          {t("explainActionMute")}
                        </button>
                        <button
                          type="button"
                          className={styles.inlineActionBtn}
                          disabled={busy}
                          onClick={() => void handleWeaken(reason)}
                        >
                          {t("explainActionWeaken")}
                        </button>
                        <button
                          type="button"
                          className={styles.inlineActionBtn}
                          disabled={busy}
                          onClick={() => {
                            setTargetFacet(reason.facet);
                            setSwitchingKey(reason.interestKey);
                          }}
                        >
                          {t("explainActionSwitchFacet")}
                        </button>
                        <button
                          type="button"
                          className={`${styles.inlineActionBtn} ${styles.inlineActionDanger}`}
                          disabled={busy}
                          data-explain-remove={reason.interestKey}
                          onClick={() => void handleRemove(reason)}
                        >
                          <Trash2 aria-hidden="true" />
                          {t("explainActionRemove")}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
