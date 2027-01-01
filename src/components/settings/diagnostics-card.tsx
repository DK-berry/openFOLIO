"use client";

import { useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Copy,
  Download,
  LoaderCircle,
  ShieldCheck,
} from "lucide-react";
import { useT } from "@/i18n/client/use-t";
import {
  formatRedactedDiagnosticsReport,
  redactedDiagnosticsReportV1,
} from "@/shared/diagnostics-report";
import { libraryFetch } from "../api";
import styles from "./desktop-ai.module.css";

export function DiagnosticsExportCard() {
  const t = useT("settings");
  const [busy, setBusy] = useState<"copy" | "export" | "preview" | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  async function loadFormattedReport(): Promise<{
    text: string;
    version: string;
  }> {
    const res = await libraryFetch("/api/desktop/diagnostics/report");
    if (!res.ok) {
      throw new Error("diagnostics_unavailable");
    }
    const parsed = redactedDiagnosticsReportV1.parse(await res.json());
    const text = formatRedactedDiagnosticsReport(parsed);
    setPreview(text);
    return { text, version: parsed.appVersion };
  }

  async function handleCopy() {
    if (busy) return;
    setBusy("copy");
    setFeedback(null);
    try {
      const { text } = await loadFormattedReport();
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          setFeedback({ tone: "ok", text: t("diagnosticsCopiedNotice") });
          return;
        } catch {
          // Fall through to manual preview
        }
      }
      setPreviewOpen(true);
      setFeedback({ tone: "error", text: t("diagnosticsCopyFailedNotice") });
    } catch {
      setFeedback({ tone: "error", text: t("diagnosticsFetchFailedNotice") });
    } finally {
      setBusy(null);
    }
  }

  async function handleExport() {
    if (busy) return;
    setBusy("export");
    setFeedback(null);
    try {
      const { text, version } = await loadFormattedReport();
      const blob = new Blob([text + "\n"], {
        type: "text/plain;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = `openfolio-diagnostics-v${version}.txt`;
        link.rel = "noopener";
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
      setFeedback({ tone: "ok", text: t("diagnosticsExportedNotice") });
    } catch {
      setFeedback({ tone: "error", text: t("diagnosticsFetchFailedNotice") });
    } finally {
      setBusy(null);
    }
  }

  async function handleTogglePreview(open: boolean) {
    setPreviewOpen(open);
    if (!open || preview || busy) return;
    setBusy("preview");
    setFeedback(null);
    try {
      await loadFormattedReport();
    } catch {
      setFeedback({ tone: "error", text: t("diagnosticsFetchFailedNotice") });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      id="diagnostics"
      className={styles.card}
      aria-labelledby="diagnostics-title"
      data-diagnostics-export-card="true"
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <strong id="diagnostics-title" className={styles.cardTitle}>
            <ShieldCheck aria-hidden="true" />
            {t("diagnosticsTitle")}
          </strong>
          <span className={styles.cardSubtitle}>{t("diagnosticsDesc")}</span>
        </div>

        <div className={styles.actionGroup}>
          <button
            type="button"
            className="secondary"
            disabled={Boolean(busy)}
            data-copy-diagnostics-btn="true"
            onClick={() => void handleCopy()}
          >
            {busy === "copy" ? (
              <LoaderCircle
                size={14}
                className="animate-spin"
                aria-hidden="true"
              />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            {busy === "copy"
              ? t("diagnosticsLoadingBtn")
              : t("diagnosticsCopyBtn")}
          </button>

          <button
            type="button"
            className="secondary"
            disabled={Boolean(busy)}
            data-export-diagnostics-btn="true"
            onClick={() => void handleExport()}
          >
            {busy === "export" ? (
              <LoaderCircle
                size={14}
                className="animate-spin"
                aria-hidden="true"
              />
            ) : (
              <Download size={14} aria-hidden="true" />
            )}
            {busy === "export"
              ? t("diagnosticsLoadingBtn")
              : t("diagnosticsExportBtn")}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={styles.liveProgress}
          data-state={feedback.tone}
          data-diagnostics-feedback="true"
        >
          <span className={styles.liveProgressMain}>
            {feedback.tone === "ok" ? (
              <CheckCircle2 aria-hidden="true" />
            ) : (
              <CircleAlert aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </span>
        </div>
      )}

      <details
        className={styles.diagnosticsDetails}
        open={previewOpen}
        onToggle={(event) => {
          const nextOpen = (event.currentTarget as HTMLDetailsElement).open;
          if (nextOpen !== previewOpen) {
            void handleTogglePreview(nextOpen);
          }
        }}
      >
        <summary className={styles.diagnosticsSummary}>
          {t("diagnosticsPreviewSummary")}
        </summary>
        {preview && (
          <pre
            className={styles.diagnosticsPre}
            aria-label={t("diagnosticsPreviewAria")}
            data-diagnostics-preview="true"
          >
            {preview}
          </pre>
        )}
      </details>
    </section>
  );
}
