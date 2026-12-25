"use client";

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

export const ARTIFACT_KIND_META: Record<
  ResearchArtifact["kind"],
  { label: string; icon: typeof FileText }
> = {
  comparison_matrix: { label: "对比矩阵", icon: FileSpreadsheet },
  literature_brief: { label: "研究综述", icon: BookOpenText },
  gap_analysis: { label: "选题空白", icon: Lightbulb },
  submission_advice: { label: "投稿建议", icon: Send },
  weekly_digest: { label: "研究周报", icon: Newspaper },
};

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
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
  const [copied, setCopied] = useState(false);
  const meta = ARTIFACT_KIND_META[artifact.kind];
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
      aria-label={`研究产物：${artifact.title}`}
    >
      <div className={styles.artifactCardTop}>
        <span className={styles.artifactKindBadge}>
          <Icon aria-hidden="true" />
          {meta.label}
        </span>
        <span className={styles.artifactCardMeta}>
          {artifact.paperIds.length > 0 ? `涉及 ${artifact.paperIds.length} 篇 · ` : ""}
          {formatShortTime(artifact.createdAt)}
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
          打开画布阅读
        </button>
        <button
          type="button"
          className={`secondary ${styles.artifactCopyBtn}`}
          onClick={() => void handleCopy()}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          {copied ? "已复制" : "复制 Markdown"}
        </button>
      </div>
    </article>
  );
}
