"use client";
import { SmartTruncate } from "../ui/tooltip";

import { useState } from "react";
import { Bookmark, BookmarkPlus, Check, ChevronDown, Pencil, Trash2 } from "lucide-react";
import useSWR from "swr";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import {
  PAPER_IMPORTANCE_OPTIONS,
  type PaperCollection,
  type Direction,
  type PaperImportance,
} from "@/shared";
import {
  countedView,
  defaultCriteria,
  sameCriteria,
  viewId,
  type ImportanceFilter,
  type LibraryCriteria,
  type SavedView,
} from "@/shared/library-views";
import { Dialog } from "../ui/feedback";
import { Select } from "../ui/select";
import { READ_STATUS_KEYS } from "./library-management";
import { scopedRequest } from "./library-session";
import styles from "./library.module.css";

const SORT_FIELD_KEYS: Record<
  LibraryCriteria["sortField"],
  "sortSaved" | "sortImportance" | "sortYear" | "sortDirection" | "sortTitle"
> = {
  saved: "sortSaved",
  importance: "sortImportance",
  year: "sortYear",
  direction: "sortDirection",
  title: "sortTitle",
};

export function ImportanceFilterSelect({
  narrow,
  counts,
  value,
  onChange,
}: {
  narrow?: boolean;
  counts: Record<PaperImportance, number>;
  value: ImportanceFilter;
  onChange: (value: ImportanceFilter) => void;
}) {
  const t = useT("library");
  const tCore = useT("core");
  const importanceLabel = (rating: PaperImportance) =>
    tCore((["reference", "important", "mustRead"] as const)[rating - 1]);
  return (
    <Select
      fullWidth={narrow}
      active={value !== "all"}
      aria-label={t("importanceFilterAria")}
      wrapperClassName={narrow ? undefined : styles.filterSelectWrap}
      selectClassName={narrow ? undefined : styles.filterSelectImportance}
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        onChange(next === "all" || next === "2+" ? next : (Number(next) as PaperImportance));
      }}
    >
      <option value="all">{t("allImportances")}</option>
      <option value="2+">
        {t("twoStarsPlus", { count: counts[2] + counts[3] })}
      </option>
      {PAPER_IMPORTANCE_OPTIONS.map(({ value, stars }) => (
        <option key={value} value={value}>
          {t("starsOption", {
            stars,
            label: importanceLabel(value),
            count: counts[value],
          })}
        </option>
      ))}
    </Select>
  );
}

type Edit =
  { action: "create" } | { action: "rename" | "update" | "delete"; view: SavedView };

