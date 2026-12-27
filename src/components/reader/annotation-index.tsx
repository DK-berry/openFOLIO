"use client";

import { LibraryClipImage } from "../clip-image";

import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Highlight } from "@/shared";
import { ConfirmDialog } from "../ui/feedback";
import {
  clipImageUrl,
  highlightCategory,
  highlightCategoryId,
  type HighlightCategoryId,
} from "./annotation-format";
import styles from "./reader.module.css";

type AnnotationFilter = "all" | HighlightCategoryId;

const FILTER_OPTIONS: ReadonlyArray<
  readonly [
    AnnotationFilter,
    "catAll" | "catFinding" | "catMethod" | "catData" | "catQuestionShort" | "catClipShort",
  ]
> = [
  ["all", "catAll"],
  ["finding", "catFinding"],
  ["method", "catMethod"],
  ["data", "catData"],
  ["question", "catQuestionShort"],
  ["clip", "catClipShort"],
];

export type AnnotationActions = {
  onJump: (h: Highlight) => void;
  onUpdate: (id: string, text: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
};

export function ClipImage({ highlight }: { highlight: Highlight }) {
  const t = useT("reader");
  return (
    <LibraryClipImage
      loading="lazy"
      src={clipImageUrl(highlight)}
      alt={highlight.text || t("clipAltPage", { page: highlight.page })}
      width={320}
      height={180}
      className={styles.clipImage}
    />
  );
}

export function AnnotationIndex({
  highlights,
  onJump,
  onUpdate,
  onDelete,
}: AnnotationActions & { highlights: Highlight[] }) {
  const t = useT("reader");
  const { locale } = useLocale();
  const [filter, setFilter] = useState<AnnotationFilter>("all");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<Highlight | null>(null);
  const members = highlights.filter(
    (h) => filter === "all" || highlightCategoryId(h) === filter,
  );
  return (
    <>
      <div
        className={styles.filters}
        role="group"
        aria-label={t("filterAnnotationsAria")}
      >
        {FILTER_OPTIONS.map(([categoryId, labelKey]) => (
          <button
            type="button"
            key={categoryId}
            aria-pressed={categoryId === filter}
            onClick={() => setFilter(categoryId)}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>
      {members.length === 0 ? (
        <p className={styles.drawerEmpty}>
          {highlights.length
            ? t("emptyCategoryAnnotations")
            : t("emptyAllAnnotations")}
        </p>
      ) : (
        <ul className={styles.highlightsList}>
          {members.map((h) => (
            <li
              key={h.id}
              id={`hl-${h.id}`}
              className={styles.highlightCard}
              style={{ borderInlineStartColor: h.color }}
            >
              <div className={styles.highlightCardTop}>
                <button
                  type="button"
                  className={styles.citePill}
                  onClick={() => onJump(h)}
                >
                  [p.{h.page} ↗]
                </button>
                <span className={styles.category}>
                  {highlightCategory(h, locale)}
                </span>
                <button
                  type="button"
                  className="icon"
                  aria-label={t("editAnnotationAria")}
                  onClick={() =>
                    setEditing({ id: h.id, text: h.annotation ?? "" })
                  }
                >
                  <Pencil />
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label={t("deleteAnnotationAria")}
                  onClick={() => setConfirm(h)}
                >
                  <Trash2 />
                </button>
              </div>
              <button
                className={styles.highlightSnippet}
                type="button"
                onClick={() => onJump(h)}
              >
                {h.kind === "area" && h.imagePath ? (
                  <ClipImage highlight={h} />
                ) : (
                  h.text
                )}
              </button>
              {editing?.id === h.id ? (
                <form
                  className={styles.annotationForm}
                  onSubmit={async (event) => {
                    event.preventDefault();
                    setSaving(true);
                    try {
                      if (await onUpdate(h.id, editing.text))
                        setEditing((draft) =>
                          draft?.id === h.id ? null : draft,
                        );
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  <textarea
                    aria-label={t("annotationTextareaAria")}
                    value={editing.text}
                    onChange={(event) =>
                      setEditing({ id: h.id, text: event.target.value })
                    }
                  />
                  <div className={styles.popActions}>
                    <button
                      className={styles.popBtn}
                      type="submit"
                      disabled={saving}
                    >
                      {t("saveAnnotation")}
                    </button>
                    <button
                      className={styles.popBtn}
                      type="button"
                      onClick={() => setEditing(null)}
                    >
                      {t("cancel")}
                    </button>
                  </div>
                </form>
              ) : (
                h.annotation && (
                  <p className={styles.highlightNote}>{h.annotation}</p>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <ConfirmDialog
          name={confirm.text || t("clipConfirmName", { page: confirm.page })}
          close={() => setConfirm(null)}
          confirm={() => onDelete(confirm.id)}
        />
      )}
    </>
  );
}
