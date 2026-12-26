"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Check,
  Copy,
  Download,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pin,
  Search,
  Table2,
  X,
} from "lucide-react";
import { z } from "zod";
import { paperList } from "@/shared";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
import { useStewardResource, type StewardClient } from "./session";
import { useToast } from "../ui/feedback";
import { ARTIFACT_KIND_META } from "./artifact-card";
import { MarkdownTableView } from "./markdown-table";
import styles from "./steward-v7.module.css";

const saveNoteResponse = z.object({
  ok: z.boolean(),
  noteId: z.string(),
});

export function ArtifactPanel({
  client,
  artifact,
  dockWidth = 380,
  onClose,
  onUpdated,
  onAskArtifact,
  onNavigate,
}: {
  client: StewardClient;
  artifact: ResearchArtifact;
  dockWidth?: number;
  onClose: () => void;
  onUpdated?: (updated: ResearchArtifact) => void;
  onAskArtifact?: (artifact: ResearchArtifact) => void;
  onNavigate: (path: string) => void;
}) {
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [savePopoverOpen, setSavePopoverOpen] = useState(false);
  const [paperSearch, setPaperSearch] = useState("");
  const [savingPaperId, setSavingPaperId] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const papersRes = useStewardResource(
    client,
    savePopoverOpen ? "/api/papers" : null,
    paperList,
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        if (savePopoverOpen) setSavePopoverOpen(false);
        else onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, savePopoverOpen]);

  useEffect(() => {
    if (!savePopoverOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !popoverRef.current?.contains(event.target)
      ) {
        setSavePopoverOpen(false);
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [savePopoverOpen]);

  const sortedPapers = useMemo(() => {
    const all = papersRes.data ?? [];
    const referenced = new Set(artifact.paperIds);
    const q = paperSearch.trim().toLowerCase();
    const filtered = q
      ? all.filter((p) => p.title.toLowerCase().includes(q))
      : all;
    return [...filtered].sort(
      (a, b) => Number(referenced.has(b.id)) - Number(referenced.has(a.id)),
    );
  }, [artifact.paperIds, paperSearch, papersRes.data]);

  const meta = ARTIFACT_KIND_META[artifact.kind];
  const KindIcon = meta.icon;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(
        `# ${artifact.title}\n\n${artifact.markdown}`,
      );
      setCopied(true);
      toast("已复制研究产物 Markdown");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast("复制失败，请手动选中复制", true);
    }
  }

  async function handleTogglePin() {
    if (pinBusy) return;
    setPinBusy(true);
    try {
      const updated = await client.request(
        `/api/steward/artifacts/${encodeURIComponent(artifact.id)}`,
        researchArtifactSchema,
        "PATCH",
        { pinned: !artifact.pinned },
      );
      onUpdated?.(updated);
      toast(updated.pinned ? "已置顶此研究产物" : "已取消置顶");
    } catch {
      if (!client.signal.aborted) toast("更新置顶状态失败，请重试", true);
    } finally {
      setPinBusy(false);
    }
  }

  async function handleSaveToPaperNote(paperId: string, paperTitle: string) {
    if (savingPaperId) return;
    setSavingPaperId(paperId);
    try {
      await client.request(
        `/api/steward/artifacts/${encodeURIComponent(artifact.id)}/save-note`,
        saveNoteResponse,
        "POST",
        { paperId },
      );
      setSavePopoverOpen(false);
      toast(`已存入《${paperTitle.slice(0, 28)}》精读笔记`);
    } catch (error) {
      if (client.signal.aborted) return;
      toast(
        error instanceof Error ? error.message : "存入笔记失败，请重试",
        true,
      );
    } finally {
      setSavingPaperId(null);
    }
  }

  async function download(format: "md" | "csv") {
    try {
      const response = await client.fetch(
        `/api/steward/artifacts/${encodeURIComponent(artifact.id)}/export?format=${format}`,
      );
      if (!response.ok) throw new Error();
      const file = await response.blob();
      if (client.signal.aborted) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      link.href = url;
      link.download = artifact.title.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60) + "." + format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!client.signal.aborted) toast("导出研究产物失败，请重试", true);
    }
  }

  return (
    <div
      className={
        expanded
          ? `${styles.artifactBackdrop} ${styles.artifactBackdropExpanded}`
          : `${styles.artifactBackdrop} ${styles.artifactBackdropDocked}`
      }
      style={{ ["--steward-dock-width" as string]: `${dockWidth}px` }}
      role="dialog"
      aria-modal="false"
      aria-label={`研究产物画布：${artifact.title}`}
      data-artifact-panel="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.artifactPanel}>
        <header className={styles.artifactHeader}>
          <div className={styles.artifactHeaderMain}>
            <div className={styles.artifactHeaderTop}>
              <span className={styles.artifactKindBadge}>
                <KindIcon aria-hidden="true" />
                {meta.label}
              </span>
              {artifact.paperIds.length > 0 && (
                <span className={styles.artifactCardMeta}>
                  关联 {artifact.paperIds.length} 篇文库论文
                </span>
              )}
            </div>
            <h2 className={styles.artifactTitle}>{artifact.title}</h2>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              className="icon"
              aria-label={artifact.pinned ? "取消置顶" : "置顶产物"}
              title={artifact.pinned ? "取消置顶" : "置顶产物"}
              disabled={pinBusy}
              onClick={() => void handleTogglePin()}
            >
              <Pin
                aria-hidden="true"
                className={artifact.pinned ? "accent" : undefined}
              />
            </button>
            <button
              type="button"
              className={`icon ${styles.artifactExpandBtn}`}
              aria-label={expanded ? "还原侧边阅读" : "居中放大阅读"}
              title={expanded ? "还原侧边阅读" : "居中放大阅读"}
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? (
                <Minimize2 aria-hidden="true" />
              ) : (
                <Maximize2 aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="icon"
              aria-label="关闭研究产物画布"
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className={styles.artifactToolbar} role="toolbar" aria-label="产物操作">
          <button
            type="button"
            className={styles.artifactToolBtn}
            title="复制 Markdown"
            aria-label="复制 Markdown"
            data-artifact-copy="true"
            onClick={() => void handleCopy()}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>

          <button
            type="button"
            onClick={() => void download("md")}
            className={styles.artifactToolBtn}
            title="导出 Markdown (.md)"
            aria-label="导出 .md"
            data-artifact-export-md="true"
          >
            <Download aria-hidden="true" />
            <span>.md</span>
          </button>

          <button
            type="button"
            onClick={() => void download("csv")}
            className={styles.artifactToolBtn}
            title="导出表格 (.csv)"
            aria-label="导出 .csv"
            data-artifact-export-csv="true"
          >
            <Table2 aria-hidden="true" />
            <span>.csv</span>
          </button>

          <div ref={popoverRef} className={styles.saveNotePopoverWrap}>
            <button
              type="button"
              className={styles.artifactToolBtn}
              aria-expanded={savePopoverOpen}
              title="存入论文精读笔记"
              aria-label="存入论文笔记"
              data-artifact-save-note-btn="true"
              onClick={() => setSavePopoverOpen((prev) => !prev)}
            >
              <BookmarkPlus aria-hidden="true" />
              <span>存笔记</span>
            </button>

            {savePopoverOpen && (
              <div
                className={styles.saveNotePopover}
                role="dialog"
                aria-label="选择要存入笔记的论文"
                data-artifact-save-note-popover="true"
              >
                <label className="search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索文库论文"
                    placeholder="搜索我的文献…"
                    value={paperSearch}
                    onChange={(event) => setPaperSearch(event.target.value)}
                  />
                </label>

                <div className={styles.saveNoteList}>
                  {!papersRes.data ? (
                    <span className={styles.saveNoteHint}>正在读取文库论文…</span>
                  ) : sortedPapers.length === 0 ? (
                    <span className={styles.saveNoteHint}>
                      我的文献中暂无可存入的论文，请先收藏论文。
                    </span>
                  ) : (
                    sortedPapers.slice(0, 20).map((item) => {
                      const isLinked = artifact.paperIds.includes(item.id);
                      const busy = savingPaperId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={styles.saveNoteOption}
                          disabled={savingPaperId !== null}
                          data-save-note-paper={item.id}
                          onClick={() =>
                            void handleSaveToPaperNote(item.id, item.title)
                          }
                        >
                          <span className="flex items-center gap-1.5 font-medium">
                            {busy && (
                              <LoaderCircle
                                size={12}
                                className="animate-spin shrink-0"
                              />
                            )}
                            <span className="truncate">{item.title}</span>
                          </span>
                          <span className={styles.saveNoteHint}>
                            {isLinked ? "本产物引用 · " : ""}
                            {item.publishedAt?.slice(0, 4) ?? "本地文库"}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {onAskArtifact && (
            <button
              type="button"
              className={`${styles.artifactToolBtn} ${styles.artifactToolBtnPrimary} ml-auto`}
              title="围绕此产物追问"
              aria-label="围绕此产物追问"
              data-artifact-ask-btn="true"
              onClick={() => {
                onAskArtifact(artifact);
                onClose();
              }}
            >
              <MessageSquare aria-hidden="true" />
              <span>追问</span>
            </button>
          )}
        </div>

        <div className={styles.artifactBody}>
          <MarkdownTableView
            content={artifact.markdown}
            paperIds={artifact.paperIds}
            onOpenPaper={(paperId) => {
              onClose();
              onNavigate(`/reader/${paperId}`);
            }}
          />
        </div>
      </div>
    </div>
  );
}