export function SavedViews({
  scope,
  active,
  current,
  disabled,
  apply,
  collections,
  directions,
  count,
}: {
  scope: string;
  active?: SavedView;
  current: LibraryCriteria;
  disabled: boolean;
  apply: (id: string | null) => void;
  collections: PaperCollection[];
  directions: Direction[];
  count: number;
}) {
  const t = useT("library");
  const { locale } = useLocale();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<Edit>();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const views = useSWR(
    open ? "/api/library-views#" + scope : null,
    (path) => scopedRequest(scope, path, countedView.array()),
    { shouldRetryOnError: false, dedupingInterval: 0 },
  );
  const modified = active && !sameCriteria(active.criteria, current);
  const canSave = !sameCriteria(defaultCriteria, current);
  const titles = {
    create: t("viewCreateTitle"),
    rename: t("viewRenameTitle"),
    update: t("viewUpdateTitle"),
    delete: t("viewDeleteTitle"),
  };
  const summary = (c: LibraryCriteria) => {
    const statusMatch = READ_STATUS_KEYS.find(
      ([value]) => c.statusFilter === value,
    );
    const sortDirLabel =
      c.sortDir === "asc" ? t("sortAscLabel") : t("sortDescLabel");
    return [
      c.query && (locale === "en-US" ? `“${c.query}”` : `「${c.query}」`),
      c.collectionFilter &&
        (collections.find((g) => g.id === c.collectionFilter)?.name ??
          t("summaryGroupUnavailable")),
      c.directionFilter &&
        (directions.find((d) => d.id === c.directionFilter)?.name ??
          t("summaryDirectionUnavailable")),
      c.yearFilter !== "all" && t("summaryYear", { year: c.yearFilter }),
      c.importanceFilter === "2+"
        ? t("twoStarsPlusLabel")
        : c.importanceFilter !== "all" &&
          t("summaryStars", { stars: c.importanceFilter }),
      statusMatch && t(statusMatch[1]),
      c.pdfFilter !== "all" &&
        (c.pdfFilter === "ready" ? t("pdfReady") : t("pdfNone")),
      (c.sortField !== "saved" || c.sortDir !== "desc") &&
        `${t(SORT_FIELD_KEYS[c.sortField])}${locale === "en-US" ? " " : ""}${sortDirLabel}`,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  function begin(next: Edit) {
    setOpen(false);
    setError("");
    setName(
      next.action === "create"
        ? Array.from(summary(current)).slice(0, 24).join("")
        : next.view.name,
    );
    setEdit(next);
  }

  async function submit(change: Edit) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const base = "/api/library-views";
      if (change.action === "delete") {
        const removed = await scopedRequest(
          scope,
          base + "/" + change.view.id,
          viewId,
          "DELETE",
        );
        if (removed === active?.id) apply(null);
        else setOpen(true);
      } else {
        const saved = await scopedRequest(
          scope,
          change.action === "create" ? base : base + "/" + change.view.id,
          countedView,
          change.action === "create" ? "POST" : "PATCH",
          change.action === "rename"
            ? { name }
            : change.action === "update"
              ? { criteria: current }
              : { name, criteria: current },
        );
        if (change.action !== "rename" || saved.id === active?.id) apply(saved.id);
        else setOpen(true);
      }
      setEdit(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("saveFailedRetry"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.savedBar} data-active-saved-view={active?.id}>
      <button
        className={styles.filterTrigger}
        type="button"
        aria-label={t("savedViewsAria")}
        aria-haspopup="dialog"
        data-active={Boolean(active)}
        onClick={() => setOpen(true)}
      >
        <Bookmark size={14} />
        <SmartTruncate className={styles.triggerLabel} text={active?.name ?? t("savedViewsTitle")} />
        <ChevronDown size={12} />
      </button>
      {modified && <span className="muted">{t("criteriaModified")}</span>}
      {modified && canSave && (
        <button
          className={styles.clearAllBtn}
          disabled={disabled}
          onClick={() => begin({ action: "update", view: active })}
        >
          {t("updateViewCriteria")}
        </button>
      )}
      {canSave && (
        <button
          type="button"
          className={styles.saveButton}
          disabled={disabled}
          onClick={() => begin({ action: "create" })}
        >
          <BookmarkPlus size={14} />
          {active ? t("saveAsNewView") : t("saveAsView")}
        </button>
      )}
      {open && (
        <Dialog title={t("savedViewsTitle")} close={() => setOpen(false)}>
          <div className={styles.viewList}>
            <button className={styles.menuItem} onClick={() => apply(null)}>
              {t("allPapers")}
            </button>
            {views.error ? (
              <button className="secondary" onClick={() => void views.mutate()}>
                {t("retryLoadViews")}
              </button>
            ) : !views.data ? (
              <p className="muted">{t("loadingViews")}</p>
            ) : !views.data.length ? (
              <p className="muted">{t("savedViewsEmptyHint")}</p>
            ) : (
              views.data.map((view) => (
                <div
                  key={view.id}
                  className={styles.menuGroupRow}
                  data-active={view.id === active?.id}
                >
                  <button
                    className={styles.viewChoice}
                    title={view.name + " · " + summary(view.criteria)}
                    aria-label={t("openViewAria", { name: view.name })}
                    onClick={() => apply(view.id)}
                  >
                    <span>
                      <strong>{view.name}</strong>
                      <small>{summary(view.criteria)}</small>
                    </span>
                    {view.id === active?.id && <Check size={14} />}
                    <span className={styles.menuItemCount}>
                      {t("matchCountPapers", { count: view.matchCount })}
                    </span>
                  </button>
                  <button
                    className={styles.menuIconBtn}
                    title={t("viewRenameTitle")}
                    aria-label={t("renameViewAria", { name: view.name })}
                    onClick={() => begin({ action: "rename", view })}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    className={styles.menuIconBtn}
                    title={t("viewDeleteTitle")}
                    aria-label={t("deleteViewAria", { name: view.name })}
                    onClick={() => begin({ action: "delete", view })}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </div>
        </Dialog>
      )}
      {edit && (
        <Dialog
          title={titles[edit.action]}
          close={() => {
            if (!busy) setEdit(undefined);
          }}
        >
          <form
            className={"fields " + styles.viewEdit}
            onSubmit={(event) => {
              event.preventDefault();
              void submit(edit);
            }}
          >
            {edit.action === "delete" ? (
              <p>{t("deleteViewConfirm", { name: edit.view.name })}</p>
            ) : edit.action === "update" ? (
              <p>{t("updateViewConfirm", { name: edit.view.name })}</p>
            ) : (
              <label>
                {t("viewNameLabel")}
                <input
                  required
                  autoFocus
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {(edit.action === "create" || edit.action === "update") && (
              <div>
                <p>{summary(current)}</p>
                <p className="muted">
                  {t("viewSaveSummaryHint", { count })}
                </p>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            <footer>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setEdit(undefined)}
              >
                {t("cancel")}
              </button>
              <button
                type="submit"
                className={edit.action === "delete" ? "danger" : "primary"}
                disabled={busy || !name.trim()}
              >
                {edit.action === "delete" ? t("viewDeleteTitle") : t("save")}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </div>
  );
}
