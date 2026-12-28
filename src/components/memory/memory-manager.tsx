"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Brain,
  CheckCircle2,
  ChevronRight,
  Download,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { z } from "zod";
import {
  memoryCategory,
  memorySuggestion,
  researchMemory,
  type ResearchMemory,
} from "@/shared/research-memory";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";
import {
  ApiFault,
  LibraryChanged,
  downloadLibraryFile,
  libraryFetch,
  request,
  useResource,
} from "../api";
import { useDesk } from "../desk/provider";
import { LoadError, Loading, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  getMemoryCategoryLabel,
  MemorySuggestionBar,
  useSuggestionDraft,
} from "./memory-suggestion-bar";
import { notifySuggestionChange, suggestionUpdates } from "./suggestion-updates";
import styles from "./memory.module.css";

const memoryStateSchema = z.object({
  autoLearn: z.boolean(),
  items: z.array(researchMemory),
  suggestions: z.array(memorySuggestion),
  promptPreview: z.string(),
});

const okSchema = z.object({ ok: z.boolean() });
const settingsSchema = z.object({ ok: z.boolean(), autoLearn: z.boolean() });

type FilterCategory = "all" | ResearchMemory["category"];

const CATEGORIES = memoryCategory.options;

export type MemoryManagerProps = {
  variant?: "settings" | "drawer";
  onBack?: () => void;
};

export function MemoryManager(props: MemoryManagerProps) {
  const { session } = useDesk();
  return (
    <LazyScope ns="memory" fallback={<Loading />}>
      <MemoryManagerBody key={session} {...props} />
    </LazyScope>
  );
}

