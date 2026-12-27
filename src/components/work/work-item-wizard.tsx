"use client";

import { useWorkT } from "./messages";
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
  workLabels,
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
  const t = useWorkT();
  const { PRESET_EVIDENCE_COLUMNS } = workLabels(t);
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
        setError(t("maxPapers", { value: MAX_EVIDENCE_PAPERS }));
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
      setError(t("chooseWatch"));
      return;
    }
    if (isTable && selectedPaperIds.length === 0) {
      setError(t("minPapers"));
      return;
    }
    const validCols = columns.filter((c) => c.label.trim().length > 0);
    if (template === "evidence_table" && validCols.length === 0) {
      setError(t("minColumns"));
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
            ? t("tableTitle", { count: selectedPaperIds.length })
            : t("digestTitle", { value: watch?.name ?? "" })),
        intent:
          intent.trim() ||
          (template === "evidence_table"
            ? t("tableIntent")
            : t("digestIntent")),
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
      setError(err instanceof Error ? err.message : t("startFailed"));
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
          <span>{t("backToTasks")}</span>
        </button>
        <strong className={styles.topBarTitle}>{t("newResearchTask")}</strong>
      </div>

      <div className={styles.scrollBody}>
        <div className={styles.wizardField}>
          <span className={styles.wizardFieldTitle}>{t("selectTemplate")}</span>
          <div className={styles.templateGrid} role="group" aria-label={t("template")}>
            <button
              type="button"
              className={styles.templateCard}
              aria-pressed={template === "evidence_table"}
              onClick={() => setTemplate("evidence_table")}
            >
              <strong>{t("sourceTable")}</strong>
              <small>{t("tableHint")}</small>
            </button>
            <button
              type="button"
              className={styles.templateCard}
              aria-pressed={template === "delta_digest"}
              onClick={() => setTemplate("delta_digest")}
            >
              <strong>{t("changesDigest")}</strong>
              <small>{t("digestHint")}</small>
            </button>
          </div>
        </div>

        <div className={styles.wizardField}>
          <label htmlFor="work-title-input">{t("taskName")}</label>
          <input
            id="work-title-input"
            className={styles.textInput}
            placeholder={
              template === "evidence_table"
                ? t("taskNameHint")
                : t("digestNameHint")
            }
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>

        <div className={styles.wizardField}>
          <label htmlFor="work-intent-input">{t("intent")}</label>
          <textarea
            id="work-intent-input"
            className={styles.textArea}
            placeholder={t("intentHint")}
            maxLength={600}
            value={intent}
            onChange={(event) => setIntent(event.target.value)}
          />
        </div>

        {!isTable ? (
          <div className={styles.wizardField}>
            <span className={styles.wizardFieldTitle}>{t("selectWatch")}</span>
            {watches.length ? (
              <Select
                fullWidth
                size="sm"
                aria-label={t("activeWatch")}
                value={watch?.id ?? ""}
                onChange={(event) => setWatchId(event.target.value)}
              >
                {!watch && <option value="">{t("reselectWatch")}</option>}
                {watches.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} · {t("changeTotal", { count: w.pendingDeltaCount })}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="muted">
                {watchesRes.error
                  ? t("refreshWatch")
                  : !watchesRes.data
                    ? t("fetchingWatches")
                    : t("enableWatch")}
              </span>
            )}
            <small className="muted">
              {t("localDigest")}
            </small>
          </div>
        ) : (
          <div className={styles.wizardField}>
            <div className={styles.sectionLabel}>
              <span className={styles.wizardFieldTitle}>
                {t("selectPapers", { value: selectedPaperIds.length, other: MAX_EVIDENCE_PAPERS })}
              </span>
            </div>
            <input
              type="search"
              className={styles.textInput}
              placeholder={t("filterHint")}
              aria-label={t("filterLibrary")}
              value={paperSearch}
              onChange={(event) => setPaperSearch(event.target.value)}
            />
            <div className={styles.paperPickList}>
              {papersRes.error ? (
                <div className={styles.emptyState} role="alert">
                  {t("papersFailed")}
                </div>
              ) : !papersRes.data ? (
                <div className={styles.emptyState}>{t("loadingLibrary")}</div>
              ) : filteredPapers.length === 0 ? (
                <div className={styles.emptyState}>{t("noMatch")}</div>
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
                        {item.pdfStatus === "ready" ? "PDF" : t("abstract")}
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
                {t("selectColumns", { value: MAX_EVIDENCE_COLUMNS })}
              </span>
              {columns.length < MAX_EVIDENCE_COLUMNS && (
                <button
                  type="button"
                  className={styles.presetBtn}
                  onClick={() => addColumn()}
                >
                  <Plus size={11} className="inline mr-0.5" aria-hidden="true" />
                  {t("addColumn")}
                </button>
              )}
            </div>

            <div className={styles.columnDraftList}>
              {columns.map((col, idx) => (
                <div key={col.id} className={styles.columnDraftRow}>
                  <input
                    className={styles.textInput}
                    aria-label={t("column", { value: idx + 1 })}
                    placeholder={t("columnHint", { value: idx + 1 })}
                    maxLength={40}
                    value={col.label}
                    onChange={(event) => updateColumn(idx, event.target.value)}
                  />
                  {columns.length > 1 && (
                    <button
                      type="button"
                      className={styles.compactBtn}
                      aria-label={t("removeColumn", { value: idx + 1 })}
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
              <span>{t("scopeBudget")}</span>
              <span>{allowExternalModel ? t("externalEnabled") : t("local")}</span>
            </div>
            <div className={styles.itemMeta}>
              <span>{t("papersLabel", { value: selectedPaperIds.length })}</span>
              {template === "evidence_table" && (
                <span>{t("columnsLabel", { value: columns.filter((c) => c.label.trim()).length })}</span>
              )}
              <span>{t("budgetLabel", { value: allowExternalModel ? maxCalls : 0 })}</span>
            </div>

            {allowExternalModel && (
              <div className={styles.switchRow}>
                <span>{t("budgetLimit")}</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_EVIDENCE_PAPERS}
                  aria-label={t("callLimit")}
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
              <span>{t("allowExternal")}</span>
              <input
                type="checkbox"
                checked={allowExternalModel}
                onChange={(event) => setAllowExternalModel(event.target.checked)}
              />
            </label>

            <label className={styles.switchRow}>
              <span>{t("allowGaps")}</span>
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
          {t("cancel")}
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
          <span>{submitting ? t("creating") : t("startTask")}</span>
        </button>
      </div>
    </div>
  );
}
