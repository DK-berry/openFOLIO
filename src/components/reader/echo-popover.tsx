"use client";

import { useEffect, useRef, useState } from "react";
import { Columns2, Eye, Library, NotebookPen, X } from "lucide-react";
import type { ReaderEchoItemV1, ReaderEchoResponseV1 } from "@/shared/reader-companion-v1";
import { ECHO_KIND_LABELS, fetchLibraryEcho } from "./companion-api";
import styles from "./companion.module.css";

export type EchoPopoverProps = {
  paperId: string;
  currentPage: number;
  initialItems?: ReaderEchoItemV1[];
  onGlancePaper: (item: ReaderEchoItemV1) => void;
  onParallelPaper: (paperId: string) => void;
  onQuoteEcho: (item: ReaderEchoItemV1) => void;
};

export function EchoPopover({
  paperId,
  currentPage,
  initialItems,
  onGlancePaper,
  onParallelPaper,
  onQuoteEcho,
}: EchoPopoverProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [fetched, setFetched] = useState<ReaderEchoResponseV1>();
  const [refresh, setRefresh] = useState(0);

  // Silent debounced local FTS5 echo lookup as user turns pages. Never pops up automatically.
  useEffect(() => {
    if (initialItems) return;
    const controller = new AbortController();
    let delay = 550;
    const lookup = () => {
      void fetchLibraryEcho(paperId, currentPage, undefined, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setFetched(res);
          // Keep partial hits. Limit background work to three further reads.
          if (res.warming && delay < 4400) {
            delay *= 2;
            timer = window.setTimeout(lookup, delay);
          }
        })
        .catch(() => {
          // Silent degradation
        });
    };
    let timer = window.setTimeout(lookup, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [currentPage, initialItems, paperId, refresh]);

  const current = fetched?.paperId === paperId && fetched.page === currentPage ? fetched : undefined;
  const items = initialItems ?? current?.items ?? [];
  const loading = !initialItems && !current;
  const warming = !initialItems && current?.warming;

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !wrapRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    window.addEventListener("pointerdown", handleOutside);
    return () => window.removeEventListener("pointerdown", handleOutside);
  }, [open]);

  const count = items.length;

  return (
    <div ref={wrapRef} className={styles.echoWrap}>
      <button
        type="button"
        className={styles.echoBadgeBtn}
        data-reader-echo-btn="true"
        data-has-items={count > 0 ? "true" : "false"}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={count > 0 ? `库内回响，共 ${count} 条相关记录` : "库内回响"}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Library aria-hidden="true" />
        <span>库内回响</span>
        {count > 0 && (
          <span className={styles.echoCountPill} data-echo-count={count}>
            {count}
          </span>
        )}
      </button>

      {open && (
        <div
          className={styles.echoPopover}
          role="dialog"
          aria-label="库内随行回响"
          data-reader-echo-popover="true"
        >
          <div className={styles.popoverHeader}>
            <div>
              <strong>库内随行回响</strong>
              <small>基于当前第 {currentPage} 页，仅检索你的本地文献与笔记</small>
            </div>
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label="收起库内回响"
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>

          {loading && <div className={styles.echoEmpty} role="status">正在检索本页…</div>}
          {warming && (
            <div className={styles.echoEmpty} data-echo-warming="true" role="status">
              本地索引正在更新，结果可能不完整。
              <button type="button" className="secondary" onClick={() => setRefresh((n) => n + 1)}>
                重新检索
              </button>
            </div>
          )}
          {!loading && !warming && count === 0 && (
            <div className={styles.echoEmpty} data-echo-empty="true">
              本页暂未匹配到库内其他文献的相似高亮或笔记。继续翻页阅读时，系统会在后台静默留意关联线索。
            </div>
          )}
          {count > 0 && (
            <div className={styles.echoList}>
              {items.map((item) => (
                <article
                  key={item.id}
                  className={styles.echoCard}
                  data-echo-item={item.id}
                >
                  <div className={styles.echoCardTop}>
                    <span className={styles.echoKindPill}>
                      {ECHO_KIND_LABELS[item.kind]}
                    </span>
                    <button
                      type="button"
                      className={styles.echoSourceTitle}
                      title={item.paperTitle}
                      onClick={() => {
                        setOpen(false);
                        onGlancePaper(item);
                      }}
                    >
                      {item.paperTitle}
                    </button>
                    {item.page != null && <span>第 {item.page} 页</span>}
                  </div>

                  <p className={styles.echoExcerpt}>{item.excerpt}</p>

                  <div className={styles.echoActionsRow}>
                    <div className={styles.echoTerms}>
                      {item.matchedTerms.slice(0, 3).map((term) => (
                        <span key={term} className={styles.echoTermChip}>
                          {term}
                        </span>
                      ))}
                    </div>

                    <div className={styles.echoBtnGroup}>
                      <button
                        type="button"
                        className={styles.paneMiniBtn}
                        aria-label={`轻瞥《${item.paperTitle}》`}
                        onClick={() => {
                          setOpen(false);
                          onGlancePaper(item);
                        }}
                      >
                        <Eye aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={styles.paneMiniBtn}
                        aria-label={`并排对照《${item.paperTitle}》`}
                        onClick={() => {
                          setOpen(false);
                          onParallelPaper(item.paperId);
                        }}
                      >
                        <Columns2 aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={styles.paneMiniBtn}
                        aria-label="摘入当前笔记"
                        onClick={() => {
                          onQuoteEcho(item);
                          setOpen(false);
                        }}
                      >
                        <NotebookPen aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
