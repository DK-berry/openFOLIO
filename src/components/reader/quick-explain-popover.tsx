"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, MessageCircle, NotebookPen, Sparkles, X } from "lucide-react";
import type {
  QuickExplainRequestV1,
  QuickExplainResponseV1,
} from "@/shared/reader-companion-v1";
import type { PopoverPlacement } from "./selection-popover";
import {
  fetchQuickExplain,
  QUICK_EXPLAIN_MODE_LABELS,
} from "./companion-api";
import styles from "./companion.module.css";

const MODE_CHOICES: Array<{
  id: NonNullable<QuickExplainRequestV1["mode"]>;
  label: string;
}> = [
  { id: "auto", label: "自动" },
  { id: "term", label: "术语" },
  { id: "formula", label: "公式" },
  { id: "translate", label: "译文" },
];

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
  const [mode, setMode] =
    useState<NonNullable<QuickExplainRequestV1["mode"]>>("auto");
  const requestKey = `${paperId}:${page}:${mode}:${selectedText}`;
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
  }, [mode, page, paperId, requestKey, selectedText, surroundingContext, useInitial]);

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
      aria-label="原位速解"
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
          {result ? QUICK_EXPLAIN_MODE_LABELS[result.mode] : "原位速解"}
        </span>
        {result?.offlineFallback && (
          <span className={styles.offlinePill} data-quick-explain-offline="true">
            本地离线兜底
          </span>
        )}
        <button
          type="button"
          className={styles.iconCloseBtn}
          aria-label="关闭速解"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </div>

      <div
        className={styles.quickExplainModes}
        role="group"
        aria-label="速解方式"
      >
        {MODE_CHOICES.map((choice) => (
          <button
            key={choice.id}
            type="button"
            className={styles.modeChip}
            aria-pressed={mode === choice.id}
            onClick={() => setMode(choice.id)}
          >
            {choice.label}
          </button>
        ))}
      </div>

      <div className={styles.quickExplainBody}>
        {loading ? (
          <div className={styles.loadingInline} role="status">
            <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
            <span>正在提炼这段内容的简明解释…</span>
          </div>
        ) : result ? (
          <>
            <h4 className={styles.quickHeadline}>{result.headline}</h4>
            <p className={styles.quickText}>{result.explanation}</p>
            {result.formulaBreakdown && result.formulaBreakdown.length > 0 && (
              <ul
                className={styles.formulaList}
                aria-label="公式符号对照"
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
            className={styles.microActionBtn}
            disabled={saving}
            data-quick-explain-save="true"
            onClick={() => void handleSave()}
          >
            <NotebookPen aria-hidden="true" />
            <span>{saving ? "写入中…" : "记入笔记"}</span>
          </button>
          <button
            type="button"
            className={`${styles.microActionBtn} ${styles.microActionPrimary}`}
            data-quick-explain-ask="true"
            onClick={() => onAskSteward(result)}
          >
            <MessageCircle aria-hidden="true" />
            <span>继续问管家</span>
          </button>
        </div>
      )}
    </div>
  );
}
