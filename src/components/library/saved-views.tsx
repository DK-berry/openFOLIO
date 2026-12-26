"use client";

import { useState } from "react";
import { Bookmark, BookmarkPlus, Check, ChevronDown, Pencil, Trash2 } from "lucide-react";
import useSWR from "swr";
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
import { readStatuses } from "./library-management";
import { SORT_FIELD_OPTIONS } from "./library-query";
import { scopedRequest } from "./library-session";
import styles from "./library.module.css";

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
  return (
    <Select
      fullWidth={narrow}
      active={value !== "all"}
      aria-label="按星级筛选"
      wrapperClassName={narrow ? undefined : styles.filterSelectWrap}
      selectClassName={narrow ? undefined : styles.filterSelectImportance}
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        onChange(next === "all" || next === "2+" ? next : (Number(next) as PaperImportance));
      }}
    >
      <option value="all">全部星级</option>
      <option value="2+">两星以上（{counts[2] + counts[3]}）</option>
      {PAPER_IMPORTANCE_OPTIONS.map(({ value, stars, label }) => (
        <option key={value} value={value}>
          {stars} {label}（{counts[value]}）
        </option>
      ))}
    </Select>
  );
}

type Edit =
  { action: "create" } | { action: "rename" | "update" | "delete"; view: SavedView };

const titles = {
  create: "保存为常用视图",
  rename: "重命名视图",
  update: "更新视图条件",
  delete: "删除视图",
};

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
  const summary = (c: LibraryCriteria) =>
    [
      c.query && "「" + c.query + "」",
      c.collectionFilter &&
        (collections.find((g) => g.id === c.collectionFilter)?.name ?? "分组不可用"),
      c.directionFilter &&
        (directions.find((d) => d.id === c.directionFilter)?.name ?? "类别不可用"),
      c.yearFilter !== "all" && c.yearFilter + " 年",
      c.importanceFilter === "2+"
        ? "两星以上"
        : c.importanceFilter !== "all" && c.importanceFilter + " 星",
      readStatuses.find(([value]) => c.statusFilter === value)?.[1],
      c.pdfFilter !== "all" && (c.pdfFilter === "ready" ? "已有 PDF" : "未下载"),
      (c.sortField !== "saved" || c.sortDir !== "desc") &&
        SORT_FIELD_OPTIONS.find(([field]) => field === c.sortField)?.[1] +
          (c.sortDir === "asc" ? "升序" : "降序"),
    ]
      .filter(Boolean)
      .join(" · ");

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
      setError(cause instanceof Error ? cause.message : "无法保存，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.savedBar} data-active-saved-view={active?.id}>
      <button
        className={styles.filterTrigger}
        type="button"
        aria-label="常用视图"
        aria-haspopup="dialog"
        data-active={Boolean(active)}
        title={active?.name}
        onClick={() => setOpen(true)}
      >
        <Bookmark size={14} />
        <span className={styles.triggerLabel}>{active?.name ?? "常用视图"}</span>
        <ChevronDown size={12} />
      </button>
      {modified && <span className="muted">条件已修改</span>}
      {modified && canSave && (
        <button
          className={styles.clearAllBtn}
          disabled={disabled}
          onClick={() => begin({ action: "update", view: active })}
        >
          更新视图条件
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
          {active ? "另存为新视图" : "保存为视图"}
        </button>
      )}
      {open && (
        <Dialog title="常用视图" close={() => setOpen(false)}>
          <div className={styles.viewList}>
            <button className={styles.menuItem} onClick={() => apply(null)}>
              全部文献
            </button>
            {views.error ? (
              <button className="secondary" onClick={() => void views.mutate()}>
                未能读取视图，重试
              </button>
            ) : !views.data ? (
              <p className="muted">正在读取…</p>
            ) : !views.data.length ? (
              <p className="muted">选择筛选条件后，点「保存为视图」即可在这里复用。</p>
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
                    aria-label={"打开视图「" + view.name + "」"}
                    onClick={() => apply(view.id)}
                  >
                    <span>
                      <strong>{view.name}</strong>
                      <small>{summary(view.criteria)}</small>
                    </span>
                    {view.id === active?.id && <Check size={14} />}
                    <span className={styles.menuItemCount}>{view.matchCount} 篇</span>
                  </button>
                  <button
                    className={styles.menuIconBtn}
                    title="重命名视图"
                    aria-label={"重命名视图「" + view.name + "」"}
                    onClick={() => begin({ action: "rename", view })}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    className={styles.menuIconBtn}
                    title="删除视图"
                    aria-label={"删除视图「" + view.name + "」"}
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
              <p>确认删除「{edit.view.name}」？只移除视图，论文和附件都会保留。</p>
            ) : edit.action === "update" ? (
              <p>用当前条件替换「{edit.view.name}」的筛选和排序？</p>
            ) : (
              <label>
                视图名称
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
                  当前匹配 {count} 篇。只保存条件，新收藏、改星或阅读后自动更新。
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
                取消
              </button>
              <button
                type="submit"
                className={edit.action === "delete" ? "danger" : "primary"}
                disabled={busy || !name.trim()}
              >
                {edit.action === "delete" ? "删除视图" : "保存"}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </div>
  );
}
