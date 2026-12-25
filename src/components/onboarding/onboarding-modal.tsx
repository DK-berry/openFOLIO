"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_ZH,
  OpenFolioMark,
} from "../brand/openfolio-mark";
import { type Venue, venueList } from "@/shared";
import type { Selection } from "@/server/desktop/runtime";
import { useResource } from "../api";
import { useDesktop } from "../settings/desktop";
import {
  DesktopAiPanel,
  type DesktopAiSelectionDraft,
} from "../settings/desktop-ai-panel";
import {
  RecommendProgressCard,
  RecommendStatusNotice,
  TOPIC_EXAMPLES,
  VenueCandidateList,
  saveTrackedVenues,
  useVenueRecommend,
} from "../venues/venue-tracker-picker";
import { useToast } from "../ui/feedback";
import styles from "./onboarding-modal.module.css";

const STEP_LABELS = [
  { num: 1, title: "研究方向" },
  { num: 2, title: "连接大模型" },
  { num: 3, title: "追踪刊会" },
] as const;

export function OnboardingModal({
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
  const toast = useToast();
  const desktopRes = useDesktop();
  const venuesRes = useResource("/api/venues", venueList);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [topic, setTopic] = useState(initialTopic);
  const [savingStep2, setSavingStep2] = useState(false);
  const [savingStep3, setSavingStep3] = useState(false);
  const draftRef = useRef<DesktopAiSelectionDraft | null>(null);
  const rec = useVenueRecommend();

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !desktopRes.data?.desktop) return null;
  const desktop = desktopRes.data;

  async function saveDraftAndRunMatch(useCatalogOnly: boolean) {
    if (!useCatalogOnly && draftRef.current) {
      const draft = draftRef.current;
      let nextSelection: Selection | null = null;
      if (draft.tab === "account") {
        const installed = desktop.accounts.find(
          (a) => a.id === draft.accountMode,
        )?.installed;
        if (installed) {
          nextSelection = {
            mode: draft.accountMode,
            model: draft.accountModel.trim(),
            effort: draft.accountEffort,
          };
        }
      } else if (draft.apiPreset === "ollama") {
        nextSelection = {
          mode: "ollama",
          model: draft.ollamaModel.trim() || "llama3.2",
          effort: "low",
        };
      } else {
        nextSelection = { mode: "api", model: "", effort: "low" };
      }

      if (nextSelection) {
        setSavingStep2(true);
        try {
          await fetch("/api/desktop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "save", selection: nextSelection }),
          });
          await desktopRes.mutate();
        } catch {
          // Proceed with current runtime configuration even if save fails.
        } finally {
          setSavingStep2(false);
        }
      }
    }

    setStep(3);
    void rec.start(topic);
  }

  async function applyTracked() {
    setSavingStep3(true);
    try {
      const existing: Venue[] = venuesRes.data ?? [];
      const result = await saveTrackedVenues(rec.rows, existing);
      if (result.invalidIssn) {
        rec.setStatus({
          tone: "error",
          text: `请检查 ISSN 格式与校验位（${result.invalidIssn}），前 7 位数字，末位为数字或 X。`,
        });
        return;
      }
      await venuesRes.mutate();
      toast(`已开启追踪 ${result.count} 个刊会`);
      onCompleted?.(result.count);
      onClose();
    } catch {
      rec.setStatus({
        tone: "error",
        text: "保存追踪刊会时遇到问题，请检查后重试。",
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
      aria-label="openFOLIO 3 步快速引导"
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
                <span className={styles.brandSlogan}>{OPENFOLIO_SLOGAN_ZH}</span>
              </div>
              <span className={styles.brandBadge}>3 步快速引导</span>
            </div>
            <button
              type="button"
              className="secondary"
              style={{ height: 30, padding: "0 10px", fontSize: 12 }}
              onClick={() => {
                rec.cancel();
                onClose();
              }}
            >
              <X size={13} aria-hidden="true" />
              稍后配置
            </button>
          </div>

          <div className={styles.stepper} aria-label="引导步骤">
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
              <h2 className={styles.stepTitle}>第 1 步：告诉我们你的研究方向</h2>
              <p className={styles.stepSubtitle}>
                我们将结合你选择的模型与 OpenAlex / Crossref 公开索引，为你推荐并并发核验 15–25 个核心追踪刊会。
              </p>
            </div>

            <label className={styles.topicField}>
              <span>研究方向（支持中英文混合）</span>
              <input
                aria-label="引导研究方向"
                className={styles.topicInput}
                placeholder="例如：气候建模 / Climate modeling"
                value={topic}
                maxLength={400}
                onChange={(e) => setTopic(e.target.value)}
              />
            </label>

            <div className={styles.examplesGrid}>
              {TOPIC_EXAMPLES.map((ex) => (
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
                <strong>透明追踪承诺：</strong>
                openFOLIO 仅追踪公开发表的论文标题与摘要目录，绝不自动付费下载 PDF；文库保存在本机；联网检索、云端大模型与云盘备份会按需发送相关内容。
              </span>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className={styles.bodyScroll} data-onboarding-body="true">
            <div className={styles.stepIntro}>
              <h2 className={styles.stepTitle}>第 2 步：连接大模型（可选）</h2>
              <p className={styles.stepSubtitle}>
                可直接使用本机已授权的 Google Antigravity 或 OpenAI 账号，也支持系统钥匙串托管的 API 密钥与本地 Ollama。
              </p>
            </div>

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
              <h2 className={styles.stepTitle}>第 3 步：确认追踪刊会</h2>
              <p className={styles.stepSubtitle}>
                已核验项默认开启；暂未查到 ISSN 的刊会也可直接手动开启追踪或补填 ISSN。
              </p>
            </div>

            {rec.progress && (rec.busy || rec.rows.length === 0) && (
              <RecommendProgressCard
                progress={rec.progress}
                elapsedMs={rec.liveElapsedMs}
                busy={rec.busy}
              />
            )}

            {rec.status && <RecommendStatusNotice status={rec.status} />}

            {rec.rows.length > 0 && (
              <VenueCandidateList
                rows={rec.rows}
                onPatch={rec.patchRow}
                onBulkSelect={rec.bulkSelect}
                variant="modal"
                verificationMs={rec.progress?.verificationMs}
              />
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
                onClick={onClose}
              >
                跳过引导
              </button>
              <button
                type="button"
                className="primary"
                disabled={topic.trim().length < 2}
                data-onboarding-next="1"
                onClick={() => setStep(2)}
              >
                下一步：连接大模型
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
                  上一步
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={savingStep2}
                  onClick={() => void saveDraftAndRunMatch(true)}
                >
                  暂不配置，本地目录匹配
                </button>
              </div>
              <button
                type="button"
                className="primary"
                disabled={savingStep2}
                data-onboarding-next="2"
                onClick={() => void saveDraftAndRunMatch(false)}
              >
                {savingStep2 ? "保存配置中…" : "推荐并并发核验刊会"}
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
                  {rec.busy ? "取消并返回" : "返回调整"}
                </button>
                {!rec.busy && rec.rows.length === 0 && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void rec.start(topic)}
                  >
                    重新推荐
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
                  ? "正在保存…"
                  : `开始追踪选中的 ${selectedCount} 个刊会`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
