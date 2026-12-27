"use client";

import { formatFor } from "@/i18n/core/format";
import type { Locale } from "@/i18n/core/locale";
import { useLocale } from "@/i18n/client/provider";
import { useStewardT } from "./messages";
import { useState } from "react";
import {
  BookOpenText,
  Check,
  Copy,
  FileSpreadsheet,
  FileText,
  Lightbulb,
  Newspaper,
  Send,
} from "lucide-react";
import type { ResearchArtifact } from "@/shared/steward-v7";
import styles from "./steward-v7.module.css";

export function artifactKindMeta(t: ReturnType<typeof useStewardT>): Record<
  ResearchArtifact["kind"],
  { label: string; icon: typeof FileText }
> {
  return {
    comparison_matrix: { label: t("matrix"), icon: FileSpreadsheet },
    literature_brief: { label: t("review"), icon: BookOpenText },
    gap_analysis: { label: t("gap"), icon: Lightbulb },
    submission_advice: { label: t("submission"), icon: Send },
    weekly_digest: { label: t("digest"), icon: Newspaper },
  };
}

function formatShortTime(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatFor(locale).date(date, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function ArtifactCard({
  artifact,
  onOpen,
}: {
  artifact: ResearchArtifact;
  onOpen: (artifact: ResearchArtifact) => void;
}) {
  const { locale } = useLocale();
  const t = useStewardT();
  const [copied, setCopied] = useState(false);
  const meta = artifactKindMeta(t)[artifact.kind];
  const Icon = meta.icon;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(
        `# ${artifact.title}\n\n${artifact.markdown}`,
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  return (
    <article
      className={styles.artifactCard}
      data-artifact-card={artifact.id}
      aria-label={t("artifactAria", { value: artifact.title })}
    >
      <div className={styles.artifactCardTop}>
        <span className={styles.artifactKindBadge}>
          <Icon aria-hidden="true" />
          {meta.label}
        </span>
        <span className={styles.artifactCardMeta}>
          {artifact.paperIds.length > 0 ? t("relatedTotal", { count: artifact.paperIds.length }) : ""}
          {formatShortTime(artifact.createdAt, locale)}
        </span>
      </div>

      <h4 className={styles.artifactCardTitle}>{artifact.title}</h4>
      {artifact.summary && (
        <p className={styles.artifactCardSummary}>{artifact.summary}</p>
      )}

      <div className={styles.artifactCardActions}>
        <button
          type="button"
          className={`primary ${styles.artifactOpenBtn}`}
          data-open-artifact={artifact.id}
          onClick={() => onOpen(artifact)}
        >
          {t("openCanvas")}
        </button>
        <button
          type="button"
          className={`secondary ${styles.artifactCopyBtn}`}
          onClick={() => void handleCopy()}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          {copied ? t("copied") : t("copyMarkdown")}
        </button>
      </div>
    </article>
  );
}
