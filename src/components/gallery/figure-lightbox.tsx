"use client";
import { ExploreButton } from "../discover/explore";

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
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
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
  resolveFigureCaption,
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

const EDITABLE_TYPE_KEYS: Record<
  FigureClipTypeV1,
  "typeArchitecture" | "typeChart" | "typeTable" | "typeFormula" | "typeOther"
> = {
  architecture: "typeArchitecture",
  chart: "typeChart",
  table: "typeTable",
  formula: "typeFormula",
  other: "typeOther",
};

export function FigureLightbox(props: FigureLightboxProps) {
  return (
    <LazyScope ns="gallery">
      <FigureLightboxBody {...props} />
    </LazyScope>
  );
}

function FigureLightboxBody({
  clip,
  onClose,
  onClipUpdated,
  portal = true,
  onPutToDesk,
}: FigureLightboxProps) {
  const t = useT("gallery");
  const { locale } = useLocale();
  const isEn = locale === "en-US";
  const tagSeparator = isEn ? ", " : "，";
  const desk = useOptionalDesk();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const displayedCaption = resolveFigureCaption(clip, locale);
  const editableCaption = isEn ? (clip.captionEn ?? "") : clip.captionZh;

  const [editingCaption, setEditingCaption] = useState(false);
  const [draftCaption, setDraftCaption] = useState(editableCaption);
  const [draftTags, setDraftTags] = useState(clip.tags.join(tagSeparator));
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
      setStatusNote(t("tagsValidationError"));
      return;
    }
    const existingCaption = isEn ? (clip.captionEn ?? "") : clip.captionZh;
    if (trimmed === existingCaption && tags.join(",") === clip.tags.join(",") && locked) {
      setEditingCaption(false);
      return;
    }
    setSavingCaption(true);
    setStatusNote("");
    try {
      const payload = isEn
        ? { captionEn: trimmed, tags }
        : { captionZh: trimmed, tags };
      const result = await updateFigureClip(clip.id, payload);
      onClipUpdated(result.clip);
      setDraftCaption(isEn ? (result.clip.captionEn ?? "") : result.clip.captionZh);
      setEditingCaption(false);
      setStatusNote(t("captionSaved"));
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : t("captionSaveFailed"),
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
        error instanceof Error ? error.message : t("typeUpdateFailed"),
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
      setDraftCaption(isEn ? (result.clip.captionEn ?? "") : result.clip.captionZh);
      setEditingCaption(false);
      const unchanged = isEn
        ? (result.clip.captionEn ?? "") === (clip.captionEn ?? "") &&
          result.clip.captionZh === clip.captionZh
        : result.clip.captionZh === clip.captionZh;
      setStatusNote(
        result.skippedManual ? t("regenSkippedManual") :
        result.offlineFallback
          ? unchanged ? t("regenOfflineKept") : t("regenOfflineGenerated")
          : result.clip.captionStatus === "ready" ? t("regenUpdated") : t("regenChangedRetry"),
      );
    } catch (error) {
      setStatusNote(error instanceof Error ? error.message : t("regenFailed"));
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
        setStatusNote(t("putDeskSuccess"));
        return;
      }
      if (!desk) {
        setStatusNote(t("deskNotReady"));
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
      if (!matchedItem) throw new Error(t("deskConfirmFailed"));
      setStatusNote(t("putDeskSuccess"));
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : t("putDeskFailed"),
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
        outcome === "copied" ? t("copiedImage") : t("downloadedImage"),
      );
    } catch (error) {
      setStatusNote(
        error instanceof Error ? error.message : t("copyImageFailed"),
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
      aria-label={t("lightboxAria")}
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
              <span>{t("pageLabel", { page: clip.page })}</span>
            </div>
          </div>
          <button
            type="button"
            className={styles.lightboxCloseBtn}
            aria-label={t("closeLightboxAria")}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className={styles.lightboxStage}>
          <LibraryClipImage
            src={clip.imageUrl}
            alt={
              displayedCaption ||
              t("metaPaperPage", {
                title: clip.paperShortTitle,
                page: clip.page,
              })
            }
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
                  aria-label={t("editCaptionAria")}
                  placeholder={t("editCaptionPlaceholder")}
                  value={draftCaption}
                  maxLength={512}
                  onChange={(event) => setDraftCaption(event.target.value)}
                  disabled={savingCaption}
                  autoFocus
                />
                <input
                  type="text"
                  className={styles.captionInput}
                  aria-label={t("editTagsAria")}
                  placeholder={t("editTagsPlaceholder")}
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
                  {savingCaption ? t("saving") : t("save")}
                </button>
                <button
                  type="button"
                  className={styles.captionCancelBtn}
                  disabled={savingCaption}
                  onClick={() => {
                    setDraftCaption(editableCaption);
                    setEditingCaption(false);
                  }}
                >
                  {t("cancel")}
                </button>
              </form>
            ) : (
              <button
                type="button"
                className={styles.captionDisplayBtn}
                data-lightbox-edit-caption="true"
                disabled={writing}
                onClick={() => {
                  setDraftCaption(editableCaption);
                  setDraftTags(clip.tags.join(tagSeparator));
                  setStatusNote("");
                  setEditingCaption(true);
                }}
              >
                <Pencil size={14} aria-hidden="true" style={{ marginTop: 3 }} />
                <span
                  className={
                    displayedCaption ? undefined : styles.captionPlaceholder
                  }
                >
                  {displayedCaption || t("addCaptionPrompt")}
                </span>
                {clip.captionStatus === "manual" && (
                  <span className={styles.manualLockTag}>
                    {t("manualLocked")}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              className={styles.regenBtn}
              data-lightbox-regen-caption="true"
              aria-label={t("regenCaptionAria")}
              title={locked ? t("manualLocked") : t("regenCaptionAria")}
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
            <div className={styles.keywords} aria-label={t("keywordsAria")}>
              {clip.tags.map((tag) => <span key={tag}>{tag}</span>)}
            </div>
          )}

          <div
            className={styles.typeRow}
            role="group"
            aria-label={t("figureTypeAria")}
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
                {t(EDITABLE_TYPE_KEYS[option.value])}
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
          <ExploreButton source={{ paperId: clip.paperId, clipId: clip.id,
            kind: clip.clipType === "table" || clip.clipType === "formula" ? clip.clipType : "figure",
            caption: [displayedCaption, ...clip.tags, clip.noteExcerpt].filter(Boolean).join(" ").slice(0, 2048),
          }} />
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
            <span>{t("jumpToPdf")}</span>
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
            <span>{copying ? t("processing") : t("copyHiResImage")}</span>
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
            <span>{onDesk ? t("onDesk") : t("putOnDesk")}</span>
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
