"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, Compass, RefreshCw, Sparkles, X } from "lucide-react";
import { type Venue } from "@/shared";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";
import { useDesktop } from "../settings/desktop";
import { useSyncJobs } from "../sync/sync-context";
import {
  RecommendProgressCard,
  RecommendStatusNotice,
  VenueCandidateList,
  saveTrackedVenues,
  useVenueRecommend,
} from "./venue-tracker-picker";
import styles from "./recommend.module.css";

export type RecommendProps = {
  venues: Venue[];
  refresh: () => Promise<unknown>;
  onOpenOnboarding?: () => void;
};

export function Recommend(props: RecommendProps) {
  return (
    <LazyScope ns="venues">
      <RecommendBody {...props} />
    </LazyScope>
  );
}

function RecommendBody({ venues, refresh, onOpenOnboarding }: RecommendProps) {
  const t = useT("venues");
  const { data } = useDesktop();
  const { startLatestSync, isSyncingLatest } = useSyncJobs();
  const [topic, setTopic] = useState("");
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(() => venues.length === 0);
  const rec = useVenueRecommend();

  if (!data?.desktop) return null;

  const topicExamples = [
    { label: t("exampleClimate"), topic: t("exampleClimateTopic") },
    { label: t("exampleMacro"), topic: t("exampleMacroTopic") },
    { label: t("exampleImaging"), topic: t("exampleImagingTopic") },
    { label: t("exampleEnergy"), topic: t("exampleEnergyTopic") },
  ];

  const isOpen =
    expanded || venues.length === 0 || rec.busy || rec.rows.length > 0;

  async function apply() {
    if (!rec.checkVenueNames(venues)) return;
    setSaving(true);
    try {
      const result = await saveTrackedVenues(rec.rows, venues);
      if (result.invalidIssn) {
        rec.setStatus({
          tone: "error",
          text: t("invalidIssnNotice", { issn: result.invalidIssn }),
        });
        return;
      }
      rec.setRows([]);
      rec.setStatus({
        tone: "ok",
        text: t("appliedTrackedNotice", { count: result.count }),
      });
    } catch {
      rec.setStatus({
        tone: "error",
        text: t("saveSomeFailedNotice"),
      });
    } finally {
      setSaving(false);
      await refresh();
    }
  }

  const selected = rec.rows.filter((r) => r.enabled).length;

  return (
    <section
      className={styles.card}
      aria-label={t("recommendCardAria")}
      data-venue-recommend="true"
    >
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <strong className={styles.title}>
            <Sparkles aria-hidden="true" />
            {t("recommendTitle")}
          </strong>
          <p className={styles.subtitle}>
            {t("recommendSubtitle")}{" "}
            <Link href="/settings#models">{t("configureModelsLink")}</Link>
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {venues.length > 0 && !rec.busy && rec.rows.length === 0 && (
            <button
              type="button"
              className="secondary"
              aria-expanded={isOpen}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <ChevronDown
                size={14}
                style={{
                  transform: isOpen ? "rotate(180deg)" : undefined,
                  transition: "transform 0.16s ease",
                }}
                aria-hidden="true"
              />
              {isOpen ? t("collapse") : t("expandRecommend")}
            </button>
          )}
          {onOpenOnboarding && (
            <button
              type="button"
              className="secondary"
              onClick={onOpenOnboarding}
            >
              <Compass size={14} aria-hidden="true" />
              {t("quickOnboardingBtn")}
            </button>
          )}
        </div>
      </div>

      {isOpen && (
        <>
          <form
            className={styles.formRow}
            onSubmit={(e) => {
              e.preventDefault();
              void rec.start(topic);
            }}
          >
            <input
              aria-label={t("topicInputAria")}
              data-venue-recommend-topic="true"
              className={styles.topicInput}
              required
              minLength={2}
              maxLength={400}
              placeholder={t("topicInputPlaceholder")}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
            />
            {rec.busy ? (
              <button
                type="button"
                className="secondary"
                onClick={() => rec.cancel()}
              >
                <X size={14} aria-hidden="true" />
                {t("cancel")}
              </button>
            ) : (
              <button type="submit" className="primary" disabled={saving}>
                {t("recommendVerifyBtn")}
              </button>
            )}
          </form>

          {!rec.busy && rec.rows.length === 0 && (
            <div className={styles.exampleChips}>
              <span className={styles.exampleLabel}>
                {t("quickExamplesLabel")}
              </span>
              {topicExamples.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  className={styles.exampleChip}
                  onClick={() => setTopic(ex.topic)}
                >
                  {ex.label}
                </button>
              ))}
            </div>
          )}

          {rec.progress && (rec.busy || rec.rows.length === 0) && (
            <RecommendProgressCard
              progress={rec.progress}
              elapsedMs={rec.liveElapsedMs}
              busy={rec.busy}
              failed={rec.status?.tone === "error"}
            />
          )}

          {rec.status && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-0">
                <RecommendStatusNotice status={rec.status} />
              </div>
              {rec.status.tone === "ok" && (
                <button
                  type="button"
                  className="primary shrink-0"
                  disabled={isSyncingLatest}
                  data-recommend-sync-now="true"
                  onClick={() => void startLatestSync()}
                >
                  <RefreshCw
                    size={13}
                    className={isSyncingLatest ? "animate-spin" : undefined}
                    aria-hidden="true"
                  />
                  {isSyncingLatest
                    ? t("syncingAfterTrackBtn")
                    : t("syncAfterTrackBtn")}
                </button>
              )}
            </div>
          )}

          {rec.rows.length > 0 && (
            <>
              <VenueCandidateList
                rows={rec.rows}
                general={rec.isFallback}
                onPatch={rec.patchRow}
                onBulkSelect={rec.bulkSelect}
                variant="inline"
                verificationMs={rec.progress?.verificationMs}
              />
              <div className={styles.footerRow}>
                <span className={styles.privacyNote}>
                  {!rec.isFallback && t("verifiedDefaultNote")}
                </span>
                <button
                  type="button"
                  className="primary"
                  disabled={!selected || saving}
                  onClick={() => void apply()}
                >
                  {saving
                    ? t("savingBtn")
                    : t("trackSelectedBtn", { count: selected })}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
