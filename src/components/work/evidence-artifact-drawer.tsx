"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, FileSpreadsheet, FileText, LoaderCircle, X } from "lucide-react";
import type {
  CellSourceV1,
  EvidenceCellV1,
  EvidenceRowV1,
  EvidenceTableArtifactV1,
} from "@/shared/work-items-v1";
import {
  CELL_STATUS_META,
  fetchArtifactSource,
  PDF_ROW_STATUS_LABELS,
  downloadWorkArtifact,
} from "./work-api";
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
  const [selected, setSelected] = useState<SelectedCellState | null>(null);
  const [fetchedSources, setFetchedSources] = useState<{
    cell: SelectedCellState;
    items: Array<{ source: CellSourceV1; excerpt?: string }>;
  } | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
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
        aria-label={`结构化成果：${artifact.title}`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className={styles.drawerHeader}>
          <div className={styles.drawerTitleGroup}>
            <h2>{artifact.title}</h2>
            <div className={styles.drawerSubMeta}>
              <span>第 {artifact.edition} 版</span>
              {digest ? (
                <span>· 增量跟进摘要</span>
              ) : (
                !artifact.legacyMarkdownOnly && (
                  <span>· {artifact.rows.length} 篇文献</span>
                )
              )}
              {!digest &&
                !artifact.legacyMarkdownOnly &&
                (artifact.gapCount > 0 ? (
                  <span className={`${styles.statusPill} ${styles.toneWarning}`}>
                    缺口 {artifact.gapCount} 处
                  </span>
                ) : (
                  <span className={`${styles.statusPill} ${styles.toneSuccess}`}>
                    全部已核对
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
              <span>导出 Markdown</span>
            </button>
            <button
              type="button"
              onClick={() => void download("csv")}
              disabled={exporting}
              className={styles.compactBtn}
              data-artifact-export-csv="true"
            >
              <FileSpreadsheet aria-hidden="true" />
              <span>导出 CSV</span>
            </button>
            <button
              type="button"
              className={styles.compactBtn}
              aria-label="关闭成果抽屉"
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
                导出失败，请刷新文库后重试。
              </p>
            )}
            {digest ? (
              <div className={styles.legacyMarkdownBox} data-artifact-digest="true">
                {artifact.markdown || "暂无新增或变更。"}
              </div>
            ) : artifact.legacyMarkdownOnly ? (
              <div data-artifact-legacy-markdown="true">
                <p className="muted mb-3">
                  旧版纯 Markdown 成果（兼容只读展示，暂不含逐格原文页码索引）。
                </p>
                <div className={styles.legacyMarkdownBox}>
                  {artifact.markdown?.trim() || "暂无可展示的正文内容。"}
                </div>
              </div>
            ) : artifact.rows.length === 0 ? (
              <div className={styles.emptyState}>
                <strong>暂未生成证据行</strong>
                <span>当前工单尚未产出可对照的文献记录。</span>
              </div>
            ) : (
              <table
                className={styles.evidenceTable}
                aria-label="跨篇可回原页证据表"
                data-evidence-table="true"
              >
                <thead>
                  <tr>
                    <th>文献</th>
                    {artifact.columns.map((col) => (
                      <th key={col.id}>{col.label}</th>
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
                              <span className="muted">待补全</span>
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
                                  columnLabel: col.label,
                                  cell,
                                })
                              }
                            >
                              <span className={styles.cellValueText}>
                                {cell.value || cell.gapReason || "暂无证据内容"}
                              </span>
                              <span className={styles.cellStatusRow}>
                                <span
                                  className={`${styles.cellTag} ${CELL_TONE_CLASS[meta.tone]}`}
                                >
                                  {cell.sourceKind === "abstract" &&
                                  cell.status !== "stale"
                                    ? cell.status === "needs_review"
                                      ? "仅摘要 · 待核对"
                                      : "仅摘要"
                                    : meta.label}
                                </span>
                                {cell.evidenceOrdinals.length > 0 && (
                                  <small className="muted">
                                    {cell.evidenceOrdinals.length} 处溯源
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
            )}
          </div>

          {selected && !artifact.legacyMarkdownOnly && (
            <aside
              className={styles.sourcePane}
              aria-label="单元格原文溯源预览"
              data-artifact-source-pane="true"
            >
              <div className={styles.sourcePaneHead}>
                <div>
                  <strong style={{ fontSize: 13 }}>
                    {selected.columnLabel} · 原文溯源
                  </strong>
                  <small>{selected.row.paperTitle}</small>
                </div>
                <button
                  type="button"
                  className={styles.compactBtn}
                  aria-label="收起溯源预览"
                  onClick={() => setSelected(null)}
                >
                  <X aria-hidden="true" />
                </button>
              </div>

              <div className={styles.sourcePaneBody}>
                {selected.cell.gapReason && (
                  <div className={styles.gateImpact}>
                    <strong>缺口说明</strong>
                    {selected.cell.gapReason}
                  </div>
                )}

                {sourcePreview.loading && (
                  <div className={styles.emptyState}>
                    <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                    <span>正在读取原文定位片段…</span>
                  </div>
                )}

                {!sourcePreview.loading && sourcePreview.items.length === 0 ? (
                  <div className={styles.emptyState}>
                    <strong>
                      {selected.cell.evidenceOrdinals.length
                        ? "无法核实来源，请重新选择单元格。"
                        : "暂无绑定原句"}
                    </strong>
                    <button
                      type="button"
                      className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
                      disabled={selected.row.pdfStatus === "removed"}
                      onClick={() => openPaperPage(selected.row.paperId)}
                    >
                      <ArrowUpRight aria-hidden="true" />
                      <span>打开论文阅读器</span>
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
                        <span>出处 #{source.ordinal + 1}</span>
                        {source.page != null && <span>· 第 {source.page} 页</span>}
                        <span>
                          ·{" "}
                          {source.sourceKind === "pdf_quote"
                            ? "PDF 原句"
                            : source.sourceKind === "abstract"
                              ? "摘要"
                              : source.sourceKind === "highlight"
                                ? "高亮"
                                : source.sourceKind === "note"
                                  ? "笔记"
                                  : "缺口"}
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
                              ? `跳回原文第 ${source.page} 页`
                              : "打开论文阅读器"}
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
