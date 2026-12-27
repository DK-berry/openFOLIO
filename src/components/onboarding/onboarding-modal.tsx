"use client";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_ZH,
  OPENFOLIO_SLOGAN_EN,
  OpenFolioMark,
} from "../brand/openfolio-mark";
import { type Venue, venueList } from "@/shared";
import type { Selection } from "@/server/desktop/runtime";
import { libraryFetch, request, useResource } from "../api";
import { stewardModelsResponse } from "../steward/chat-contract";
import { useDesktop } from "../settings/desktop";
import {
  DesktopAiPanel,
  type DesktopAiSelectionDraft,
} from "../settings/desktop-ai-panel";
import {
  RecommendProgressCard,
  RecommendStatusNotice,
  VenueCandidateList,
  saveTrackedVenues,
  useVenueRecommend,
} from "../venues/venue-tracker-picker";
import { useToast } from "../ui/feedback";
import styles from "./onboarding-modal.module.css";

export function OnboardingModal(
  props: React.ComponentProps<typeof OnboardingModalBody>,
) {
  return (
    <LazyScope ns="onboarding">
      <OnboardingModalBody {...props} />
    </LazyScope>
  );
}

function OnboardingModalBody({
  open,
  onClose,
  onCompleted,
  initialTopic = "",
}: {
  open: boolean;
  onClose: () => void;
  onCompleted?: (trackedCount: number) => void;
  initialTopic?: string;
}) {
  const t = useT("onboarding");
  const { locale } = useLocale();
  const topicExamples = [
    { label: t("climate"), topic: t("climateTopic") },
    { label: t("economics"), topic: t("economicsTopic") },
    { label: t("imaging"), topic: t("imagingTopic") },
    { label: t("energy"), topic: t("energyTopic") },
  ];
  const STEP_LABELS = [
    { num: 1, title: t("interests") },
    { num: 2, title: t("model") },
    { num: 3, title: t("track") },
  ] as const;

  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();
  const desktopRes = useDesktop();
  const venuesRes = useResource("/api/venues", venueList);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [topic, setTopic] = useState(initialTopic);
  const [savingStep2, setSavingStep2] = useState(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [savingStep3, setSavingStep3] = useState(false);
  const [replaceStarterVenues, setReplaceStarterVenues] = useState(true);
  const draftRef = useRef<DesktopAiSelectionDraft | null>(null);
  const rec = useVenueRecommend();

  const isColdStart = desktopRes.data?.onboardingCompleted === false;

  const markOnboardingDone = useCallback(async () => {
    try {
      await libraryFetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ onboardingCompleted: true }),
      });
      await Promise.all([mutateGlobal("/api/profile"), desktopRes.mutate()]);
    } catch {
      // Non-fatal: modal still closes cleanly.
    }
  }, [desktopRes, mutateGlobal]);

  const dismissOnboarding = useCallback(() => {
    rec.cancel();
    if (isColdStart) {
      void markOnboardingDone();
    }
    onClose();
  }, [isColdStart, markOnboardingDone, onClose, rec]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        dismissOnboarding();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, dismissOnboarding]);

  if (!open || !desktopRes.data?.desktop) return null;
  const desktop = desktopRes.data;

  async function saveDraftAndRunMatch(useCatalogOnly: boolean) {
    setStep2Error(null);
    if (!useCatalogOnly && draftRef.current) {
      const draft = draftRef.current;
      setSavingStep2(true);
      try {
        if (draft.tab === "account") {
          const installed = desktop.accounts.find(
            (a) => a.id === draft.accountMode,
          )?.installed;
          if (installed) {
            const nextSelection: Selection = {
              mode: draft.accountMode,
              model: draft.accountModel.trim(),
              effort: draft.accountEffort,
            };
            const res = await libraryFetch("/api/desktop", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "save",
                selection: nextSelection,
              }),
            });
            if (!res.ok) throw new Error(t("accountFailed"));
            await Promise.all([
              desktopRes.mutate(),
              mutateGlobal("/api/models/routing"),
              mutateGlobal("/api/models"),
            ]);
          }
        } else if (draft.apiPreset === "ollama") {
          const nextSelection: Selection = {
            mode: "ollama",
            model: draft.ollamaModel.trim() || "llama3.2",
            effort: "low",
          };
          const res = await libraryFetch("/api/desktop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "save", selection: nextSelection }),
          });
          if (!res.ok) throw new Error(t("ollamaFailed"));
          await Promise.all([
            desktopRes.mutate(),
            mutateGlobal("/api/models/routing"),
            mutateGlobal("/api/models"),
          ]);
        } else {
          // API mode: commit credentials + active chat/reader models BEFORE switching desktop selection
          if (draft.apiKey.trim() || draft.apiDirty) {
            const updated = await request(
              "/api/models",
              stewardModelsResponse,
              "PUT",
              {
                providerUpdate: {
                  id: draft.apiPreset,
                  ...(draft.apiKey.trim()
                    ? { apiKey: draft.apiKey.trim() }
                    : {}),
                  ...(draft.apiBaseUrl.trim()
                    ? { baseUrl: draft.apiBaseUrl.trim() }
                    : {}),
                  ...(draft.apiModel.trim()
                    ? { model: draft.apiModel.trim() }
                    : {}),
                },
                activeChatProvider: draft.apiPreset,
                activeChatModel: draft.apiModel.trim() || undefined,
                activeReaderProvider: draft.apiPreset,
                activeReaderModel: draft.apiModel.trim() || undefined,
              },
            );
            if (updated.plaintextDevWarning) {
              toast(t("dev"));
            }
          }
          if (draft.apiKey.trim() || draft.apiHasKey || draft.apiDirty) {
            const nextSelection: Selection = {
              mode: "api",
              model: "",
              effort: "low",
            };
            const res = await libraryFetch("/api/desktop", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "save",
                selection: nextSelection,
              }),
            });
            if (!res.ok) throw new Error(t("apiFailed"));
          }
          await Promise.all([
            mutateGlobal("/api/models"),
            mutateGlobal("/api/models/routing"),
            desktopRes.mutate(),
          ]);
        }
      } catch (error) {
        setStep2Error(
          error instanceof Error ? error.message : t("modelFailed"),
        );
        setSavingStep2(false);
        return;
      } finally {
        setSavingStep2(false);
      }
    }

    setStep(3);
    void rec.start(topic);
  }

  async function applyTracked() {
    setSavingStep3(true);
    try {
      const existing: Venue[] = venuesRes.data ?? [];
      const shouldReplace =
        isColdStart && replaceStarterVenues && selectedCount > 0;
      const result = await saveTrackedVenues(rec.rows, existing, {
        replaceStarterVenues: shouldReplace,
      });
      if (result.invalidIssn) {
        rec.setStatus({
          tone: "error",
          text: t("issn", { value: result.invalidIssn }),
        });
        return;
      }
      await markOnboardingDone();
      await venuesRes.mutate();
      toast(t("tracked", { total: result.count }));
      onCompleted?.(result.count);
      onClose();
    } catch {
      rec.setStatus({
        tone: "error",
        text: t("trackFailed"),
      });
    } finally {
      setSavingStep3(false);
    }
  }

  const selectedCount = rec.rows.filter((r) => r.enabled).length;

  return (
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label={t("label")}
      data-onboarding-modal="true"
      data-onboarding-step={step}
    >
      <div className={styles.modal}>
        {/* Fixed Header & Step Indicator */}
        <div className={styles.header} data-onboarding-header="true">
          <div className={styles.headerTop}>
            <div className={styles.brandRow}>
              <OpenFolioMark size={22} />
              <div className={styles.brandIdentity}>
                <span className={styles.brandName}>{OPENFOLIO_BRAND_NAME}</span>
                <span className={styles.brandSlogan}>
                  {locale === "en-US"
                    ? OPENFOLIO_SLOGAN_EN
                    : OPENFOLIO_SLOGAN_ZH}
                </span>
              </div>
              <span className={styles.brandBadge}>{t("title")}</span>
            </div>
            <button
              type="button"
              className="secondary"
              style={{ height: 30, padding: "0 10px", fontSize: 12 }}
              onClick={dismissOnboarding}
            >
              <X size={13} aria-hidden="true" />
              {t("later")}
            </button>
          </div>

          <div className={styles.stepper} aria-label={t("steps")}>
            {STEP_LABELS.map((item) => {
              const state =
                step === item.num
                  ? "active"
                  : step > item.num
                    ? "done"
                    : "pending";
              return (
                <div
                  key={item.num}
                  className={styles.stepPill}
                  data-state={state}
                >
                  <span className={styles.stepNum} aria-hidden="true">
                    {state === "done" ? <Check size={12} /> : item.num}
                  </span>
                  <span>{item.title}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Middle Content Area */}
        {step === 1 && (
          <div className={styles.bodyScroll} data-onboarding-body="true">
            <div className={styles.stepIntro}>
              <h2 className={styles.stepTitle}>{t("stepOne")}</h2>
              <p className={styles.stepSubtitle}>{t("intro")}</p>
            </div>

            <label className={styles.topicField}>
              <span>{t("areas")}</span>
              <input
                aria-label={t("areaField")}
                className={styles.topicInput}
                placeholder={t("placeholder")}
                value={topic}
                maxLength={400}
                onChange={(e) => setTopic(e.target.value)}
              />
            </label>

            <div className={styles.examplesGrid}>
              {topicExamples.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  className={styles.exampleCard}
                  onClick={() => setTopic(ex.topic)}
                >
                  <span className={styles.exampleCardTitle}>{ex.label}</span>
                  <span className={styles.exampleCardSub}>{ex.topic}</span>
                </button>
              ))}
            </div>

            <div className={styles.privacyCard}>
              <ShieldCheck aria-hidden="true" />
              <span>
                <strong>{t("privacy")}</strong>
                {t("policy")}
              </span>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className={styles.bodyScroll} data-onboarding-body="true">
            <div className={styles.stepIntro}>
              <h2 className={styles.stepTitle}>{t("stepTwo")}</h2>
              <p className={styles.stepSubtitle}>{t("models")}</p>
            </div>

            {step2Error && (
              <div
                className={styles.stepErrorBanner}
                role="alert"
                data-onboarding-step2-error="true"
              >
                <CircleAlert size={15} aria-hidden="true" />
                <span>{step2Error}</span>
              </div>
            )}

            <DesktopAiPanel
              desktop={desktop}
              mutateDesktop={() => desktopRes.mutate()}
              variant="onboarding"
              onDraftChange={(d) => {
                draftRef.current = d;
              }}
            />
          </div>
        )}

        {step === 3 && (
          <div className={styles.bodyStep3} data-onboarding-body="true">
            <div className={styles.stepIntro}>
              <h2 className={styles.stepTitle}>{t("stepThree")}</h2>
              <p className={styles.stepSubtitle}>{t("verified")}</p>
            </div>

            {rec.progress && (rec.busy || rec.rows.length === 0) && (
              <RecommendProgressCard
                progress={rec.progress}
                elapsedMs={rec.liveElapsedMs}
                busy={rec.busy}
                failed={rec.status?.tone === "error"}
              />
            )}

            {rec.status && <RecommendStatusNotice status={rec.status} />}

            {rec.rows.length > 0 && (
              <>
                <VenueCandidateList
                  rows={rec.rows}
                  onPatch={rec.patchRow}
                  onBulkSelect={rec.bulkSelect}
                  variant="modal"
                  verificationMs={rec.progress?.verificationMs}
                />
                {isColdStart && (
                  <label
                    className={styles.replaceStarterOption}
                    data-replace-starter-wrap="true"
                  >
                    <input
                      type="checkbox"
                      checked={replaceStarterVenues}
                      data-replace-starter-venues="true"
                      onChange={(e) =>
                        setReplaceStarterVenues(e.target.checked)
                      }
                    />
                    <span>{t("only")}</span>
                  </label>
                )}
              </>
            )}
          </div>
        )}

        {/* Fixed Bottom Action Bar */}
        <div className={styles.footer} data-onboarding-footer="true">
          {step === 1 && (
            <>
              <button
                type="button"
                className="secondary"
                onClick={dismissOnboarding}
              >
                {t("skip")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={topic.trim().length < 2}
                data-onboarding-next="1"
                onClick={() => setStep(2)}
              >
                {t("next")}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            </>
          )}

          {step === 2 && (
            <>
              <div className={styles.footerGroup}>
                <button
                  type="button"
                  className="secondary"
                  disabled={savingStep2}
                  onClick={() => setStep(1)}
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                  {t("previous")}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={savingStep2}
                  onClick={() => void saveDraftAndRunMatch(true)}
                >
                  {t("local")}
                </button>
              </div>
              <button
                type="button"
                className="primary"
                disabled={savingStep2}
                data-onboarding-next="2"
                onClick={() => void saveDraftAndRunMatch(false)}
              >
                {savingStep2 ? t("saving") : t("recommend")}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            </>
          )}

          {step === 3 && (
            <>
              <div className={styles.footerGroup}>
                <button
                  type="button"
                  className="secondary"
                  disabled={savingStep3}
                  onClick={() => {
                    rec.cancel();
                    setStep(2);
                  }}
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                  {rec.busy ? t("cancel") : t("back")}
                </button>
                {!rec.busy && rec.rows.length === 0 && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void rec.start(topic)}
                  >
                    {t("again")}
                  </button>
                )}
              </div>
              <button
                type="button"
                className="primary"
                disabled={rec.busy || savingStep3 || selectedCount === 0}
                data-onboarding-finish="true"
                onClick={() => void applyTracked()}
              >
                {savingStep3
                  ? t("progress")
                  : t("start", { total: selectedCount })}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
