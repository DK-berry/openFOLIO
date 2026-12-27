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
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { ReaderGlanceResponseV1 } from "@/shared/reader-companion-v1";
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

const READ_STATUS_KEY_MAP = {
  unread: "statusUnread",
  reading: "statusReading",
  read: "statusRead",
  archived: "statusArchived",
} as const;

export function CitationGlanceCard({
  loading,
  data,
  citationLabel,
  onParallelCompare,
  onCopyQuery,
  onClose,
}: CitationGlanceCardProps) {
  const t = useT("reader");
  const { locale } = useLocale();
  const paper = data?.paper;
  const canParallel = Boolean(paper && (paper.hasLocalPdf || data?.inLibrary));
  const stars = renderStars(paper?.starRating);
  const statusText = paper?.readStatus
    ? paper.readStatus in READ_STATUS_KEY_MAP
      ? t(
          READ_STATUS_KEY_MAP[
            paper.readStatus as keyof typeof READ_STATUS_KEY_MAP
          ],
        )
      : paper.readStatus
    : null;
  const metaParts = paper
    ? [
        paper.authors.length > 0
          ? paper.authors.length > 3
            ? t("authorsEtAlShort", {
                authors: paper.authors.slice(0, 3).join(", "),
              })
            : paper.authors.join(", ")
          : null,
        paper.venue?.trim() || null,
        paper.year ? String(paper.year) : null,
      ].filter(Boolean)
    : [];

  const digestText = paper
    ? locale === "en-US"
      ? paper.tldrEn?.trim() ||
        paper.abstractSnippet?.trim() ||
        paper.tldrZh?.trim() ||
        ""
      : paper.tldrZh?.trim() ||
        paper.abstractSnippet?.trim() ||
        paper.tldrEn?.trim() ||
        ""
    : "";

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
        aria-label={t("glanceTitle")}
        data-citation-glance-card="true"
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.glanceHeader}>
          <span className={styles.glanceEyebrow}>
            <Eye size={13} aria-hidden="true" />
            {t("glanceTitle")}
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
                  <span>{t("parallelCompare")}</span>
                </button>
                <Link
                  href={`/reader/${encodeURIComponent(paper.id)}`}
                  className={styles.glanceActionBtn}
                  data-glance-open-btn="true"
                >
                  <Maximize2 aria-hidden="true" />
                  <span>{t("openFullscreen")}</span>
                </Link>
              </>
            )}
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label={t("closeGlanceAria")}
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
              <span>{t("glanceLoading")}</span>
            </div>
          ) : data?.found && paper ? (
            <>
              <h3 className={styles.glanceTitle}>{paper.title}</h3>
              <div className={styles.glanceMetaRow}>
                {data.inLibrary ? (
                  <span className={styles.libraryBadge}>
                    <BookOpen size={11} aria-hidden="true" />
                    {t("inLibraryBadge")}
                  </span>
                ) : (
                  <span className={styles.notInLibBadge}>
                    {t("notInLibraryBadge")}
                  </span>
                )}
                {stars && (
                  <span
                    className={styles.starBadge}
                    aria-label={t("starRatingAria", {
                      rating: paper.starRating ?? 1,
                    })}
                  >
                    {stars}
                  </span>
                )}
                {statusText && (
                  <span className={styles.notInLibBadge}>{statusText}</span>
                )}
                {paper.hasLocalPdf && (
                  <span className={styles.notInLibBadge}>
                    {t("localPdfReady")}
                  </span>
                )}
              </div>

              {metaParts.length > 0 && (
                <div className={styles.glanceMetaRow}>{metaParts.join(" · ")}</div>
              )}

              {digestText && (
                <p className={styles.glanceDigest}>{digestText}</p>
              )}
            </>
          ) : (
            <div className={styles.externalHintBox} data-glance-external-hint="true">
              <h3 className={styles.glanceTitle}>
                {data?.externalHint?.matchedTitle ||
                  data?.externalHint?.citationText ||
                  citationLabel ||
                  t("glanceNotFoundTitle")}
              </h3>
              <p className={styles.quickText}>{t("glanceExternalDesc")}</p>
              {data?.externalHint?.searchQuery && (
                <div className={styles.externalLinksRow}>
                  <a
                    href={`https://scholar.google.com/scholar?q=${encodeURIComponent(data.externalHint.searchQuery)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${styles.glanceActionBtn} ${styles.glanceActionAccent}`}
                  >
                    <ExternalLink aria-hidden="true" />
                    <span>{t("searchGoogleScholar")}</span>
                  </a>
                  <a
                    href={`https://openalex.org/works?page=1&filter=default.search:${encodeURIComponent(data.externalHint.searchQuery)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.glanceActionBtn}
                  >
                    <ExternalLink aria-hidden="true" />
                    <span>{t("searchOpenAlex")}</span>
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
                      <span>{t("copySearchQuery")}</span>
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
