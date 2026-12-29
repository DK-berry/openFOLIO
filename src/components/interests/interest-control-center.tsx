"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  Pencil,
  Pin,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  INTEREST_FACETS,
  INTEREST_UPDATED_EVENT,
  interestFacet,
  interestOverrideAction,
  interestProfileResponse,
  interestRestoreInput,
  interestSettingsSchema,
  type InterestFacet,
  type InterestOverrideAction,
  type InterestProfileEntry,
  type InterestRestoreInput,
} from "@/shared/interests";
import { request, useResource } from "../api";
import { useDesk } from "../desk/provider";
import { LoadError, Loading, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import { getFacetLabel, getSignalKindLabel, useInterestsT } from "./i18n";
import {
  notifyInterestsUpdated,
  syncInterestLearningHint,
} from "./signal-adapter";
import styles from "./interests.module.css";

const settingsReplySchema = z.object({
  ok: z.boolean(),
  settings: interestSettingsSchema,
});

const deleteReplySchema = z.object({
  ok: z.boolean(),
  undo: interestRestoreInput,
});

const clearReplySchema = z.object({
  ok: z.boolean(),
  removedSignals: z.number(),
  removedOverrides: z.number(),
});

const okSchema = z.object({ ok: z.boolean() });

type StrengthFilter = "all" | "explicit" | "weak";
type FacetFilter = "all" | InterestFacet;

export function InterestControlCenter() {
  const { session } = useDesk();
  return <InterestControlCenterBody key={session} />;
}

function InterestControlCenterBody() {
  const { locale, t } = useInterestsT();
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, mutate } = useResource(
    "/api/profile/interests",
    interestProfileResponse,
  );

  const [strengthFilter, setStrengthFilter] = useState<StrengthFilter>("all");
  const [facetFilter, setFacetFilter] = useState<FacetFilter>("all");
  const [adding, setAdding] = useState(false);
  const [newFacet, setNewFacet] = useState<InterestFacet>("model");
  const [newAction, setNewAction] = useState<InterestOverrideAction>("pin");
  const [newConcept, setNewConcept] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editFacet, setEditFacet] = useState<InterestFacet>("model");
  const [editLabel, setEditLabel] = useState("");
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [undoItem, setUndoItem] = useState<{
    undo: InterestRestoreInput;
    label: string;
  } | null>(null);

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

  useEffect(() => {
    if (!undoItem) return;
    const timer = window.setTimeout(() => setUndoItem(null), 6000);
    return () => window.clearTimeout(timer);
  }, [undoItem]);

  const entries = useMemo(() => data?.entries ?? [], [data?.entries]);

  const visibleEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (facetFilter !== "all" && entry.facet !== facetFilter) return false;
      if (strengthFilter === "explicit" && entry.strength === "weak") return false;
      if (strengthFilter === "weak" && entry.strength === "explicit") return false;
      return true;
    });
  }, [entries, facetFilter, strengthFilter]);

  const facetCounts = useMemo(() => {
    const map: Record<FacetFilter, number> = {
      all: entries.length,
      problem: 0,
      model: 0,
      data: 0,
      experiment: 0,
      formula: 0,
      finding: 0,
    };
    for (const item of entries) map[item.facet] += 1;
    return map;
  }, [entries]);

  async function refreshAll() {
    notifyInterestsUpdated();
    await mutate();
    await mutateGlobal(
      (key) =>
        typeof key === "string" &&
        (key.startsWith("/api/radar") ||
          key.startsWith("/api/profile/interests")),
    );
  }

  async function togglePause() {
    if (!data || busy) return;
    setBusy(true);
    try {
      const next = await request(
        "/api/profile/interests/settings",
        settingsReplySchema,
        "PUT",
        { learningPaused: !data.settings.learningPaused },
      );
      syncInterestLearningHint(
        next.settings.learningPaused,
        next.settings.learningEpoch,
      );
      await refreshAll();
      toast(
        next.settings.learningPaused
          ? t("triagePausedToast")
          : t("triageResumedToast"),
      );
    } catch {
      toast(t("triageToggleFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddManual() {
    if (busy) return;
    setBusy(true);
    try {
      await request("/api/profile/interests", okSchema, "POST", {
        facet: newFacet,
        action: newAction,
        ...(newConcept.trim() ? { concept: newConcept.trim() } : {}),
      });
      setNewConcept("");
      setAdding(false);
      await refreshAll();
      toast(t("centerAddedToast"));
    } catch {
      toast(t("centerAddFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handlePatchOverride(
    entry: InterestProfileEntry,
    action: InterestOverrideAction | null,
  ) {
    if (busy) return;
    setBusy(true);
    try {
      await request(
        `/api/profile/interests/${encodeURIComponent(entry.key)}`,
        okSchema,
        "PATCH",
        { action },
      );
      await refreshAll();
      toast(
        action === "mute" ? t("explainMutedToast") : t("explainCorrectedToast"),
      );
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCorrection(entry: InterestProfileEntry) {
    if (busy) return;
    setBusy(true);
    try {
      await request(
        `/api/profile/interests/${encodeURIComponent(entry.key)}`,
        okSchema,
        "PATCH",
        {
          facet: editFacet,
          ...(editLabel.trim() ? { conceptLabel: editLabel.trim() } : {}),
        },
      );
      setEditingKey(null);
      await refreshAll();
      toast(t("explainCorrectedToast"));
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTarget(targetId: string, label: string) {
    if (busy) return;
    setBusy(true);
    try {
      const deleted = await request(
        `/api/profile/interests/${encodeURIComponent(targetId)}`,
        deleteReplySchema,
        "DELETE",
      );
      await refreshAll();
      setUndoItem({ undo: deleted.undo, label });
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo() {
    if (!undoItem || busy) return;
    const current = undoItem;
    setBusy(true);
    try {
      await request(
        "/api/profile/interests/restore",
        okSchema,
        "POST",
        current.undo,
      );
      setUndoItem(null);
      await refreshAll();
      toast(t("centerRestoredToast"));
    } catch {
      setUndoItem(null);
      toast(t("centerRestoreExpiredToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleClear(scope: "weak" | "all") {
    if (busy) return;
    setBusy(true);
    try {
      const res = await request(
        `/api/profile/interests?scope=${scope}`,
        clearReplySchema,
        "DELETE",
      );
      setConfirmClearAll(false);
      await refreshAll();
      toast(
        scope === "weak"
          ? t("centerClearedWeakToast", { count: res.removedSignals })
          : t("centerClearedAllToast"),
      );
    } catch {
      toast(t("explainActionFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  function entryDisplayLabel(entry: InterestProfileEntry) {
    if (locale === "en-US" && entry.conceptLabelEn) return entry.conceptLabelEn;
    if (entry.conceptLabel) return entry.conceptLabel;
    return t("centerPureFacetLabel");
  }

  return (
    <section
      id="interests"
      className={styles.section}
      aria-label={t("centerSectionAria")}
      data-settings-interests="true"
    >
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitleGroup}>
          <h2>
            <Sparkles aria-hidden="true" />
            {t("centerTitle")}
          </h2>
          <p className="muted">{t("centerDesc")}</p>
        </div>

        <div className={styles.headerControls}>
          {data && (
            <label
              className={styles.pausePill}
              data-paused={data.settings.learningPaused ? "true" : "false"}
            >
              <span>{t("centerPauseSwitchLabel")}</span>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-label={t("centerPauseSwitchLabel")}
                aria-checked={data.settings.learningPaused}
                disabled={busy}
                data-interest-pause-switch="true"
                onClick={() => void togglePause()}
              />
            </label>
          )}
          <button
            type="button"
            className="secondary"
            data-interest-add-toggle="true"
            onClick={() => setAdding((prev) => !prev)}
          >
            <Plus size={14} aria-hidden="true" />
            {t("centerAddBtn")}
          </button>
        </div>
      </div>

      <div className={styles.cardShell}>
        {error ? (
          <LoadError retry={() => void mutate()} />
        ) : !data ? (
          <Loading />
        ) : (
          <>
            <div className={styles.statusStrip} data-interest-status-strip="true">
              <span className={styles.statusLead}>
                <span
                  className={styles.statusDot}
                  data-paused={data.settings.learningPaused ? "true" : "false"}
                />
                {data.settings.learningPaused
                  ? t("centerLearningPaused")
                  : t("centerLearningActive")}
              </span>
              <span>
                {t("centerStatSignals", {
                  total: data.summary.totalSignals,
                  explicit: data.summary.explicitSignals,
                  weak: data.summary.weakSignals,
                })}{" "}
                ·{" "}
                {t("centerStatEntries", {
                  active: data.summary.activeEntries,
                  muted: data.summary.mutedEntries,
                })}
              </span>
            </div>

            {data.settings.learningPaused && (
              <div className={styles.noticeBox} role="status">
                {t("centerPauseNote")}
              </div>
            )}

            <p className={styles.privacyNote}>{t("centerPrivacyNote")}</p>

            {adding && (
              <div className={styles.composerBox} data-interest-add-form="true">
                <div className={styles.composerRow}>
                  <Select
                    size="md"
                    aria-label={t("centerAddFacetLabel")}
                    value={newFacet}
                    onChange={(e) => setNewFacet(interestFacet.parse(e.target.value))}
                  >
                    {INTEREST_FACETS.map((facet) => (
                      <option key={facet} value={facet}>
                        {getFacetLabel(facet, t)}
                      </option>
                    ))}
                  </Select>
                  <Select
                    size="md"
                    aria-label={t("centerAddActionLabel")}
                    value={newAction}
                    onChange={(e) =>
                      setNewAction(interestOverrideAction.parse(e.target.value))
                    }
                  >
                    <option value="pin">{t("overridePin")}</option>
                    <option value="boost">{t("overrideBoost")}</option>
                    <option value="mute">{t("overrideMute")}</option>
                  </Select>
                  <input
                    type="text"
                    className={styles.conceptInput}
                    maxLength={80}
                    aria-label={t("centerAddConceptLabel")}
                    placeholder={t("centerAddConceptPlaceholder")}
                    value={newConcept}
                    data-interest-manual-concept="true"
                    onChange={(e) => setNewConcept(e.target.value)}
                  />
                </div>
                <div className={styles.composerActions}>
                  <button
                    type="button"
                    className={`secondary ${styles.miniBtn}`}
                    disabled={busy}
                    onClick={() => {
                      setAdding(false);
                      setNewConcept("");
                    }}
                  >
                    {t("centerCancel")}
                  </button>
                  <button
                    type="button"
                    className={`primary ${styles.miniBtn}`}
                    disabled={busy}
                    data-interest-manual-submit="true"
                    onClick={() => void handleAddManual()}
                  >
                    {t("centerAddSubmit")}
                  </button>
                </div>
              </div>
            )}

            <div className={styles.filterGroup}>
              <div className={styles.filterRow} role="group">
                {(
                  [
                    ["all", t("centerFilterAll")],
                    ["explicit", t("centerFilterExplicit")],
                    ["weak", t("centerFilterWeak")],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={styles.filterChip}
                    aria-pressed={strengthFilter === key}
                    data-interest-strength-filter={key}
                    onClick={() => setStrengthFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className={styles.filterRow} role="group">
                <button
                  type="button"
                  className={styles.filterChip}
                  aria-pressed={facetFilter === "all"}
                  onClick={() => setFacetFilter("all")}
                >
                  <span>{t("centerFilterAll")}</span>
                  <span className={styles.filterCount}>{facetCounts.all}</span>
                </button>
                {INTEREST_FACETS.map((facet) => (
                  <button
                    key={facet}
                    type="button"
                    className={styles.filterChip}
                    aria-pressed={facetFilter === facet}
                    data-interest-facet-filter={facet}
                    onClick={() => setFacetFilter(facet)}
                  >
                    <span>{getFacetLabel(facet, t)}</span>
                    <span className={styles.filterCount}>
                      {facetCounts[facet]}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {visibleEntries.length === 0 ? (
              <p className="muted py-4 text-center">
                {entries.length === 0
                  ? t("centerEmptyAll")
                  : t("centerEmptyFiltered")}
              </p>
            ) : (
              <div className={styles.entryList} data-interest-entry-list="true">
                {visibleEntries.map((entry) => {
                  const isEditing = editingKey === entry.key;
                  const isMuted = entry.overrideAction === "mute";
                  const isPinned = entry.overrideAction === "pin";
                  const displayLabel = entryDisplayLabel(entry);
                  const weightStr =
                    entry.effectiveWeight > 0
                      ? `+${entry.effectiveWeight.toFixed(2)}`
                      : entry.effectiveWeight.toFixed(2);
                  const strengthText =
                    entry.strength === "explicit"
                      ? t("strengthExplicit")
                      : entry.strength === "weak"
                        ? t("strengthWeak")
                        : t("strengthMixed");

                  return (
                    <article
                      key={entry.key}
                      className={styles.entryCard}
                      data-interest-entry={entry.key}
                      data-muted={isMuted ? "true" : "false"}
                    >
                      {isEditing ? (
                        <div className="flex flex-col gap-2">
                          <div className={styles.composerRow}>
                            <Select
                              size="md"
                              aria-label={t("centerAddFacetLabel")}
                              value={editFacet}
                              onChange={(e) =>
                                setEditFacet(interestFacet.parse(e.target.value))
                              }
                            >
                              {INTEREST_FACETS.map((f) => (
                                <option key={f} value={f}>
                                  {getFacetLabel(f, t)}
                                </option>
                              ))}
                            </Select>
                            <input
                              type="text"
                              className={styles.conceptInput}
                              maxLength={80}
                              aria-label={t("centerAddConceptLabel")}
                              value={editLabel}
                              onChange={(e) => setEditLabel(e.target.value)}
                            />
                          </div>
                          <div className={styles.composerActions}>
                            <button
                              type="button"
                              className={`secondary ${styles.miniBtn}`}
                              disabled={busy}
                              onClick={() => setEditingKey(null)}
                            >
                              {t("centerCancel")}
                            </button>
                            <button
                              type="button"
                              className={`primary ${styles.miniBtn}`}
                              disabled={busy}
                              data-interest-edit-save={entry.key}
                              onClick={() => void handleSaveCorrection(entry)}
                            >
                              {t("centerSaveEditBtn")}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className={styles.entryTop}>
                            <div className={styles.entryBadges}>
                              <span className={styles.facetBadge}>
                                {getFacetLabel(entry.facet, t)}
                              </span>
                              <span className={styles.entryTitle}>
                                {displayLabel}
                              </span>
                              <span
                                className={styles.strengthBadge}
                                data-strength={entry.strength}
                              >
                                {strengthText}
                              </span>
                              {entry.overrideAction && (
                                <span
                                  className={styles.overrideBadge}
                                  data-action={entry.overrideAction}
                                >
                                  {entry.overrideAction === "pin"
                                    ? t("overridePin")
                                    : entry.overrideAction === "boost"
                                      ? t("overrideBoost")
                                      : entry.overrideAction === "weaken"
                                        ? t("overrideWeaken")
                                        : t("overrideMute")}
                                </span>
                              )}
                            </div>
                            <span className={styles.entryWeight}>
                              {t("centerWeightLabel", { weight: weightStr })}
                            </span>
                          </div>

                          <div className={styles.entryFooter}>
                            {entry.sources.length > 0 && (
                              <details className={styles.sourcesDetails}>
                                <summary data-interest-sources-toggle={entry.key}>
                                  <ChevronRight
                                    size={12}
                                    className={styles.sourcesChevron}
                                    aria-hidden="true"
                                  />
                                  {t("centerSourcesToggle", {
                                    count: entry.sources.length,
                                  })}
                                </summary>
                                <ul className={styles.sourceList}>
                                  {entry.sources.map((src) => (
                                    <li
                                      key={src.signalId}
                                      className={styles.sourceRow}
                                      data-interest-source-row={src.signalId}
                                    >
                                      <div className={styles.sourceMain}>
                                        <span className={styles.sourcePaperTitle}>
                                          {src.subjectTitle ||
                                            getSignalKindLabel(src.signalKind, t)}
                                        </span>
                                        <span className={styles.sourceMeta}>
                                          {getSignalKindLabel(src.signalKind, t)} ·{" "}
                                          {src.strength === "explicit"
                                            ? t("strengthExplicit")
                                            : t("strengthWeak")}
                                          {src.page
                                            ? ` · ${t("explainPageRef", { page: src.page })}`
                                            : ""}
                                          {src.eventCount > 1
                                            ? ` · ${t("centerRepeatLabel", { count: src.eventCount })}`
                                            : ""}{" "}
                                          ·{" "}
                                          {t("centerDecayLabel", {
                                            percent: Math.round(
                                              src.decayFactor * 100,
                                            ),
                                          })}
                                        </span>
                                      </div>
                                      <button
                                        type="button"
                                        className={`${styles.inlineActionBtn} ${styles.inlineActionDanger}`}
                                        disabled={busy}
                                        aria-label={t("centerRemoveSignalAria")}
                                        data-interest-remove-signal={src.signalId}
                                        onClick={() =>
                                          void handleDeleteTarget(
                                            src.signalId,
                                            src.subjectTitle || displayLabel,
                                          )
                                        }
                                      >
                                        <Trash2 aria-hidden="true" />
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}

                            <div className={styles.entryActions}>
                              <button
                                type="button"
                                className={styles.inlineActionBtn}
                                disabled={busy}
                                data-interest-pin-btn={entry.key}
                                onClick={() =>
                                  void handlePatchOverride(
                                    entry,
                                    isPinned ? null : "pin",
                                  )
                                }
                              >
                                <Pin aria-hidden="true" />
                                {isPinned
                                  ? t("centerUnpinBtn")
                                  : t("centerPinBtn")}
                              </button>
                              <button
                                type="button"
                                className={styles.inlineActionBtn}
                                disabled={busy}
                                data-interest-mute-btn={entry.key}
                                onClick={() =>
                                  void handlePatchOverride(
                                    entry,
                                    isMuted ? null : "mute",
                                  )
                                }
                              >
                                {isMuted ? (
                                  <Eye aria-hidden="true" />
                                ) : (
                                  <EyeOff aria-hidden="true" />
                                )}
                                {isMuted
                                  ? t("centerUnmuteBtn")
                                  : t("centerMuteBtn")}
                              </button>
                              <button
                                type="button"
                                className={styles.inlineActionBtn}
                                disabled={busy}
                                data-interest-edit-btn={entry.key}
                                onClick={() => {
                                  setEditingKey(entry.key);
                                  setEditFacet(entry.facet);
                                  setEditLabel(entry.conceptLabel);
                                }}
                              >
                                <Pencil aria-hidden="true" />
                                {t("centerEditBtn")}
                              </button>
                              <button
                                type="button"
                                className={`${styles.inlineActionBtn} ${styles.inlineActionDanger}`}
                                disabled={busy}
                                data-interest-remove-btn={entry.key}
                                onClick={() =>
                                  void handleDeleteTarget(
                                    entry.key,
                                    displayLabel,
                                  )
                                }
                              >
                                <Trash2 aria-hidden="true" />
                                {t("centerRemoveBtn")}
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            <div className={styles.footerBar}>
              <button
                type="button"
                className={styles.inlineActionBtn}
                disabled={busy || data.summary.weakSignals === 0}
                data-interest-clear-weak="true"
                onClick={() => void handleClear("weak")}
              >
                {t("centerClearWeakBtn")}
              </button>
              {confirmClearAll ? (
                <div className={styles.pickerFooterBtns}>
                  <button
                    type="button"
                    className={styles.inlineActionBtn}
                    disabled={busy}
                    onClick={() => setConfirmClearAll(false)}
                  >
                    {t("centerCancel")}
                  </button>
                  <button
                    type="button"
                    className={`${styles.inlineActionBtn} ${styles.inlineActionDanger}`}
                    disabled={busy}
                    data-interest-confirm-clear-all="true"
                    onClick={() => void handleClear("all")}
                  >
                    {t("centerConfirmClearAll")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className={`${styles.inlineActionBtn} ${styles.inlineActionDanger}`}
                  disabled={busy || entries.length === 0}
                  data-interest-clear-all="true"
                  onClick={() => setConfirmClearAll(true)}
                >
                  {t("centerClearAllBtn")}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {undoItem && (
        <div role="status" className="toast-region">
          <div className={`toast ${styles.undoToast}`}>
            <CheckCircle2 aria-hidden="true" />
            <span>
              {t("centerUndoMessage", {
                label: undoItem.label.slice(0, 28),
              })}
            </span>
            <button
              type="button"
              className={styles.undoBtn}
              disabled={busy}
              data-interest-undo-btn="true"
              onClick={() => void handleUndo()}
            >
              {t("centerUndoBtn")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function DirectionsInterestBanner() {
  const { t } = useInterestsT();
  return (
    <div className={styles.directionsBanner} data-directions-interest-banner="true">
      <span>{t("centerDirectionsBannerText")}</span>
      <Link
        href="/settings?tab=research#interests"
        className={styles.barActionBtn}
      >
        <SlidersHorizontal aria-hidden="true" />
        {t("centerDirectionsBannerLink")}
      </Link>
    </div>
  );
}
