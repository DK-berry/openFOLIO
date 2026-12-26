"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Ellipsis,
  Folder,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import {
  PAPER_IMPORTANCE_OPTIONS,
  paperCitation,
  paperCollection,
  type Paper,
  type PaperBatchInput,
  type PaperCollection,
} from "@/shared";
import { request } from "../api";
import { Dialog } from "../ui/feedback";
import { Select } from "../ui/select";
import styles from "./library.module.css";

export const readStatuses = [
  ["unread", "未读"],
  ["reading", "精读中"],
  ["read", "已读"],
  ["archived", "归档"],
] as const;

type CollectionEdit =
  | { action: "create" }
  | { action: "rename" | "delete"; group: PaperCollection };
type BatchChange = Omit<PaperBatchInput, "paperIds">;
type CitationFormat = "bibtex" | "markdown";
const collectionRecord = paperCollection.omit({ paperIds: true });

function CollectionDialog({
  edit,
  close,
  onSaved,
}: {
  edit: CollectionEdit;
  close: () => void;
  onSaved: (id: string, action: CollectionEdit["action"]) => Promise<void>;
}) {
  const [name, setName] = useState(
    edit.action === "create" ? "" : edit.group.name,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const deleting = edit.action === "delete";
  const title = {
    create: "新建分组",
    rename: "重命名分组",
    delete: "删除分组",
  }[edit.action];

  async function submit() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const result =
        edit.action === "create"
          ? await request("/api/collections", paperCollection, "POST", { name })
          : await request(
              `/api/collections/${edit.group.id}`,
              collectionRecord,
              deleting ? "DELETE" : "PATCH",
              deleting ? undefined : { name },
            );
      await onSaved(result.id, edit.action);
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "操作失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      title={title}
      close={() => {
        if (!saving) close();
      }}
    >
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {deleting ? (
          <p className="muted">
            删除「{name}」分组？组内论文仍保留在全部文献中。
          </p>
        ) : (
          <label>
            分组名称
            <input
              required
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button
            type="button"
            className="secondary"
            disabled={saving}
            onClick={close}
          >
            取消
          </button>
          <button
            type="submit"
            className={deleting ? "danger" : "primary"}
            disabled={saving || !name.trim()}
          >
            {deleting ? "删除分组" : "保存"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

export function CollectionMenu({
  groups,
  current,
  total,
  onChange,
  refresh,
}: {
  groups: PaperCollection[];
  current: string;
  total?: number;
  onChange: (id: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<CollectionEdit | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const selected = groups.find(({ id }) => id === current);

  useEffect(() => {
    if (!open) return;
    function onDown(event: MouseEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className={styles.menuWrap}>
      <button
        type="button"
        className={styles.filterTrigger}
        data-active={Boolean(selected)}
        data-filter-control="collection"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="按分组筛选"
        title={selected ? `分组：${selected.name}` : "全部分组"}
        onClick={() => setOpen((value) => !value)}
      >
        <Folder size={13} aria-hidden="true" className={styles.triggerIcon} />
        <span className={styles.triggerLabel}>
          {selected ? selected.name : "全部分组"}
        </span>
        {selected && (
          <span className={styles.triggerCount}>
            {selected.paperIds.length}
          </span>
        )}
        <ChevronDown
          size={13}
          aria-hidden="true"
          className={styles.triggerChevron}
        />
      </button>

      {open && (
        <div
          className={styles.menuPopover}
          role="region"
          aria-label="文献分组"
          data-collection-menu="true"
        >
          <div className={styles.menuList}>
            <button
              type="button"
              className={styles.menuItem}
              aria-pressed={!current}
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
            >
              <span className={styles.menuItemMain}>
                <span className="truncate">全部分组</span>
                {total !== undefined && (
                  <span className={styles.menuItemCount}>{total}</span>
                )}
              </span>
              {!current && <Check size={14} aria-hidden="true" />}
            </button>

            {groups.length > 0 && <div className={styles.menuDivider} />}

            {groups.map((group) => {
              const active = current === group.id;
              return (
                <div
                  key={group.id}
                  className={styles.menuGroupRow}
                  data-active={active}
                >
                  <button
                    type="button"
                    className={styles.menuGroupBtn}
                    aria-pressed={active}
                    onClick={() => {
                      onChange(group.id);
                      setOpen(false);
                    }}
                  >
                    <span className="truncate" title={group.name}>
                      {group.name}
                    </span>
                    <span className={styles.menuItemCount}>
                      {group.paperIds.length}
                    </span>
                    {active && <Check size={13} aria-hidden="true" />}
                  </button>
                  <div className={styles.menuGroupActions}>
                    <button
                      type="button"
                      className={styles.menuIconBtn}
                      aria-label={`重命名「${group.name}」`}
                      title="重命名分组"
                      onClick={() => {
                        setOpen(false);
                        setEdit({ action: "rename", group });
                      }}
                    >
                      <Pencil size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={styles.menuIconBtn}
                      data-danger="true"
                      aria-label={`删除「${group.name}」`}
                      title="删除分组"
                      onClick={() => {
                        setOpen(false);
                        setEdit({ action: "delete", group });
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className={styles.menuFooter}>
            <button
              type="button"
              className={styles.menuCreateBtn}
              onClick={() => {
                setOpen(false);
                setEdit({ action: "create" });
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>新建分组</span>
            </button>
          </div>
        </div>
      )}

      {edit && (
        <CollectionDialog
          edit={edit}
          close={() => setEdit(null)}
          onSaved={async (id, action) => {
            await refresh();
            if (action === "create") onChange(id);
            if (action === "delete" && current === id) onChange("");
          }}
        />
      )}
    </div>
  );
}

function ActionSelect({
  label,
  onChange,
  disabled,
  children,
}: {
  label: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Select
      size="sm"
      wrapperClassName={styles.batchSelectWrap}
      aria-label={label}
      disabled={disabled}
      value=""
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="" disabled>
        {label}
      </option>
      {children}
    </Select>
  );
}

export function PaperGroups({
  groups,
  assigned,
  disabled,
  onFilter,
  onChange,
}: {
  groups: PaperCollection[];
  assigned: PaperCollection[];
  disabled: boolean;
  onFilter: (id: string) => void;
  onChange: (change: BatchChange["collection"]) => void;
}) {
  if (!groups.length) return null;
  const ids = new Set(assigned.map(({ id }) => id));
  return (
    <div className={styles.paperGroups}>
      {assigned.map(({ id, name }) => (
        <button
          key={id}
          type="button"
          className={styles.cardGroupChip}
          onClick={() => onFilter(id)}
          title={`按分组「${name}」筛选`}
        >
          <Folder size={11} aria-hidden="true" />
          <span className="truncate">{name}</span>
        </button>
      ))}
      <ActionSelect
        label="分组"
        disabled={disabled}
        onChange={(id) =>
          onChange({ id, action: ids.has(id) ? "remove" : "add" })
        }
      >
        {groups.map(({ id, name }) => (
          <option key={id} value={id}>
            {ids.has(id) ? "移出" : "移入"}「{name}」
          </option>
        ))}
      </ActionSelect>
    </div>
  );
}

export function BatchBar({
  count,
  warnings,
  groups,
  disabled,
  onChange,
  onExport,
  onClear,
}: {
  count: number;
  warnings: number;
  groups: PaperCollection[];
  disabled: boolean;
  onChange: (changes: BatchChange) => void;
  onExport: (format: CitationFormat) => void;
  onClear: () => void;
}) {
  return (
    <div className={styles.batchBar} role="group" aria-label="批量管理">
      <span className={styles.batchCount} role="status">
        已选 <strong>{count}</strong> 篇
        {warnings > 0 && (
          <span style={{ color: "var(--orange)" }}> · {warnings} 篇有更新</span>
        )}
      </span>
      <ActionSelect
        label="改星级"
        disabled={disabled}
        onChange={(value) =>
          onChange({ importance: Number(value) as Paper["importance"] })
        }
      >
        {PAPER_IMPORTANCE_OPTIONS.map(({ value, stars, label }) => (
          <option key={value} value={value}>
            {stars} {label}
          </option>
        ))}
      </ActionSelect>
      <ActionSelect
        label="改阅读状态"
        disabled={disabled}
        onChange={(value) =>
          onChange({ readStatus: value as Paper["readStatus"] })
        }
      >
        {readStatuses.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </ActionSelect>
      <ActionSelect
        label="调整分组"
        disabled={disabled || !groups.length}
        onChange={(value) => {
          const action = value.startsWith("+") ? "add" : "remove";
          onChange({ collection: { id: value.slice(1), action } });
        }}
      >
        <optgroup label="移入分组">
          {groups.map(({ id, name }) => (
            <option key={id} value={`+${id}`}>
              {name}
            </option>
          ))}
        </optgroup>
        <optgroup label="移出分组">
          {groups.map(({ id, name }) => (
            <option key={id} value={`-${id}`}>
              {name}
            </option>
          ))}
        </optgroup>
      </ActionSelect>
      <ActionSelect
        label="导出引用"
        disabled={disabled}
        onChange={(format) => onExport(format as CitationFormat)}
      >
        <option value="bibtex">下载 BibTeX</option>
        <option value="markdown">下载 Markdown</option>
      </ActionSelect>
      <button type="button" className={styles.batchClearBtn} onClick={onClear}>
        取消选择
      </button>
    </div>
  );
}

export function PaperActions({
  disabled,
  groups,
  assignedIds,
  onOpenRelated,
  onReview,
  onAsk,
  onDownload,
  onUpload,
  directions,
  assignedDirections,
  onDirection,
  onAddReadingList,
  onCopy,
  onToggleGroup,
  onRemove,
}: {
  disabled: boolean;
  groups?: PaperCollection[];
  assignedIds?: ReadonlySet<string>;
  onOpenRelated?: () => void;
  onReview?: () => void;
  onAsk?: () => void;
  onDownload?: () => void;
  onUpload?: () => void;
  directions?: { id: string; name: string }[];
  assignedDirections?: string[];
  onDirection?: (id: string) => void;
  onAddReadingList?: () => void;
  onCopy: () => void;
  onToggleGroup?: (change: BatchChange["collection"]) => void;
  onRemove: () => void;
}) {
  return (
    <label className={styles.iconSelect} title="更多操作">
      <Ellipsis aria-hidden="true" />
      <select
        aria-label="论文操作"
        value=""
        disabled={disabled}
        onChange={(event) => {
          const val = event.target.value;
          if (val === "review") onReview?.();
          else if (val === "ask") onAsk?.();
          else if (val === "download") onDownload?.();
          else if (val === "upload") onUpload?.();
          else if (val.startsWith("direction:")) onDirection?.(val.slice(10));
          else if (val === "related") onOpenRelated?.();
          else if (val === "reading_list") onAddReadingList?.();
          else if (val === "copy") onCopy();
          else if (val === "remove") onRemove();
          else if (val.startsWith("group:") && onToggleGroup) {
            const id = val.slice("group:".length);
            onToggleGroup({
              id,
              action: assignedIds?.has(id) ? "remove" : "add",
            });
          }
        }}
      >
        <option disabled value="">
          论文操作
        </option>
        {onReview && <option value="review">版本与修订</option>}
        {onAsk && <option value="ask">问这篇</option>}
        {onDownload && <option value="download">获取 PDF</option>}
        {onUpload && <option value="upload">上传 PDF</option>}
        {onOpenRelated && <option value="related">引文脉络</option>}
        {onAddReadingList && <option value="reading_list">加入精读清单</option>}
        <option value="copy">复制 BibTeX</option>
        {directions && directions.length > 0 && (
          <optgroup label="归类方向">
            {directions.map(({ id, name }) => (
              <option key={id} value={"direction:" + id}>
                {assignedDirections?.includes(id) ? "移出" : "加入"}「{name}」
              </option>
            ))}
          </optgroup>
        )}
        {groups && groups.length > 0 && onToggleGroup && (
          <optgroup label="分组管理">
            {groups.map(({ id, name }) => (
              <option key={id} value={`group:${id}`}>
                {assignedIds?.has(id) ? "移出" : "移入"}「{name}」
              </option>
            ))}
          </optgroup>
        )}
        <option value="remove">移出收藏</option>
      </select>
    </label>
  );
}

export async function copyBibtex(paperId: string) {
  const citation = request("/api/papers/batch/export", paperCitation, "POST", {
    paperIds: [paperId],
    format: "bibtex",
  });
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": citation.then(
          ({ content }) => new Blob([content], { type: "text/plain" }),
        ),
      }),
    ]);
  } else {
    await navigator.clipboard.writeText((await citation).content);
  }
}

export async function downloadCitations(
  paperIds: string[],
  format: CitationFormat,
) {
  const { content } = await request(
    "/api/papers/batch/export",
    paperCitation,
    "POST",
    { paperIds, format },
  );
  const url = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download =
    format === "bibtex" ? "folio-citations.bib" : "folio-citations.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
