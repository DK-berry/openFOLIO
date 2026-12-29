"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Pause, Play, SlidersHorizontal, Tag } from "lucide-react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  INTEREST_UPDATED_EVENT,
  interestExplainBatchResponse,
  interestSettingsSchema,
  type InterestFacet,
} from "@/shared/interests";
import { request, useResource } from "../api";
import { useToast } from "../ui/feedback";
import { useInterestsT } from "./i18n";
import { InterestExplanationBadge } from "./interest-explanation-card";
import { InterestReasonPicker } from "./interest-reason-picker";
import {
  notifyInterestsUpdated,
  syncInterestLearningHint,
} from "./signal-adapter";
import styles from "./interests.module.css";

const settingsReplySchema = z.object({
  ok: z.boolean(),
  settings: interestSettingsSchema,
});

function detectActiveTriageItemId(): string | null {
  if (typeof document === "undefined") return null;
  const activeSlide = document.querySelector<HTMLElement>(
    '[data-active-slide="true"][data-paper-id]',
  );
  if (activeSlide?.dataset.paperId) return activeSlide.dataset.paperId;
  const activeQueue = document.querySelector<HTMLElement>(
    '[data-queue-id][aria-current="true"]',
  );
  if (activeQueue?.dataset.queueId) return activeQueue.dataset.queueId;
  const firstQueue = document.querySelector<HTMLElement>("[data-queue-id]");
  return firstQueue?.dataset.queueId ?? null;
}

/**
 * Compact explainable interest & save-reason rail mounted in `/triage` `topSlot`.
 * Works seamlessly in both swipe and list views without modifying swipe-feed.tsx
 * or globals.css.
 */
export function TriageInterestBar() {
  const { t } = useInterestsT();
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();

  const [activeRadarId, setActiveRadarId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busyPause, setBusyPause] = useState(false);

  const syncActiveId = useCallback(() => {
    const next = detectActiveTriageItemId();
    setActiveRadarId((prev) => (prev === next ? prev : next));
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(syncActiveId);
    const observer = new MutationObserver(() => syncActiveId());
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-active-slide", "aria-current", "data-paper-id"],
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [syncActiveId]);

  const explainUrl = activeRadarId
    ? `/api/profile/interests/explain?ids=${encodeURIComponent(activeRadarId)}`
    : "/api/profile/interests/explain?ids=";
  const { data, mutate } = useResource(explainUrl, interestExplainBatchResponse);

  useEffect(() => {
    if (!data) return;
    syncInterestLearningHint(
      data.settings.learningPaused,
      data.settings.learningEpoch,
    );
  }, [data]);

  useEffect(() => {
    const refresh = () => void mutate();
    window.addEventListener(INTEREST_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(INTEREST_UPDATED_EVENT, refresh);
  }, [mutate]);

  const refreshRadarAndExplain = useCallback(() => {
    void mutate();
    void mutateGlobal(
      (key) => typeof key === "string" && key.startsWith("/api/radar"),
    );
  }, [mutate, mutateGlobal]);

  const explanation = activeRadarId ? data?.items[activeRadarId] : undefined;
  const learningPaused = data?.settings.learningPaused ?? false;

  const existingReasons = useMemo(() => {
    const signals = (explanation?.paperSignals ?? []).filter(
      (s) => s.signalKind === "save_reason",
    );
    const facets: InterestFacet[] = [...new Set(signals.map((s) => s.facet))];
    const concepts = [
      ...new Set(signals.map((s) => s.conceptLabel).filter(Boolean)),
    ];
    return { facets, concepts };
  }, [explanation]);

  async function togglePause() {
    if (busyPause || !data) return;
    setBusyPause(true);
    try {
      const next = await request(
        "/api/profile/interests/settings",
        settingsReplySchema,
        "PUT",
        { learningPaused: !learningPaused },
      );
      syncInterestLearningHint(
        next.settings.learningPaused,
        next.settings.learningEpoch,
      );
      notifyInterestsUpdated();
      await mutate();
      await mutateGlobal(
        (key) => typeof key === "string" && key.startsWith("/api/radar"),
      );
      toast(
        next.settings.learningPaused
          ? t("triagePausedToast")
          : t("triageResumedToast"),
      );
    } catch {
      toast(t("triageToggleFailedToast"), true);
    } finally {
      setBusyPause(false);
    }
  }

  return (
    <div
      className={styles.triageBar}
      role="region"
      aria-label={t("triageBarAria")}
      data-triage-interest-bar="true"
      data-learning-paused={learningPaused ? "true" : "false"}
    >
      <div className={styles.triageBarRow}>
        <div className={styles.triageBarLeft}>
          {activeRadarId && explanation ? (
            <InterestExplanationBadge
              key={activeRadarId}
              radarItemId={activeRadarId}
              explanation={explanation}
              onChanged={refreshRadarAndExplain}
            />
          ) : learningPaused ? (
            <span className={styles.pausedNoticeChip}>
              {t("triagePausedBanner")}
            </span>
          ) : null}
        </div>

        <div className={styles.triageBarRight}>
          {activeRadarId && (
            <button
              type="button"
              className={styles.barActionBtn}
              aria-expanded={pickerOpen}
              data-active={existingReasons.facets.length > 0 ? "true" : "false"}
              data-triage-reason-toggle="true"
              onClick={() => setPickerOpen((prev) => !prev)}
            >
              <Tag aria-hidden="true" />
              {existingReasons.facets.length > 0
                ? t("triageReasonActiveBtn", {
                    count: existingReasons.facets.length,
                  })
                : t("triageReasonBtn")}
            </button>
          )}

          <button
            type="button"
            className={styles.barActionBtn}
            disabled={busyPause || !data}
            data-paused={learningPaused ? "true" : "false"}
            data-triage-pause-learning="true"
            onClick={() => void togglePause()}
          >
            {learningPaused ? (
              <Play aria-hidden="true" />
            ) : (
              <Pause aria-hidden="true" />
            )}
            {learningPaused ? t("triageResumeBtn") : t("triagePauseBtn")}
          </button>

          <Link
            href="/settings?tab=research#interests"
            className={styles.barActionBtn}
            data-triage-manage-interests="true"
          >
            <SlidersHorizontal aria-hidden="true" />
            {t("triageManageBtn")}
          </Link>
        </div>
      </div>

      {pickerOpen && activeRadarId && (
        <div className={styles.triagePickerDrawer}>
          <InterestReasonPicker
            key={`${activeRadarId}:${existingReasons.facets.join(",")}:${existingReasons.concepts.join(",")}`}
            radarItemId={activeRadarId}
            paperId={explanation?.paperId ?? undefined}
            initialFacets={existingReasons.facets}
            initialConcepts={existingReasons.concepts}
            learningPaused={learningPaused}
            sourceSurface="triage"
            compact
            onSaved={refreshRadarAndExplain}
            onClose={() => setPickerOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
