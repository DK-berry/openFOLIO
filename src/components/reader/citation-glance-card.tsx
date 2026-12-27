"use client";

import Link from "next/link";
import {
  BookOpen,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  LoaderCircle,
  Maximize2,
  X,
} from "lucide-react";
import type { ReaderGlanceResponseV1 } from "@/shared/reader-companion-v1";
import { READ_STATUS_LABELS } from "./companion-api";
import styles from "./companion.module.css";

export type CitationGlanceCardProps = {
  loading: boolean;
  data: ReaderGlanceResponseV1 | null;
  citationLabel?: string;
  onParallelCompare: (paperId: string) => void;
  onCopyQuery?: (query: string) => void;
  onClose: () => void;
};

function renderStars(rating?: number): string | null {
  if (!rating || rating < 1) return null;
  const count = Math.min(5, Math.max(1, Math.round(rating)));
  return "★".repeat(count);
}

export function CitationGlanceCard({
  loading,
  data,
  citationLabel,
  onParallelCompare,
  onCopyQuery,
  onClose,
}: CitationGlanceCardProps) {
  const paper = data?.paper;
  const canParallel = Boolean(paper && (paper.hasLocalPdf || data?.inLibrary));
  const stars = renderStars(paper?.starRating);
  const statusText = paper?.readStatus
    ? READ_STATUS_LABELS[paper.readStatus] ?? paper.readStatus
    : null;
  const metaParts = paper
    ? [
        paper.authors.length > 0
          ? paper.authors.length > 3
            ? `${paper.authors.slice(0, 3).join(", ")} 等`
            : paper.authors.join(", ")
          : null,
        paper.venue?.trim() || null,
        paper.year ? String(paper.year) : null,
      ].filter(Boolean)
    : [];

  return (
    <div
      className={styles.glanceScrim}
      data-citation-glance-scrim="true"
      role="presentation"
      onClick={onClose}
    >
      <div
        className={styles.glanceCard}
        role="dialog"
        aria-label="引文轻瞥"
        data-citation-glance-card="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.glanceHeader}>
          <span className={styles.glanceEyebrow}>
            <Eye size={13} aria-hidden="true" />
            引文轻瞥
            {citationLabel ? ` · ${citationLabel}` : ""}
          </span>

          <div className={styles.glanceHeaderActions}>
            {paper && (
              <>
                <button
                  type="button"
                  className={`${styles.glanceActionBtn} ${styles.glanceActionAccent}`}
                  disabled={!canParallel}
                  data-glance-parallel-btn="true"
                  onClick={() => onParallelCompare(paper.id)}
                >
                  <Columns2 aria-hidden="true" />
                  <span>并排对照</span>
                </button>
                <Link
                  href={`/reader/${encodeURIComponent(paper.id)}`}
                  className={styles.glanceActionBtn}
                  data-glance-open-btn="true"
                >
                  <Maximize2 aria-hidden="true" />
                  <span>全屏打开</span>
                </Link>
              </>
            )}
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label="关闭轻瞥"
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className={styles.glanceBody}>
          {loading ? (
            <div className={styles.loadingInline} role="status">
              <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
              <span>正在检索库内与引用信息…</span>
            </div>
          ) : data?.found && paper ? (
            <>
              <h3 className={styles.glanceTitle}>{paper.title}</h3>
              <div className={styles.glanceMetaRow}>
                {data.inLibrary ? (
                  <span className={styles.libraryBadge}>
                    <BookOpen size={11} aria-hidden="true" />
                    已在文献库
                  </span>
                ) : (
                  <span className={styles.notInLibBadge}>未入库</span>
                )}
                {stars && (
                  <span className={styles.starBadge} aria-label={`重要度 ${paper.starRating} 星`}>
                    {stars}
                  </span>
                )}
                {statusText && (
                  <span className={styles.notInLibBadge}>{statusText}</span>
                )}
                {paper.hasLocalPdf && (
                  <span className={styles.notInLibBadge}>本地 PDF 就绪</span>
                )}
              </div>

              {metaParts.length > 0 && (
                <div className={styles.glanceMetaRow}>{metaParts.join(" · ")}</div>
              )}

              {(paper.tldrZh || paper.abstractSnippet) && (
                <p className={styles.glanceDigest}>
                  {paper.tldrZh || paper.abstractSnippet}
                </p>
              )}
            </>
          ) : (
            <div className={styles.externalHintBox} data-glance-external-hint="true">
              <h3 className={styles.glanceTitle}>
                {data?.externalHint?.matchedTitle ||
                  data?.externalHint?.citationText ||
                  citationLabel ||
                  "未在本地文库中找到对应论文"}
              </h3>
              <p className={styles.quickText}>
                本地文献库暂未收录这条引用，可通过下方学术检索入口直接定位原文，或点击空白处返回当前阅读位置。
              </p>
              {data?.externalHint?.searchQuery && (
                <div className={styles.externalLinksRow}>
                  <a
                    href={`https://scholar.google.com/scholar?q=${encodeURIComponent(data.externalHint.searchQuery)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${styles.glanceActionBtn} ${styles.glanceActionAccent}`}
                  >
                    <ExternalLink aria-hidden="true" />
                    <span>Google Scholar 检索</span>
                  </a>
                  <a
                    href={`https://openalex.org/works?page=1&filter=default.search:${encodeURIComponent(data.externalHint.searchQuery)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.glanceActionBtn}
                  >
                    <ExternalLink aria-hidden="true" />
                    <span>OpenAlex 检索</span>
                  </a>
                  {onCopyQuery && (
                    <button
                      type="button"
                      className={styles.glanceActionBtn}
                      onClick={() =>
                        onCopyQuery(data.externalHint!.searchQuery)
                      }
                    >
                      <Copy aria-hidden="true" />
                      <span>复制检索词</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
