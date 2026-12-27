"use client";

import { useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { ArrowLeft, LoaderCircle, Plus, Sparkles, Trash2 } from "lucide-react";
import { paperList } from "@/shared";
import type {
  WorkColumnSpecV1,
  WorkItemSnapshotV1,
  WorkTemplateV1,
} from "@/shared/work-items-v1";
import { useResource } from "../api";
import { Select } from "../ui/select";
import {
  buildCreateWorkItemPayload,
  createWorkItem,
  fetchWatches,
  DEFAULT_WORK_BUDGET,
  MAX_EVIDENCE_COLUMNS,
  MAX_EVIDENCE_PAPERS,
  PRESET_EVIDENCE_COLUMNS,
} from "./work-api";
import styles from "./work.module.css";

export type WorkItemWizardProps = {
  initialPaperIds?: string[];
  onCancel: () => void;
  onCreated: (item: WorkItemSnapshotV1) => void;
};

export function WorkItemWizard({
  initialPaperIds,
  onCancel,
  onCreated,
}: WorkItemWizardProps) {
  const [template, setTemplate] = useState<WorkTemplateV1>("evidence_table");
  const isTable = template === "evidence_table";
  const papersRes = useResource(isTable ? "/api/papers" : null, paperList);
  const watchesRes = useSWR(!isTable ? "/api/watches" : null, () => fetchWatches());
  const watches = (watchesRes.data ?? []).filter((watch) => watch.enabled);
  const [watchId, setWatchId] = useState("");
  const watch =
    watches.find((w) => w.id === watchId) ?? (!watchId ? watches[0] : undefined);
  const pendingRequest = useRef<{ key: string; id: string } | null>(null);
  const [title, setTitle] = useState("");
  const [intent, setIntent] = useState("");
  const [paperSearch, setPaperSearch] = useState("");
  const [selectedPaperIds, setSelectedPaperIds] = useState<string[]>(() =>
    (initialPaperIds ?? []).slice(0, MAX_EVIDENCE_PAPERS),
  );
  const [columns, setColumns] = useState<WorkColumnSpecV1[]>([
    PRESET_EVIDENCE_COLUMNS[0]!,
    PRESET_EVIDENCE_COLUMNS[1]!,
    PRESET_EVIDENCE_COLUMNS[2]!,
  ]);
  const [maxCalls, setMaxCalls] = useState<number>(DEFAULT_WORK_BUDGET.maxCalls);
  const [allowExternalModel, setAllowExternalModel] = useState(false);
  const [allowDeliveryWithGaps, setAllowDeliveryWithGaps] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredPapers = useMemo(() => {
    const list = papersRes.data ?? [];
    const q = paperSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.authors.some((a) => a.toLowerCase().includes(q)),
    );
  }, [paperSearch, papersRes.data]);

  function togglePaper(id: string) {
    setError(null);
    setSelectedPaperIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_EVIDENCE_PAPERS) {
        setError(`单次工单最多选择 ${MAX_EVIDENCE_PAPERS} 篇文献，以保证核对精度。`);
        return prev;
      }
      return [...prev, id];
    });
  }

  function addColumn(preset?: WorkColumnSpecV1) {
    if (columns.length >= MAX_EVIDENCE_COLUMNS) return;
    if (preset) {
      if (columns.some((c) => c.id === preset.id || c.label === preset.label)) {
        return;
      }
      setColumns((prev) => [...prev, preset]);
      return;
    }
    setColumns((prev) => [
      ...prev,
      { id: `custom_${Date.now()}`, label: "", guidance: "" },
    ]);
  }

  function updateColumn(index: number, nextLabel: string) {
    setColumns((prev) =>
      prev.map((col, i) => (i === index ? { id: col.id, label: nextLabel } : col)),
    );
  }

  function removeColumn(index: number) {
    setColumns((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmit() {
    if (submitting) return;
    if (!isTable && !watch) {
      setError("请在订阅中启用一个跟进范围。");
      return;
    }
    if (isTable && selectedPaperIds.length === 0) {
      setError("请至少选择 1 篇文献。");
      return;
    }
    const validCols = columns.filter((c) => c.label.trim().length > 0);
    if (template === "evidence_table" && validCols.length === 0) {
      setError("请至少保留 1 个对比维度列。");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payload = buildCreateWorkItemPayload({
        template,
        title:
          title.trim() ||
          (template === "evidence_table"
            ? `${selectedPaperIds.length} 篇文献证据对照`
            : `${watch?.name} · 变更摘要`),
        intent:
          intent.trim() ||
          (template === "evidence_table"
            ? "按选定维度抽取可回原页核对的结构化证据，并标注缺口。"
            : "汇总订阅范围内未读的新增、补齐和待核对事项。"),
        paperIds: selectedPaperIds,
        columns: validCols,
        maxCalls,
        allowExternalModel,
        allowDeliveryWithGaps,
        requirePdfQuotePerPaper: isTable,
        watchId: watch?.id,
      });
      const key = JSON.stringify({ ...payload, requestId: undefined });
      if (pendingRequest.current?.key === key)
        payload.requestId = pendingRequest.current.id;
      else pendingRequest.current = { key, id: payload.requestId };
      const res = await createWorkItem(payload);
      onCreated(res.item);
    } catch (err) {
      setError(err instanceof Error ? err.message : "发起工单失败，请重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className={styles.workRoot} data-work-wizard="true">
      <div className={styles.topBar}>
        <button
          type="button"
          className={styles.compactBtn}
          onClick={onCancel}
          disabled={submitting}
        >
          <ArrowLeft aria-hidden="true" />
          <span>返回工单</span>
        </button>
        <strong className={styles.topBarTitle}>新建科研工单</strong>
      </div>

      <div className={styles.scrollBody}>
        <div className={styles.wizardField}>
          <span className={styles.wizardFieldTitle}>1. 选择工单模板</span>
          <div className={styles.templateGrid} role="group" aria-label="工单模板">
            <button
              type="button"
              className={styles.templateCard}
              aria-pressed={template === "evidence_table"}
              onClick={() => setTemplate("evidence_table")}
            >
              <strong>跨篇可回原页证据表</strong>
              <small>最多 12 篇 × 3 列，逐格核对原文页码并标出缺口</small>
            </button>
            <button
              type="button"
              className={styles.templateCard}
              aria-pressed={template === "delta_digest"}
              onClick={() => setTemplate("delta_digest")}
            >
              <strong>变更摘要</strong>
              <small>追踪新增论文、补齐原文与待核对记录的增量变化</small>
            </button>
          </div>
        </div>

        <div className={styles.wizardField}>
          <label htmlFor="work-title-input">工单名称</label>
          <input
            id="work-title-input"
            className={styles.textInput}
            placeholder={
              template === "evidence_table"
                ? "例如：核心方法与实验设定对照"
                : "例如：本周新入库文献变更摘要"
            }
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>

        <div className={styles.wizardField}>
          <label htmlFor="work-intent-input">目标说明（选填）</label>
          <textarea
            id="work-intent-input"
            className={styles.textArea}
            placeholder="补充你最想厘清的问题或对比重点，保持简洁即可…"
            maxLength={600}
            value={intent}
            onChange={(event) => setIntent(event.target.value)}
          />
        </div>

        {!isTable ? (
          <div className={styles.wizardField}>
            <span className={styles.wizardFieldTitle}>2. 选择已启用的订阅</span>
            {watches.length ? (
              <Select
                fullWidth
                size="sm"
                aria-label="选择已启用的订阅"
                value={watch?.id ?? ""}
                onChange={(event) => setWatchId(event.target.value)}
              >
                {!watch && <option value="">请重新选择订阅</option>}
                {watches.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} · {w.pendingDeltaCount} 条变更
                  </option>
                ))}
              </Select>
            ) : (
              <span className="muted">
                {watchesRes.error
                  ? "订阅读取失败，请刷新后重试。"
                  : !watchesRes.data
                    ? "正在读取订阅…"
                    : "请先在「订阅」中创建或启用一个跟进范围。"}
              </span>
            )}
            <small className="muted">
              使用本地变更记录，不调用外部模型。交付后会将本次差量标为已读。
            </small>
          </div>
        ) : (
          <div className={styles.wizardField}>
            <div className={styles.sectionLabel}>
              <span className={styles.wizardFieldTitle}>
                2. 选择文献范围（已选 {selectedPaperIds.length} / {MAX_EVIDENCE_PAPERS}{" "}
                篇）
              </span>
            </div>
            <input
              type="search"
              className={styles.textInput}
              placeholder="筛选我的文献…"
              aria-label="筛选我的文献"
              value={paperSearch}
              onChange={(event) => setPaperSearch(event.target.value)}
            />
            <div className={styles.paperPickList}>
              {papersRes.error ? (
                <div className={styles.emptyState} role="alert">
                  文献读取失败，请刷新后重试。
                </div>
              ) : !papersRes.data ? (
                <div className={styles.emptyState}>正在加载文献库…</div>
              ) : filteredPapers.length === 0 ? (
                <div className={styles.emptyState}>未匹配到文献</div>
              ) : (
                filteredPapers.slice(0, 60).map((item) => {
                  const checked = selectedPaperIds.includes(item.id);
                  return (
                    <label key={item.id} className={styles.paperPickRow}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePaper(item.id)}
                      />
                      <span className="truncate flex-1" title={item.title}>
                        {item.title}
                      </span>
                      <small className="muted shrink-0">
                        {item.pdfStatus === "ready" ? "PDF" : "摘要"}
                      </small>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        )}

        {template === "evidence_table" && (
          <div className={styles.wizardField}>
            <div className={styles.sectionLabel}>
              <span className={styles.wizardFieldTitle}>
                3. 关注维度（最多 {MAX_EVIDENCE_COLUMNS} 列）
              </span>
              {columns.length < MAX_EVIDENCE_COLUMNS && (
                <button
                  type="button"
                  className={styles.presetBtn}
                  onClick={() => addColumn()}
                >
                  <Plus size={11} className="inline mr-0.5" aria-hidden="true" />
                  新增维度
                </button>
              )}
            </div>

            <div className={styles.columnDraftList}>
              {columns.map((col, idx) => (
                <div key={col.id} className={styles.columnDraftRow}>
                  <input
                    className={styles.textInput}
                    aria-label={`关注维度 ${idx + 1}`}
                    placeholder={`维度 ${idx + 1}（如：核心方法）`}
                    maxLength={40}
                    value={col.label}
                    onChange={(event) => updateColumn(idx, event.target.value)}
                  />
                  {columns.length > 1 && (
                    <button
                      type="button"
                      className={styles.compactBtn}
                      aria-label={`移除维度 ${idx + 1}`}
                      onClick={() => removeColumn(idx)}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {columns.length < MAX_EVIDENCE_COLUMNS && (
              <div className={styles.presetRow}>
                {PRESET_EVIDENCE_COLUMNS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={styles.presetBtn}
                    onClick={() => addColumn(preset)}
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {isTable && (
          <div className={styles.sectionBox} data-work-budget-preview="true">
            <div className={styles.sectionLabel}>
              <span>范围与调用预算预览</span>
              <span>{allowExternalModel ? "已允许外部模型" : "仅本地整理"}</span>
            </div>
            <div className={styles.itemMeta}>
              <span>文献：{selectedPaperIds.length} 篇</span>
              {template === "evidence_table" && (
                <span>· 维度：{columns.filter((c) => c.label.trim()).length} 列</span>
              )}
              <span>· 预算上限：{allowExternalModel ? maxCalls : 0} 次调用</span>
            </div>

            {allowExternalModel && (
              <div className={styles.switchRow}>
                <span>工单调用上限（最多 32,000 Token）</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_EVIDENCE_PAPERS}
                  aria-label="工单调用上限"
                  className={styles.textInput}
                  style={{ width: 84 }}
                  value={maxCalls}
                  onChange={(event) =>
                    setMaxCalls(
                      Math.max(
                        1,
                        Math.min(
                          MAX_EVIDENCE_PAPERS,
                          Math.trunc(Number(event.target.value)),
                        ),
                      ),
                    )
                  }
                />
              </div>
            )}

            <label className={styles.switchRow}>
              <span>允许使用已配置的外部模型</span>
              <input
                type="checkbox"
                checked={allowExternalModel}
                onChange={(event) => setAllowExternalModel(event.target.checked)}
              />
            </label>

            <label className={styles.switchRow}>
              <span>缺 PDF 时允许保留缺口交付</span>
              <input
                type="checkbox"
                checked={allowDeliveryWithGaps}
                onChange={(event) => setAllowDeliveryWithGaps(event.target.checked)}
              />
            </label>
          </div>
        )}

        {error && (
          <div className={styles.conflictBanner} role="alert">
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className={styles.wizardFooter}>
        <button
          type="button"
          className={styles.compactBtn}
          disabled={submitting}
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="button"
          className={`${styles.compactBtn} ${styles.compactBtnPrimary}`}
          disabled={submitting || (isTable ? selectedPaperIds.length === 0 : !watch)}
          data-work-create-submit="true"
          onClick={() => void handleSubmit()}
        >
          {submitting ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles aria-hidden="true" />
          )}
          <span>{submitting ? "正在发起…" : "确认发起工单"}</span>
        </button>
      </div>
    </div>
  );
}
