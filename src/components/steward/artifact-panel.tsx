"use client";

import { useArtifactCopy } from "./artifact-copy";
import { useStewardT } from "./messages";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  Copy,
  Download,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pin,
  RefreshCw,
  Search,
  Table2,
  X,
} from "lucide-react";
import { z } from "zod";
import { paperList } from "@/shared";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
import { useStewardResource, type StewardClient } from "./session";
import { useToast } from "../ui/feedback";
import { artifactKindMeta } from "./artifact-card";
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
  const t = useStewardT();
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const { copied, stale, clearStale, handleCopy } = useArtifactCopy(client, artifact);
  const [refreshing, setRefreshing] = useState(false);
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

  const meta = artifactKindMeta(t)[artifact.kind];
  const KindIcon = meta.icon;

  async function handleRefresh() {
    if (refreshing || !onUpdated) return;
    setRefreshing(true);
    try {
      const fresh = await client.request(
        `/api/steward/artifacts/${encodeURIComponent(artifact.id)}`,
        researchArtifactSchema,
      );
      clearStale();
      onUpdated(fresh);
      toast(t("refreshed"));
    } catch {
      if (!client.signal.aborted) toast(t("copyFailed"), true);
    } finally {
      setRefreshing(false);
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
      toast(updated.pinned ? t("pinned") : t("unpinned"));
    } catch {
      if (!client.signal.aborted) toast(t("pinUpdateFailed"), true);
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
      toast(t("savedNote", { value: paperTitle.slice(0, 28) }));
    } catch (error) {
      if (client.signal.aborted) return;
      toast(
        error instanceof Error ? error.message : t("noteFailed"),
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
      if (!client.signal.aborted) toast(t("exportFailed"), true);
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
      aria-label={t("canvasAria", { value: artifact.title })}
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
                  {t("linkedPapers", { count: artifact.paperIds.length })}
                </span>
              )}
            </div>
            <h2 className={styles.artifactTitle}>{artifact.title}</h2>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              className="icon"
              aria-label={artifact.pinned ? t("unpin") : t("pinOutput")}
              title={artifact.pinned ? t("unpin") : t("pinOutput")}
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
              aria-label={expanded ? t("dock") : t("expand")}
              title={expanded ? t("dock") : t("expand")}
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
              aria-label={t("closeCanvas")}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className={styles.artifactToolbar} role="toolbar" aria-label={t("actions")}>
          <button
            type="button"
            className={styles.artifactToolBtn}
            title={t("copyMarkdown")}
            aria-label={t("copyMarkdown")}
            data-artifact-copy="true"
            onClick={() => void handleCopy()}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? t("copied") : t("copy")}</span>
          </button>

          <button
            type="button"
            onClick={() => void download("md")}
            className={styles.artifactToolBtn}
            title={t("exportMarkdown")}
            aria-label={t("exportMd")}
            data-artifact-export-md="true"
          >
            <Download aria-hidden="true" />
            <span>.md</span>
          </button>

          <button
            type="button"
            onClick={() => void download("csv")}
            className={styles.artifactToolBtn}
            title={t("exportCsv")}
            aria-label={t("exportTable")}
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
              title={t("saveNotes")}
              aria-label={t("saveToNotes")}
              data-artifact-save-note-btn="true"
              onClick={() => setSavePopoverOpen((prev) => !prev)}
            >
              <BookmarkPlus aria-hidden="true" />
              <span>{t("addNote")}</span>
            </button>

            {savePopoverOpen && (
              <div
                className={styles.saveNotePopover}
                role="dialog"
                aria-label={t("selectPaper")}
                data-artifact-save-note-popover="true"
              >
                <label className="search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={t("searchLibrary")}
                    placeholder={t("searchHintLibrary")}
                    value={paperSearch}
                    onChange={(event) => setPaperSearch(event.target.value)}
                  />
                </label>

                <div className={styles.saveNoteList}>
                  {!papersRes.data ? (
                    <span className={styles.saveNoteHint}>{t("loadingLibrary")}</span>
                  ) : sortedPapers.length === 0 ? (
                    <span className={styles.saveNoteHint}>
                      {t("emptyLibrary")}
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
                            {isLinked ? t("cited") : ""}
                            {item.publishedAt?.slice(0, 4) ?? t("library")}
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
              title={t("followOutput")}
              aria-label={t("followOutput")}
              data-artifact-ask-btn="true"
              onClick={() => {
                onAskArtifact(artifact);
                onClose();
              }}
            >
              <MessageSquare aria-hidden="true" />
              <span>{t("follow")}</span>
            </button>
          )}
        </div>

        {stale && (
          <div
            className={styles.artifactStaleBanner}
            role="status"
            data-artifact-stale="true"
          >
            <span className={styles.artifactStaleText}>
              <AlertTriangle aria-hidden="true" />
              <span>{t("staleOutput")}</span>
            </span>
            {onUpdated && (
              <button
                type="button"
                className={styles.artifactToolBtn}
                disabled={refreshing}
                data-artifact-refresh="true"
                onClick={() => void handleRefresh()}
              >
                <RefreshCw
                  aria-hidden="true"
                  className={refreshing ? "animate-spin" : undefined}
                />
                <span>{t("refreshOutput")}</span>
              </button>
            )}
          </div>
        )}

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
