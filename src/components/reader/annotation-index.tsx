"use client";

import { LibraryClipImage } from "../clip-image";

import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { Highlight } from "@/shared";
import { ConfirmDialog } from "../ui/feedback";
import { clipImageUrl, highlightCategory } from "./annotation-format";
import styles from "./reader.module.css";

const FILTERS = [
  ["全部", "全部"],
  ["核心结论", "核心结论"],
  ["方法设计", "方法设计"],
  ["实验数据", "实验数据"],
  ["局限与疑问", "局限疑问"],
  ["图表与公式剪藏", "图表剪藏"],
] as const;

export type AnnotationActions = {
  onJump: (h: Highlight) => void;
  onUpdate: (id: string, text: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
};

export function ClipImage({ highlight }: { highlight: Highlight }) {
  return (
    <LibraryClipImage
      loading="lazy"
      src={clipImageUrl(highlight)}
      alt={highlight.text || `第 ${highlight.page} 页图表剪藏`}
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
  const [filter, setFilter] = useState<string>("全部");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<Highlight | null>(null);
  const members = highlights.filter(
    (h) => filter === "全部" || highlightCategory(h) === filter,
  );
  return (
    <>
      <div className={styles.filters} role="group" aria-label="筛选标注">
        {FILTERS.map(([category, label]) => (
          <button
            type="button"
            key={category}
            aria-pressed={category === filter}
            onClick={() => setFilter(category)}
          >
            {label}
          </button>
        ))}
      </div>
      {members.length === 0 ? (
        <p className={styles.drawerEmpty}>
          {highlights.length
            ? "这个分类还没有标注"
            : "划选文字或框选图表后，标注会出现在这里"}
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
                <span className={styles.category}>{highlightCategory(h)}</span>
                <button
                  type="button"
                  className="icon"
                  aria-label="编辑批注"
                  onClick={() =>
                    setEditing({ id: h.id, text: h.annotation ?? "" })
                  }
                >
                  <Pencil />
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label="删除标注"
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
                    aria-label="标注批注"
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
                      保存批注
                    </button>
                    <button
                      className={styles.popBtn}
                      type="button"
                      onClick={() => setEditing(null)}
                    >
                      取消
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
          name={confirm.text || `第 ${confirm.page} 页剪藏`}
          close={() => setConfirm(null)}
          confirm={() => onDelete(confirm.id)}
        />
      )}
    </>
  );
}