function MemoryManagerBody({
  variant = "settings",
  onBack,
}: MemoryManagerProps) {
  const t = useT("memory");
  const toast = useToast();
  const { data, error, mutate } = useResource("/api/memory", memoryStateSchema);
  // A failed refresh replaces the controls with LoadError. Keep the draft
  // here until the same session confirms which suggestion IDs still exist.
  const draftState = useSuggestionDraft();
  const [draft, setDraft] = draftState;
  if (
    draft &&
    (error instanceof LibraryChanged ||
      (error instanceof ApiFault && error.fault.status === 403) ||
      (data && !data.suggestions.some((item) => item.id === draft.id)))
  ) {
    setDraft(null);
  }

  useEffect(() => {
    // A notification can supersede an in-flight first GET, even when the
    // list was empty. SWR discards the older response after mutate().
    const channel = suggestionUpdates();
    const refresh = () => void mutate();
    channel?.addEventListener("message", refresh);
    return () => channel?.removeEventListener("message", refresh);
  }, [mutate]);

  const sourceLabels: Record<ResearchMemory["source"], string> = {
    manual: t("sourceManual"),
    steward_chat: t("sourceStewardChat"),
    triage_feedback: t("sourceTriageFeedback"),
    library_rating: t("sourceLibraryRating"),
  };

  const [filter, setFilter] = useState<FilterCategory>("all");
  const [adding, setAdding] = useState(false);
  const [newCategory, setNewCategory] =
    useState<ResearchMemory["category"]>("direction");
  const [newContent, setNewContent] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] =
    useState<ResearchMemory["category"]>("direction");
  const [editContent, setEditContent] = useState("");
  const [editRevision, setEditRevision] = useState<number | undefined>();
  const [busy, setBusy] = useState(false);
  const [undoItem, setUndoItem] = useState<{
    id: string;
    content: string;
  } | null>(null);

  useEffect(() => {
    if (!undoItem) return;
    const timer = window.setTimeout(() => setUndoItem(null), 6000);
    return () => window.clearTimeout(timer);
  }, [undoItem]);

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const counts = useMemo(() => {
    const map: Record<FilterCategory, number> = {
      all: items.length,
      direction: 0,
      method: 0,
      dislike: 0,
      venue: 0,
      reading_style: 0,
    };
    for (const item of items) map[item.category] += 1;
    return map;
  }, [items]);

  const visibleItems = useMemo(() => {
    if (filter === "all") return items;
    return items.filter((item) => item.category === filter);
  }, [filter, items]);

  async function exportMemory() {
    if (busy) return;
    setBusy(true);
    try {
      await downloadLibraryFile("/api/memory/export", "research-memory.md");
    } catch {
      toast(t("exportFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutoLearn() {
    if (!data || busy) return;
    setBusy(true);
    try {
      const next = await request(
        "/api/memory/settings",
        settingsSchema,
        "PUT",
        { autoLearn: !data.autoLearn },
      );
      notifySuggestionChange();
      await mutate();
      toast(
        next.autoLearn
          ? t("autoLearnEnabledToast")
          : t("autoLearnPausedToast"),
      );
    } catch {
      toast(t("autoLearnFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd() {
    const content = newContent.trim();
    if (!content || busy) return;
    setBusy(true);
    try {
      await request("/api/memory", researchMemory, "POST", {
        category: newCategory,
        content,
      });
      setNewContent("");
      setAdding(false);
      await mutate();
      toast(t("addedMemoryToast"));
    } catch (err) {
      toast(
        err instanceof Error && err.message
          ? err.message
          : t("addMemoryFailedToast"),
        true,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit(id: string) {
    const content = editContent.trim();
    if (!content || busy) return;
    const currentItem = items.find((entry) => entry.id === id);
    const revisionToSend = editRevision ?? currentItem?.revision;
    setBusy(true);
    try {
      const response = await libraryFetch(
        `/api/memory/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            category: editCategory,
            content,
            ...(typeof revisionToSend === "number"
              ? { expectedRevision: revisionToSend }
              : {}),
          }),
        },
      );
      if (!response.ok) {
        const isConflict =
          response.status === 409 ||
          response.status === 412 ||
          response.status === 428;
        let msg = isConflict ? t("conflictToast") : t("saveEditFailedToast");
        try {
          const errJson = (await response.json()) as {
            error?: { message?: string };
          };
          if (!isConflict && errJson?.error?.message) {
            msg = errJson.error.message;
          }
        } catch {
          // Use fallback conflict/error message
        }
        toast(msg, true);
        // Preserve draft while refreshing server revision so user can immediately save again
        const refreshed = await mutate();
        const latest = refreshed?.items.find((entry) => entry.id === id);
        if (latest && typeof latest.revision === "number") {
          setEditRevision(latest.revision);
        }
        return;
      }
      researchMemory.parse(await response.json());
      setEditingId(null);
      setEditRevision(undefined);
      await mutate();
      toast(t("updatedMemoryToast"));
    } catch (err) {
      toast(
        err instanceof Error && err.message
          ? err.message
          : t("saveEditFailedToast"),
        true,
      );
      const refreshed = await mutate();
      const latest = refreshed?.items.find((entry) => entry.id === id);
      if (latest && typeof latest.revision === "number") {
        setEditRevision(latest.revision);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleEnabled(item: ResearchMemory) {
    if (busy) return;
    setBusy(true);
    try {
      await request(
        `/api/memory/${encodeURIComponent(item.id)}`,
        researchMemory,
        "PATCH",
        { enabled: !item.enabled },
      );
      await mutate();
    } catch {
      toast(t("toggleFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleForget(item: ResearchMemory) {
    if (busy) return;
    setBusy(true);
    try {
      await request(
        `/api/memory/${encodeURIComponent(item.id)}`,
        okSchema,
        "DELETE",
      );
      await mutate();
      setUndoItem({ id: item.id, content: item.content });
    } catch {
      toast(t("forgetFailedToast"), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleUndoForget() {
    if (!undoItem || busy) return;
    const target = undoItem;
    setBusy(true);
    try {
      await request("/api/memory/restore", okSchema, "POST", { id: target.id });
      setUndoItem(null);
      await mutate();
      toast(t("restoredMemoryToast"));
    } catch {
      setUndoItem(null);
      toast(t("restoreExpiredToast"), true);
    } finally {
      setBusy(false);
    }
  }

  const bodyContent = error ? (
    <LoadError retry={() => void mutate()} />
  ) : !data ? (
    <Loading />
  ) : (
    <>
      {variant === "drawer" && (
        <div className={styles.drawerControlsRow}>
          <label className={styles.autoLearnPill}>
            <span>{t("autoLearnShort")}</span>
            <button
              type="button"
              role="switch"
              className="switch"
              aria-label={t("autoLearnAria")}
              aria-checked={data.autoLearn}
              disabled={busy}
              data-memory-autolearn="true"
              onClick={() => void toggleAutoLearn()}
            />
          </label>
          <button
            type="button"
            className={`secondary ${styles.miniBtn}`}
            data-memory-add-toggle="true"
            onClick={() => setAdding((prev) => !prev)}
          >
            <Plus size={13} aria-hidden="true" />
            {t("addMemory")}
          </button>
        </div>
      )}

      <div
        className={styles.filterRow}
        role="group"
        aria-label={t("filterByCategoryAria")}
      >
        <button
          type="button"
          className={styles.filterChip}
          aria-pressed={filter === "all"}
          onClick={() => setFilter("all")}
        >
          <span>{t("filterAll")}</span>
          <span className={styles.filterCount}>{counts.all}</span>
        </button>
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            className={styles.filterChip}
            aria-pressed={filter === cat}
            data-memory-filter={cat}
            onClick={() => setFilter(cat)}
          >
            <span>{getMemoryCategoryLabel(cat, t)}</span>
            <span className={styles.filterCount}>{counts[cat]}</span>
          </button>
        ))}
      </div>

      {adding && (
        <form
          className={styles.composerBox}
          data-memory-add-form="true"
          onSubmit={(event) => {
            event.preventDefault();
            void handleAdd();
          }}
        >
          <div className={styles.composerRow}>
            <Select
              size="md"
              aria-label={t("selectCategoryAria")}
              value={newCategory}
              onChange={(event) =>
                setNewCategory(memoryCategory.parse(event.target.value))
              }
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {getMemoryCategoryLabel(cat, t)}
                </option>
              ))}
            </Select>
            <input
              aria-label={t("inputContentAria")}
              className={styles.textInput}
              maxLength={300}
              placeholder={t("inputPlaceholder")}
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
            />
          </div>
          <div className={styles.composerActions}>
            <button
              type="button"
              className={`secondary ${styles.miniBtn}`}
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setNewContent("");
              }}
            >
              {t("cancel")}
            </button>
            <button
              type="submit"
              className={`primary ${styles.miniBtn}`}
              disabled={busy || !newContent.trim()}
              data-memory-add-submit="true"
            >
              {t("saveMemory")}
            </button>
          </div>
        </form>
      )}

      <MemorySuggestionBar
        suggestions={data.suggestions}
        draftState={draftState}
        onResolved={() => void mutate()}
      />

      {visibleItems.length === 0 ? (
        <p className="muted py-4 text-center">
          {items.length === 0 ? t("emptyAll") : t("emptyFiltered")}
        </p>
      ) : (
        <div className={styles.memoryList} data-memory-list="true">
          {visibleItems.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <article
                key={item.id}
                className={styles.memoryCard}
                data-memory-item={item.id}
                data-enabled={item.enabled ? "true" : "false"}
              >
                {isEditing ? (
                  <form
                    className="flex flex-col gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleSaveEdit(item.id);
                    }}
                  >
                    <div className={styles.composerRow}>
                      <Select
                        size="md"
                        aria-label={t("editCategoryAria")}
                        value={editCategory}
                        onChange={(event) =>
                          setEditCategory(
                            memoryCategory.parse(event.target.value),
                          )
                        }
                      >
                        {CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {getMemoryCategoryLabel(cat, t)}
                          </option>
                        ))}
                      </Select>
                      <input
                        aria-label={t("editContentAria")}
                        className={styles.textInput}
                        maxLength={300}
                        value={editContent}
                        onChange={(event) => setEditContent(event.target.value)}
                      />
                    </div>
                    <div className={styles.composerActions}>
                      <button
                        type="button"
                        className={`secondary ${styles.miniBtn}`}
                        disabled={busy}
                        onClick={() => setEditingId(null)}
                      >
                        {t("cancel")}
                      </button>
                      <button
                        type="submit"
                        className={`primary ${styles.miniBtn}`}
                        disabled={busy || !editContent.trim()}
                        data-memory-edit-save={item.id}
                      >
                        {t("saveChanges")}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className={styles.memoryCardTop}>
                      <span
                        className={styles.catBadge}
                        data-cat={item.category}
                      >
                        {getMemoryCategoryLabel(item.category, t)}
                      </span>
                      <p className={styles.memoryContent}>
                        {item.category === "dislike"
                          ? item.content.replace(
                              /^(?:不感兴趣|减少关注|Dislike|Avoid)[：:]\s*/i,
                              "",
                            )
                          : item.content}
                      </p>
                    </div>
                    <div className={styles.memoryFooter}>
                      <span className={styles.memoryMeta}>
                        {item.sourceDetail || sourceLabels[item.source]} ·{" "}
                        {item.updatedAt.slice(0, 10)}
                      </span>
                      <div className={styles.memoryActions}>
                        <button
                          type="button"
                          role="switch"
                          className="switch"
                          aria-label={t("toggleMemoryAria", {
                            content: item.content,
                          })}
                          aria-checked={item.enabled}
                          disabled={busy}
                          onClick={() => void handleToggleEnabled(item)}
                        />
                        <button
                          type="button"
                          className={styles.textActionBtn}
                          disabled={busy}
                          data-memory-edit-btn={item.id}
                          onClick={() => {
                            setEditingId(item.id);
                            setEditCategory(item.category);
                            setEditContent(item.content);
                            setEditRevision(item.revision);
                          }}
                        >
                          <Pencil aria-hidden="true" />
                          {t("edit")}
                        </button>
                        <button
                          type="button"
                          className={`${styles.textActionBtn} ${styles.textActionDanger}`}
                          disabled={busy}
                          data-memory-forget-btn={item.id}
                          onClick={() => void handleForget(item)}
                        >
                          <Trash2 aria-hidden="true" />
                          {t("forget")}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}

      <div className={styles.footerBar}>
        <details className={styles.previewDetails}>
          <summary>
            <ChevronRight size={13} aria-hidden="true" />
            {t("previewSummary", { count: data.promptPreview.length })}
          </summary>
          <pre className={styles.previewBox} data-memory-prompt-preview="true">
            {data.promptPreview || t("previewEmpty")}
          </pre>
        </details>

        <button
          type="button"
          onClick={exportMemory}
          disabled={busy}
          className={styles.textActionBtn}
          data-memory-export-link="true"
        >
          <Download aria-hidden="true" />
          {t("exportMarkdown")}
        </button>
      </div>
    </>
  );

  const undoBanner = undoItem && (
    <div role="status" className="toast-region">
      <div className={`toast ${styles.undoToast}`}>
        <CheckCircle2 aria-hidden="true" />
        <span>{t("forgotToast", { snippet: undoItem.content.slice(0, 20) })}</span>
        <button
          type="button"
          className={styles.undoBtn}
          disabled={busy}
          data-memory-undo-btn="true"
          onClick={() => void handleUndoForget()}
        >
          {t("undo")}
        </button>
      </div>
    </div>
  );

  if (variant === "drawer") {
    return (
      <div className={styles.drawerRoot} data-memory-manager="drawer">
        <div className={styles.drawerBar}>
          <div className={styles.drawerBarLeft}>
            {onBack && (
              <button
                type="button"
                className="icon"
                aria-label={t("backToChatAria")}
                onClick={onBack}
              >
                <ArrowLeft aria-hidden="true" />
              </button>
            )}
            <span className={styles.drawerTitle}>
              {t("drawerTitle", { count: items.length })}
            </span>
          </div>
          <button
            type="button"
            onClick={exportMemory}
            disabled={busy}
            className={styles.textActionBtn}
          >
            <Download aria-hidden="true" />
            {t("exportShort")}
          </button>
        </div>
        <div className={styles.drawerScroll}>{bodyContent}</div>
        {undoBanner}
      </div>
    );
  }

  return (
    <section
      id="memory"
      className={styles.section}
      aria-label={t("sectionAria")}
      data-settings-memory="true"
      data-memory-manager="settings"
    >
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitleGroup}>
          <h2>
            <Brain aria-hidden="true" />
            {t("sectionTitle")}
          </h2>
          <p className="muted">{t("sectionDesc")}</p>
        </div>

        <div className={styles.headerControls}>
          {data && (
            <label className={styles.autoLearnPill}>
              <span>{t("autoLearnFull")}</span>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-label={t("autoLearnFull")}
                aria-checked={data.autoLearn}
                disabled={busy}
                data-memory-autolearn="true"
                onClick={() => void toggleAutoLearn()}
              />
            </label>
          )}
          <button
            type="button"
            className="secondary"
            data-memory-add-toggle="true"
            onClick={() => setAdding((prev) => !prev)}
          >
            <Plus size={14} aria-hidden="true" />
            {t("addMemory")}
          </button>
        </div>
      </div>

      <div className={styles.cardShell}>{bodyContent}</div>
      {undoBanner}
    </section>
  );
}
