"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { PaperImportance } from "@/shared";
import { ImportancePicker } from "../ui/importance-picker";
import { cleanAcademicTitle, EditorialAbstract } from "./editorial-abstract";
import { RadarRank } from "./publication";
import { useRadarPages, type TaggedRadarFeedItem } from "./use-radar-pages";
import styles from "./inbox.module.css";

export function LowRelevance({
  url,
  count,
  showRank,
  patches,
  pending,
  onSelect,
  onClose,
  selectedId,
  onSave,
  onDismiss,
}: {
  url: string;
  count: number;
  showRank: boolean;
  patches: ReadonlyMap<string, Partial<TaggedRadarFeedItem>>;
  pending: boolean;
  onSelect?: (item: TaggedRadarFeedItem) => void;
  onClose?: () => void;
  selectedId?: string;
  onSave: (item: TaggedRadarFeedItem, importance: PaperImportance) => void;
  onDismiss: (item: TaggedRadarFeedItem) => void;
}) {
  const [visibility, setVisibility] = useState<"unopened" | "open" | "closed">(
    "unopened",
  );
  const open = visibility === "open";
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const pages = useRadarPages(visibility === "unopened" ? null : url);
  const loaded = pages.data?.flatMap(({ items }) => items) ?? [];
  const rows = loaded
    .map((item) => ({ ...item, ...patches.get(item.id) }))
    .filter((item) => item.triageStatus === "new");
  const remaining =
    (pages.data?.[0]?.meta.total ?? count) - (loaded.length - rows.length);
  const hasMore = pages.data?.at(-1)?.meta.hasMore;
  const loading =
    pages.isLoading ||
    (pages.isValidating && pages.size > (pages.data?.length ?? 0));

  const hasData = Boolean(pages.data);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const target =
        panel.current?.querySelector("li") ?? panel.current?.firstElementChild;
      target?.scrollIntoView({
        block: "nearest",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, hasData]);

  return (
    <div className={styles.lowRelevance}>
      <button
        type="button"
        className={styles.filteredToggle}
        aria-controls={id}
        aria-expanded={open}
        onClick={() => {
          if (open) onClose?.();
          setVisibility(open ? "closed" : "open");
        }}
      >
        {open ? <ChevronUp /> : <ChevronDown />}
        {open
          ? "收起低相关论文"
          : `已自动过滤 ${remaining} 篇低相关论文 · 展开查看`}
      </button>
      {open && (
        <section
          ref={panel}
          id={id}
          aria-label="低相关已过滤"
          className={styles.lowPanel}
          aria-busy={loading}
        >
          <h3 className={styles.sectionHeader}>低相关已过滤</h3>
          {rows.length > 0 && (
            <ul className={styles.lowList}>
              {rows.map((item, index) => {
                const title = cleanAcademicTitle(item.title);
                return (
                  <li key={item.id}>
                    {onSelect ? (
                      <button
                        type="button"
                        className={styles.lowTitle}
                        aria-current={
                          selectedId === item.id ? "true" : undefined
                        }
                        onClick={() => onSelect(item)}
                      >
                        {title}
                      </button>
                    ) : (
                      <details className={styles.lowTitle}>
                        <summary>{title}</summary>
                        <EditorialAbstract
                          itemId={item.id}
                          abstract={item.abstract}
                          defaultExpanded
                        />
                      </details>
                    )}
                    <div className={styles.lowActions}>
                      <ImportancePicker
                        className="secondary"
                        disabled={pending}
                        onChoose={(value) => onSave(item, value)}
                      >
                        收藏
                      </ImportancePicker>
                      <button
                        type="button"
                        className="secondary"
                        disabled={pending}
                        onClick={() => onDismiss(item)}
                      >
                        跳过
                      </button>
                      {showRank && <RadarRank item={item} ordinal={index + 1} />}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {loading && (
            <p role="status" className="muted">
              正在加载低相关论文…
            </p>
          )}
          {pages.error ? (
            <button
              type="button"
              className="secondary"
              onClick={() => void pages.mutate()}
            >
              重试加载低相关论文
            </button>
          ) : hasMore ? (
            <button
              type="button"
              className="secondary"
              disabled={loading}
              onClick={() => void pages.setSize(pages.size + 1).catch(() => {})}
            >
              加载更多低相关论文
            </button>
          ) : pages.data && rows.length === 0 ? (
            <p className="muted">没有待看的低相关论文</p>
          ) : null}
        </section>
      )}
    </div>
  );
}
