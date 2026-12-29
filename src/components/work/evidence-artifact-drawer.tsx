"use client";

import { useWorkT } from "./messages";
import { useEffect, useState } from "react";
import { ArrowUpRight, FileSpreadsheet, FileText, LoaderCircle, X } from "lucide-react";
import type {
  CellSourceV1,
  EvidenceCellV1,
  EvidenceRowV1,
  EvidenceTableArtifactV1,
} from "@/shared/work-items-v1";
import {
  fetchArtifactSource,
  downloadWorkArtifact,
  workLabels,
} from "./work-api";
import { HorizontalThinScrollbar } from "../ui-craft";
import styles from "./work.module.css";

export type EvidenceArtifactDrawerProps = {
  artifact: EvidenceTableArtifactV1;
  onNavigate: (path: string) => void;
  onClose: () => void;
};

type SelectedCellState = {
  row: EvidenceRowV1;
  columnId: string;
  columnLabel: string;
  cell: EvidenceCellV1;
};

const CELL_TONE_CLASS = {
  verified: styles.cellVerified,
  review: styles.cellReview,
  missing: styles.cellMissing,
  edited: styles.cellEdited,
  stale: styles.cellStale,
} as const;

export function EvidenceArtifactDrawer({
  artifact,
  onNavigate,
  onClose,
}: EvidenceArtifactDrawerProps) {
  const t = useWorkT();
  const { CELL_STATUS_META, PDF_ROW_STATUS_LABELS } = workLabels(t);
  const [selected, setSelected] = useState<SelectedCellState | null>(null);
  const [fetchedSources, setFetchedSources] = useState<{
    cell: SelectedCellState;
    items: Array<{ source: CellSourceV1; excerpt?: string }>;
  } | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const columnLabel = (label: string) => artifact.defaultEvidenceColumn ? t("defaultColumn") : label;
  const digest = !artifact.legacyMarkdownOnly && !artifact.columns.length;
  async function download(format: "markdown" | "csv") {
    if (exporting) return;
    setExporting(true);
    setExportError(false);
    try {
      await downloadWorkArtifact(artifact.artifactId, format);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    if (!selected || selected.cell.evidenceOrdinals.length === 0) {
      return;
    }
    const ordinals = selected.cell.evidenceOrdinals;
    const controller = new AbortController();

    void Promise.all(
      ordinals.map(async (ord) => {
        try {
          return await fetchArtifactSource(artifact.artifactId, ord, controller.signal);
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (controller.signal.aborted) return;
      const valid = results.filter(
        (entry): entry is { source: CellSourceV1; excerpt?: string } => Boolean(entry),
      );
      setFetchedSources({ cell: selected, items: valid });
    });

    return () => controller.abort();
  }, [artifact.artifactId, selected]);

  // A stored page number is insufficient if the PDF was replaced after delivery.
  const currentSources =
    fetchedSources?.cell === selected ? fetchedSources.items : undefined;
  const sourcePreview = {
    loading: Boolean(
      selected && selected.cell.evidenceOrdinals.length > 0 && !currentSources,
    ),
    items: currentSources ?? [],
  };

  function openPaperPage(paperId: string, page?: number) {
    const target = page
      ? `/reader/${encodeURIComponent(paperId)}?page=${page}`
      : `/reader/${encodeURIComponent(paperId)}`;
    onClose();
    onNavigate(target);
  }

  return (
    <div
      className={styles.drawerBackdrop}
      role="presentation"
      data-evidence-artifact-drawer="true"
      onClick={onClose}
    >
      <div
        className={styles.drawerSheet}
        role="dialog"
        aria-label={t("artifactAria", { value: artifact.title })}
        onClick={(event) => event.stopPropagation()}
      >
        <header className={styles.drawerHeader}>
          <div className={styles.drawerTitleGroup}>
            <h2>{artifact.title}</h2>
            <div className={styles.drawerSubMeta}>
              <span>{t("edition", { value: artifact.edition })}</span>
              {digest ? (
                <span>{t("digestEdition")}</span>
              ) : (
                !artifact.legacyMarkdownOnly && (
                  <span>· {t("paperTotal", { count: artifact.rows.length })}</span>
                )
              )}
              {!digest &&
                !artifact.legacyMarkdownOnly &&
                (artifact.gapCount > 0 ? (
                  <span className={`${styles.statusPill} ${styles.toneWarning}`}>
                    {t("gapCount", { count: artifact.gapCount })}
                  </span>
                ) : (
                  <span className={`${styles.statusPill} ${styles.toneSuccess}`}>
                    {t("verifiedAll")}
                  </span>
                ))}
            </div>
          </div>

          <div className={styles.topBarActions}>
            <button
              type="button"
              onClick={() => void download("markdown")}
              disabled={exporting}
              className={styles.compactBtn}
              data-artifact-export-md="true"
            >
              <FileText aria-hidden="true" />
              <span>{t("exportMarkdown")}</span>
            </button>
            <button
              type="button"
              onClick={() => void download("csv")}
              disabled={exporting}
              className={styles.compactBtn}
              data-artifact-export-csv="true"
            >
              <FileSpreadsheet aria-hidden="true" />
              <span>{t("exportCsv")}</span>
            </button>
            <button
              type="button"
              className={styles.compactBtn}
              aria-label={t("closeArtifact")}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className={styles.drawerSplit}>
          <div className={styles.tablePane}>
            {exportError && (
              <p role="alert" className={styles.conflictBanner}>
                {t("exportFailed")}
              </p>
            )}
            {digest ? (
              <div className={styles.legacyMarkdownBox} data-artifact-digest="true">
                {artifact.markdown || t("nothingChanged")}
              </div>
            ) : artifact.legacyMarkdownOnly ? (
              <div data-artifact-legacy-markdown="true">
                <p className="muted mb-3">
                  {t("legacyReadOnly")}
                </p>
                <div className={styles.legacyMarkdownBox}>
                  {artifact.markdown?.trim() || t("noBody")}
                </div>
              </div>
            ) : artifact.rows.length === 0 ? (
              <div className={styles.emptyState}>
                <strong>{t("noEvidenceRows")}</strong>
                <span>{t("noResults")}</span>
              </div>
            ) : (
              <HorizontalThinScrollbar ariaLabel={t("sourceTable")}>
              <table
                className={styles.evidenceTable}
                aria-label={t("sourceTable")}
                data-evidence-table="true"
              >
                <thead>
                  <tr>
                    <th>{t("paper")}</th>
                    {artifact.columns.map((col) => (
                      <th key={col.id}>{columnLabel(col.label)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {artifact.rows.map((row) => (
                    <tr key={row.paperId} data-evidence-row={row.paperId}>
                      <td className={styles.paperCell}>
                        <div className={styles.paperCellTitle}>{row.paperTitle}</div>
                        <div className={styles.paperCellMeta}>
                          {[
                            row.venue?.trim() || null,
                            row.year ? String(row.year) : null,
                            PDF_ROW_STATUS_LABELS[row.pdfStatus],
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </td>
                      {artifact.columns.map((col) => {
                        const cell = row.cells[col.id];
                        if (!cell) {
                          return (
                            <td key={col.id}>
                              <span className="muted">{t("incomplete")}</span>
                            </td>
                          );
                        }
                        const meta = CELL_STATUS_META[cell.status];
                        const isSelected =
                          selected?.row.paperId === row.paperId &&
                          selected?.columnId === col.id;
                        return (
                          <td key={col.id}>
                            <button
                              type="button"
                              className={styles.cellBtn}
                              aria-pressed={isSelected}
                              data-evidence-cell={`${row.paperId}:${col.id}`}
                              data-cell-status={cell.status}
                              onClick={() =>
                                setSelected({
                                  row,
                                  columnId: col.id,
                                  columnLabel: columnLabel(col.label),
                                  cell,
                                })
                              }
                            >
                              <span className={styles.cellValueText}>
                                {cell.value || cell.gapReason || t("noEvidence")}
                              </span>
                              <span className={styles.cellStatusRow}>
                                <span
                                  className={`${styles.cellTag} ${CELL_TONE_CLASS[meta.tone]}`}
                                >
                                  {cell.sourceKind === "abstract" &&
                                  cell.status !== "stale"
                                    ? cell.status === "needs_review"
                                      ? t("abstractReview")
                                      : t("abstractOnly")
                                    : meta.label}
                                </span>
                                {cell.evidenceOrdinals.length > 0 && (
                                  <small className="muted">
                                    {t("sourceTotal", { count: cell.evidenceOrdinals.length })}
                                  </small>
                                )}
                              </span>
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              </HorizontalThinScrollbar>
            )}
          </div>

          {selected && !artifact.legacyMarkdownOnly && (
            <aside
              className={styles.sourcePane}
              aria-label={t("sourcePreview")}
              data-artifact-source-pane="true"
            >
              <div className={styles.sourcePaneHead}>
                <div>
                  <strong style={{ fontSize: 13 }}>
                    {selected.columnLabel} {t("sourceHeading")}
                  </strong>
                  <small>{selected.row.paperTitle}</small>
                </div>
                <button
                  type="button"
                  className={styles.compactBtn}
                  aria-label={t("collapseSource")}
                  onClick={() => setSelected(null)}
                >
                  <X aria-hidden="true" />
                </button>
              </div>

              <div className={styles.sourcePaneBody}>
                {selected.cell.gapReason && (
                  <div className={styles.gateImpact}>
                    <strong>{t("gapReason")}</strong>
                    {selected.cell.gapReason}
                  </div>
                )}

                {sourcePreview.loading && (
                  <div className={styles.emptyState}>
                    <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                    <span>{t("loadingSource")}</span>
                  </div>
                )}

                {!sourcePreview.loading && sourcePreview.items.length === 0 ? (
                  <div className={styles.emptyState}>
                    <strong>
                      {selected.cell.evidenceOrdinals.length
                        ? t("sourceUnavailable")
                        : t("noPassage")}
                    </strong>
                    <button
                      type="button"
                      className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
                      disabled={selected.row.pdfStatus === "removed"}
                      onClick={() => openPaperPage(selected.row.paperId)}
                    >
                      <ArrowUpRight aria-hidden="true" />
                      <span>{t("openReader")}</span>
                    </button>
                  </div>
                ) : (
                  sourcePreview.items.map(({ source, excerpt }) => (
                    <article
                      key={source.ordinal}
                      className={styles.sourceQuoteCard}
                      data-source-ordinal={source.ordinal}
                    >
                      <div className={styles.itemMeta}>
                        <span>{t("sourceNumber")}{source.ordinal + 1}</span>
                        {source.page != null && <span>{t("sourcePage", { value: source.page })}</span>}
                        <span>
                          ·{" "}
                          {source.sourceKind === "pdf_quote"
                            ? t("pdfQuote")
                            : source.sourceKind === "abstract"
                              ? t("abstract")
                              : source.sourceKind === "highlight"
                                ? t("highlight")
                                : source.sourceKind === "note"
                                  ? t("note")
                                  : t("gap")}
                        </span>
                      </div>

                      {(excerpt || source.quote) && (
                        <blockquote className={styles.sourceQuoteText}>
                          {excerpt || source.quote}
                        </blockquote>
                      )}

                      {source.reason && <small className="muted">{source.reason}</small>}

                      <div>
                        <button
                          type="button"
                          className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
                          disabled={
                            source.status === "source_removed" ||
                            source.status === "stale" ||
                            (!!source.page && !source.pdfAvailable)
                          }
                          data-jump-source-page="true"
                          onClick={() => openPaperPage(source.paperId, source.page)}
                        >
                          <ArrowUpRight aria-hidden="true" />
                          <span>
                            {source.page != null
                              ? t("jumpToPage", { value: source.page })
                              : t("openReader")}
                          </span>
                        </button>
                      </div>
                    </article>
                  ))
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
