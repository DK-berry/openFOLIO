"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Pause, Play, SlidersHorizontal, Tag } from "lucide-react";
import { z } from "zod";
import {
  INTEREST_UPDATED_EVENT,
  interestExplainBatchResponse,
  interestSettingsSchema,
} from "@/shared/interests";
import { request, useResource } from "../api";
import { useToast } from "../ui/feedback";
import { useInterestsT } from "./i18n";
import { RecommendationExplainSlot, SaveReasonSlot } from "../triage/adapters/recommendation-adapter";
import {
  notifyInterestsUpdated,
  syncInterestLearningHint,
} from "./signal-adapter";
import styles from "./interests.module.css";

const settingsReplySchema = z.object({
  ok: z.boolean(),
  settings: interestSettingsSchema,
});

export function useInterestDetails(query: string) {
  const { data, mutate } = useResource(
    `/api/profile/interests/explain?${query}`,
    interestExplainBatchResponse,
  );
  useEffect(() => {
    if (data) syncInterestLearningHint(data.settings.learningPaused, data.settings.learningEpoch);
  }, [data]);

  useEffect(() => {
    const refresh = () => void mutate();
    window.addEventListener(INTEREST_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(INTEREST_UPDATED_EVENT, refresh);
  }, [mutate]);
  return data;
}

export function FeedInterestActions({
  paperId,
  radarItemId,
}: { paperId?: string; radarItemId?: string }) {
  const { t } = useInterestsT();
  const [open, setOpen] = useState(false);
  const subjectId = radarItemId ?? paperId ?? "";
  const data = useInterestDetails(
    `${radarItemId ? "ids" : "paperIds"}=${encodeURIComponent(subjectId)}`,
  );
  const explanation = data?.items[subjectId];
  if (!data || !explanation) return null;
  const reasons = explanation.paperSignals.filter((s) => s.signalKind === "save_reason");
  const facets = [...new Set(reasons.map((s) => s.facet))];
  const concepts = [...new Set(reasons.map((s) => s.conceptLabel).filter(Boolean))];

  return (
    <div className={styles.cardActions}>
      <div className={styles.cardControls}>
        <RecommendationExplainSlot subjectId={subjectId} explanation={explanation} />
        <button
          type="button"
          className={styles.barActionBtn}
          aria-expanded={open}
          data-active={facets.length > 0}
          data-triage-reason-toggle="true"
          onClick={() => setOpen(!open)}
        >
          <Tag aria-hidden="true" />
          {facets.length ? t("triageReasonActiveBtn", { count: facets.length }) : t("triageReasonBtn")}
        </button>
      </div>
      {open && (
        <SaveReasonSlot
          radarItemId={radarItemId}
          paperId={paperId}
          initialFacets={facets}
          initialConcepts={concepts}
          learningPaused={data.settings.learningPaused}
          sourceSurface={radarItemId ? "feed_card" : "library"}
          compact
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function TriageInterestBar() {
  const { t } = useInterestsT();
  const toast = useToast();
  const data = useInterestDetails("ids=");
  const learningPaused = data?.settings.learningPaused ?? false;
  const [busyPause, setBusyPause] = useState(false);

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
      <button
        type="button"
        className={styles.barActionBtn}
        disabled={busyPause || !data}
        data-paused={learningPaused}
        data-triage-pause-learning="true"
        title={learningPaused ? t("triageResumeBtn") : t("triagePauseBtn")}
        onClick={() => void togglePause()}
      >
        {learningPaused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        <span>{learningPaused ? t("triageResumeBtn") : t("triagePauseBtn")}</span>
      </button>
      <Link
        href="/settings?tab=research#interests"
        className={styles.barActionBtn}
        data-triage-manage-interests="true"
        title={t("triageManageBtn")}
      >
        <SlidersHorizontal aria-hidden="true" />
        <span>{t("triageManageBtn")}</span>
      </Link>
    </div>
  );
}
