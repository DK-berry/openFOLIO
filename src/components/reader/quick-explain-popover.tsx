"use client";

import { useEffect, useState } from "react";
import { MessageCircle, NotebookPen, Sparkles, X } from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type {
  QuickExplainRequestV1,
  QuickExplainResponseV1,
} from "@/shared/reader-companion-v1";
import type { PopoverPlacement } from "./selection-popover";
import { fetchQuickExplain } from "./companion-api";
import { AgentCurveLoader, StreamingProse } from "../ui-craft";
import craftTactile from "../ui-craft/craft-tactile.module.css";
import styles from "./companion.module.css";

const MODE_CHOICES: Array<{
  id: NonNullable<QuickExplainRequestV1["mode"]>;
  labelKey:
    | "quickModeAuto"
    | "quickModeTerm"
    | "quickModeFormula"
    | "quickModeTranslate";
}> = [
  { id: "auto", labelKey: "quickModeAuto" },
  { id: "term", labelKey: "quickModeTerm" },
  { id: "formula", labelKey: "quickModeFormula" },
  { id: "translate", labelKey: "quickModeTranslate" },
];

const RESULT_MODE_KEYS: Record<
  QuickExplainResponseV1["mode"],
  | "quickModeTermFull"
  | "quickModeFormulaFull"
  | "quickModeTranslateFull"
  | "quickModePassageFull"
> = {
  term: "quickModeTermFull",
  formula: "quickModeFormulaFull",
  translate: "quickModeTranslateFull",
  passage: "quickModePassageFull",
};

export type QuickExplainPopoverProps = {
  paperId: string;
  page: number;
  selectedText: string;
  surroundingContext?: string;
  placement: PopoverPlacement;
  initialResult?: QuickExplainResponseV1 | null;
  onSaveToNote: (result: QuickExplainResponseV1) => Promise<void> | void;
  onAskSteward: (result: QuickExplainResponseV1) => void;
  onClose: () => void;
};

export function QuickExplainPopover({
  paperId,
  page,
  selectedText,
  surroundingContext,
  placement,
  initialResult,
  onSaveToNote,
  onAskSteward,
  onClose,
}: QuickExplainPopoverProps) {
  const t = useT("reader");
  const { locale } = useLocale();
  const [mode, setMode] =
    useState<NonNullable<QuickExplainRequestV1["mode"]>>("auto");
  const requestKey = `${paperId}:${page}:${mode}:${locale}:${selectedText}`;
  const [fetched, setFetched] = useState<{
    key: string;
    data: QuickExplainResponseV1;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const useInitial = Boolean(initialResult && mode === "auto");

  useEffect(() => {
    if (useInitial) return;
    const controller = new AbortController();
    void fetchQuickExplain(
      {
        paperId,
        page,
        selectedText,
        surroundingContext,
        mode,
      },
      controller.signal,
      locale,
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setFetched({ key: requestKey, data });
        }
      })
      .catch(() => {
        // Handled by offline fallback inside fetchQuickExplain
      });
    return () => controller.abort();
  }, [locale, mode, page, paperId, requestKey, selectedText, surroundingContext, useInitial]);

  const result = useInitial
    ? initialResult ?? null
    : fetched?.key === requestKey
      ? fetched.data
      : null;
  const loading = !useInitial && fetched?.key !== requestKey;

  async function handleSave() {
    if (!result || saving) return;
    setSaving(true);
    try {
      await onSaveToNote(result);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      data-selection-popover="quick-explain"
      data-quick-explain-card="true"
      role="dialog"
      aria-label={t("quickExplainTitle")}
      className={`${styles.quickExplainCard} ${
        placement.above ? styles.quickExplainAbove : ""
      }`}
      style={{
        left: `${placement.leftPx}px`,
        top: `${placement.topPx}px`,
        maxHeight: placement.maxHeightPx,
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className={styles.quickExplainHead}>
        <span className={styles.modeTag}>
          <Sparkles size={11} aria-hidden="true" />
          {result ? t(RESULT_MODE_KEYS[result.mode]) : t("quickExplainTitle")}
        </span>
        {result?.offlineFallback && (
          <span className={styles.offlinePill} data-quick-explain-offline="true">
            {t("quickExplainOfflineBadge")}
          </span>
        )}
        <button
          type="button"
          className={styles.iconCloseBtn}
          aria-label={t("closeQuickExplainAria")}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </div>

      <div
        className={styles.quickExplainModes}
        role="group"
        aria-label={t("quickExplainModeAria")}
      >
        {MODE_CHOICES.map((choice) => (
          <button
            key={choice.id}
            type="button"
            className={styles.modeChip}
            aria-pressed={mode === choice.id}
            onClick={() => setMode(choice.id)}
          >
            {t(choice.labelKey)}
          </button>
        ))}
      </div>

      <div className={styles.quickExplainBody}>
        {loading ? (
          <div className={styles.loadingInline} role="status">
            <AgentCurveLoader state="thinking" size={18} tone="accent" />
            <span>{t("quickExplainLoading")}</span>
          </div>
        ) : result ? (
          <>
            <h4 className={styles.quickHeadline}>{result.headline}</h4>
            <p className={styles.quickText}>
              <StreamingProse
                text={result.explanation}
                streaming={!useInitial}
                mode="sentence"
              />
            </p>
            {result.formulaBreakdown && result.formulaBreakdown.length > 0 && (
              <ul
                className={styles.formulaList}
                aria-label={t("formulaBreakdownAria")}
                data-formula-breakdown="true"
              >
                {result.formulaBreakdown.map((item, idx) => (
                  <li key={`${item.symbol}-${idx}`} className={styles.formulaRow}>
                    <span className={styles.formulaSymbol}>{item.symbol}</span>
                    <span>{item.meaning}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </div>

      {result && !loading && (
        <div className={styles.quickExplainFooter}>
          <button
            type="button"
            className={`${styles.microActionBtn} ${craftTactile.tactilePress}`}
            disabled={saving}
            data-quick-explain-save="true"
            onClick={() => void handleSave()}
          >
            <NotebookPen aria-hidden="true" />
            <span>{saving ? t("writingNote") : t("saveToNote")}</span>
          </button>
          <button
            type="button"
            className={`${styles.microActionBtn} ${styles.microActionPrimary} ${craftTactile.tactilePress}`}
            data-quick-explain-ask="true"
            onClick={() => onAskSteward(result)}
          >
            <MessageCircle aria-hidden="true" />
            <span>{t("askStewardMore")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
