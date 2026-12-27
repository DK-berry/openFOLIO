"use client";

import { LibraryClipImage } from "../clip-image";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Copy,
  LoaderCircle,
  Pencil,
  Sparkles,
  X,
} from "lucide-react";
import type {
  FigureClipItemV1,
  FigureClipTypeV1,
} from "@/shared/figure-gallery-v1";
import { Leaves } from "../desk/controls";
import { leaveWorkspace } from "../reader/return-point";
import { useDesk } from "../desk/provider";
import {
  copyFigureImageToClipboard,
  EDITABLE_CLIP_TYPES,
  regenerateFigureCaption,
  updateFigureClip,
} from "./gallery-api";
import styles from "./gallery.module.css";

export interface FigureLightboxProps {
  clip: FigureClipItemV1;
  onClose: () => void;
  onClipUpdated: (clip: FigureClipItemV1) => void;
  /** Render inline without createPortal (useful for isolated tests). */
  portal?: boolean;
  /** Optional custom handler to place clip on desk (defaults to DeskProvider). */
  onPutToDesk?: (clip: FigureClipItemV1) => Promise<void>;
}

function useOptionalDesk() {
  try {
    return useDesk();
  } catch {
    return null;
  }
}

export function FigureLightbox({
  clip,
  onClose,
  onClipUpdated,
  portal = true,
  onPutToDesk,
}: FigureLightboxProps) {
  const desk = useOptionalDesk();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const [editingCaption, setEditingCaption] = useState(false);
  const [draftCaption, setDraftCaption] = useState(clip.captionZh);
  const [draftTags, setDraftTags] = useState(clip.tags.join("，"));
  const [savingCaption, setSavingCaption] = useState(false);
  const [savingType, setSavingType] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [puttingDesk, setPuttingDesk] = useState(false);
  const [copying, setCopying] = useState(false);
  const [statusNote, setStatusNote] = useState("");
  const writing = savingCaption || savingType || regenerating;
  const locked = clip.captionStatus === "manual";
  const onDesk = desk?.data?.items.some((item) =>
    item.paperId === clip.paperId && item.clipId === clip.id && !item.changed,
  );

  const venueYear = [clip.venue, clip.year].filter(Boolean).join(" · ");
  const readerHref = `/reader/${encodeURIComponent(clip.paperId)}?page=${clip.page}`;

  async function handleSaveCaption() {
    const trimmed = draftCaption.trim();
    const tags = [...new Set(draftTags.split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean))];
    if (tags.length > 5 || tags.some((tag) => tag.length > 48)) {
      setStatusNote("最多添加 5 个关键词，每个不超过 48 字");
      return;
    }
    if (trimmed === clip.captionZh && tags.join("，") === clip.tags.join("，") && locked) {
      setEditingCaption(false);
      return;
    }
    setSavingCaption(true);
    setStatusNote("");
    try {
      const result = await updateFigureClip(clip.id, { captionZh: trimmed, tags });
      onClipUpdated(result.clip);
      setDraftCaption(result.clip.captionZh);
      setEditingCaption(false);
      setStatusNote("已保存图注并锁定人工修改");
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : "图注保存失败，请稍后重试",
      );
    } finally {
      setSavingCaption(false);
    }
  }

  async function handleChangeType(nextType: FigureClipTypeV1) {
    if (nextType === clip.clipType || savingType) return;
    setSavingType(true);
    setStatusNote("");
    try {
      const result = await updateFigureClip(clip.id, { clipType: nextType });
      onClipUpdated(result.clip);
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : "分类更新失败，请稍后重试",
      );
    } finally {
      setSavingType(false);
    }
  }

  async function handleRegenerateCaption() {
    if (writing || locked || editingCaption) return;
    setRegenerating(true);
    setStatusNote("");
    try {
      const result = await regenerateFigureCaption(clip);
      onClipUpdated(result.clip);
      setDraftCaption(result.clip.captionZh);
      setEditingCaption(false);
      setStatusNote(
        result.skippedManual ? "图注已手动锁定，保留原文" :
        result.offlineFallback
          ? result.clip.captionZh === clip.captionZh ? "模型暂不可用，已保留原图注" : "已根据本地资料生成图注"
          : result.clip.captionStatus === "ready" ? "已更新图注" : "剪藏已变更，请重试",
      );
    } catch (error) {
      setStatusNote(error instanceof Error ? error.message : "图注生成失败，请稍后重试");
    } finally {
      setRegenerating(false);
    }
  }

  async function handlePutToDesk() {
    if (puttingDesk) return;
    setPuttingDesk(true);
    setStatusNote("");
    try {
      if (onPutToDesk) {
        await onPutToDesk(clip);
        setStatusNote("已放到手边，可在桌面整理");
        return;
      }
      if (!desk) {
        setStatusNote("手边暂未就绪，请稍后重试");
        return;
      }
      if (!desk.data) {
        await desk.refresh();
      }
      const next = await desk.edit({
        action: "add",
        source: { paperId: clip.paperId, clipId: clip.id },
      });
      const matchedItem = next.items.find(
        (entry) => entry.paperId === clip.paperId && entry.clipId === clip.id && !entry.changed,
      );
      if (!matchedItem) throw new Error("未能确认手边剪藏，请刷新后重试");
      setStatusNote("已放到手边，可在桌面整理");
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : "未能放到手边，请稍后重试",
      );
    } finally {
      setPuttingDesk(false);
    }
  }

  async function handleCopyImage() {
    if (copying) return;
    setCopying(true);
    try {
      const outcome = await copyFigureImageToClipboard(clip);
      setStatusNote(
        outcome === "copied"
          ? "已复制高清图至剪贴板"
          : "当前环境不支持直接复制图片，已改为下载保存",
      );
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : "复制图片失败，请稍后重试",
      );
    } finally {
      setCopying(false);
    }
  }

  const content = (
    <dialog
      ref={dialog}
      className={styles.lightboxBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label="图表剪藏灯箱"
      data-figure-lightbox="true"
      onCancel={(event) => {
        event.preventDefault();
        if (editingCaption) setEditingCaption(false);
        else onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.lightboxPanel}>
        <div className={styles.lightboxHeader}>
          <div className={styles.lightboxHeaderMeta}>
            <strong className={styles.lightboxPaperTitle}>
              {clip.paperTitle}
            </strong>
            <div className={styles.lightboxSubMeta}>
              {venueYear && <span>{venueYear}</span>}
              <span>第 {clip.page} 页</span>
            </div>
          </div>
          <button
            type="button"
            className={styles.lightboxCloseBtn}
            aria-label="关闭灯箱"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className={styles.lightboxStage}>
          <LibraryClipImage
            src={clip.imageUrl}
            alt={clip.captionZh || `${clip.paperShortTitle} 第 ${clip.page} 页`}
            className={styles.lightboxImg}
          />
        </div>

        <div className={styles.lightboxMetaBar}>
          <div className={styles.captionRow}>
            {editingCaption ? (
              <form className={styles.captionEditorWrap} onSubmit={(event) => {
                event.preventDefault();
                if (!writing) void handleSaveCaption();
              }}>
                <div className={styles.editFields}>
                <input
                  type="text"
                  className={styles.captionInput}
                  aria-label="编辑一句话图注"
                  placeholder="输入一句话精炼图注，保存后将永久锁定"
                  value={draftCaption}
                  maxLength={512}
                  onChange={(event) => setDraftCaption(event.target.value)}
                  disabled={savingCaption}
                  autoFocus
                />
                <input
                  type="text"
                  className={styles.captionInput}
                  aria-label="编辑图鉴关键词"
                  placeholder="用逗号分隔关键词，最多 5 个"
                  value={draftTags}
                  onChange={(event) => setDraftTags(event.target.value)}
                  disabled={savingCaption}
                />
                </div>
                <button
                  type="submit"
                  className={styles.captionSaveBtn}
                  data-lightbox-save-caption="true"
                  disabled={savingCaption}
                >
                  {savingCaption ? "保存中…" : "保存"}
                </button>
                <button
                  type="button"
                  className={styles.captionCancelBtn}
                  disabled={savingCaption}
                  onClick={() => {
                    setDraftCaption(clip.captionZh);
                    setEditingCaption(false);
                  }}
                >
                  取消
                </button>
              </form>
            ) : (
              <button
                type="button"
                className={styles.captionDisplayBtn}
                data-lightbox-edit-caption="true"
                disabled={writing}
                onClick={() => {
                  setDraftCaption(clip.captionZh);
                  setDraftTags(clip.tags.join("，"));
                  setStatusNote("");
                  setEditingCaption(true);
                }}
              >
                <Pencil size={14} aria-hidden="true" style={{ marginTop: 3 }} />
                <span
                  className={
                    clip.captionZh ? undefined : styles.captionPlaceholder
                  }
                >
                  {clip.captionZh || "点击添加一句话图注…"}
                </span>
                {clip.captionStatus === "manual" && (
                  <span className={styles.manualLockTag}>已手动锁定</span>
                )}
              </button>
            )}

            <button
              type="button"
              className={styles.regenBtn}
              data-lightbox-regen-caption="true"
              aria-label="AI 重新生成图注"
              title={locked ? "已手动锁定" : "AI 重新生成图注"}
              disabled={locked || writing || editingCaption}
              onClick={() => void handleRegenerateCaption()}
            >
              {regenerating ? (
                <LoaderCircle size={15} className="animate-spin" />
              ) : (
                <Sparkles size={15} />
              )}
            </button>
          </div>

          {!editingCaption && clip.tags.length > 0 && (
            <div className={styles.keywords} aria-label="图鉴关键词">
              {clip.tags.map((tag) => <span key={tag}>{tag}</span>)}
            </div>
          )}

          <div
            className={styles.typeRow}
            role="group"
            aria-label="图表分类"
          >
            {EDITABLE_CLIP_TYPES.map((option) => (
              <button
                key={option.value}
                type="button"
                className={styles.typeChip}
                data-lightbox-type={option.value}
                aria-pressed={clip.clipType === option.value}
                disabled={writing || editingCaption}
                onClick={() => void handleChangeType(option.value)}
              >
                {option.label}
              </button>
            ))}
            {statusNote && (
              <span className={styles.lightboxStatusNote} role="status">
                {statusNote}
              </span>
            )}
          </div>
        </div>

        <div className={styles.lightboxActions}>
          <Link
            href={readerHref}
            prefetch={false}
            className={styles.actionSecondary}
            data-lightbox-jump-pdf="true"
            onNavigate={() => {
              if (desk) leaveWorkspace(desk.session, clip.paperId, false);
              onClose();
            }}
          >
            <span>跳回 PDF 原页</span>
            <ArrowUpRight size={15} />
          </Link>

          <button
            type="button"
            className={styles.actionSecondary}
            data-lightbox-copy-image="true"
            disabled={copying}
            onClick={() => void handleCopyImage()}
          >
            {copying ? (
              <LoaderCircle size={15} className="animate-spin" />
            ) : (
              <Copy size={15} />
            )}
            <span>{copying ? "处理中…" : "复制高清图"}</span>
          </button>

          <button
            type="button"
            className={styles.actionPrimary}
            data-lightbox-put-desk="true"
            disabled={puttingDesk || writing || editingCaption || onDesk || desk?.busy}
            onClick={() => void handlePutToDesk()}
          >
            {puttingDesk ? (
              <LoaderCircle size={15} className="animate-spin" />
            ) : (
              <Leaves size={16} />
            )}
            <span>{onDesk ? "已放到手边" : "放到手边"}</span>
          </button>
        </div>
      </div>
    </dialog>
  );

  if (portal && typeof document !== "undefined") {
    return createPortal(content, document.body);
  }
  return content;
}
