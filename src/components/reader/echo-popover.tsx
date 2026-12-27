"use client";

import { useEffect, useRef, useState } from "react";
import { Columns2, Eye, Library, NotebookPen, X } from "lucide-react";
import { useT } from "@/i18n/client/use-t";
import type { ReaderEchoItemV1, ReaderEchoResponseV1 } from "@/shared/reader-companion-v1";
import { fetchLibraryEcho } from "./companion-api";
import styles from "./companion.module.css";

const ECHO_KIND_KEYS: Record<
  ReaderEchoItemV1["kind"],
  "echoKindHighlight" | "echoKindNote" | "echoKindSnippet"
> = {
  highlight: "echoKindHighlight",
  note: "echoKindNote",
  paper_snippet: "echoKindSnippet",
};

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
  const t = useT("reader");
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
        aria-label={
          count > 0
            ? t("echoBtnWithCountAria", { count })
            : t("echoBtnLabel")
        }
        onClick={() => setOpen((prev) => !prev)}
      >
        <Library aria-hidden="true" />
        <span>{t("echoBtnLabel")}</span>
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
          aria-label={t("echoPopoverTitle")}
          data-reader-echo-popover="true"
        >
          <div className={styles.popoverHeader}>
            <div>
              <strong>{t("echoPopoverTitle")}</strong>
              <small>{t("echoPopoverSub", { page: currentPage })}</small>
            </div>
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label={t("closeEchoAria")}
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>

          {loading && (
            <div className={styles.echoEmpty} role="status">
              {t("echoSearching")}
            </div>
          )}
          {warming && (
            <div className={styles.echoEmpty} data-echo-warming="true" role="status">
              {t("echoWarming")}
              <button
                type="button"
                className="secondary"
                onClick={() => setRefresh((n) => n + 1)}
              >
                {t("echoRetrySearch")}
              </button>
            </div>
          )}
          {!loading && !warming && count === 0 && (
            <div className={styles.echoEmpty} data-echo-empty="true">
              {t("echoEmpty")}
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
                      {t(ECHO_KIND_KEYS[item.kind])}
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
                    {item.page != null && (
                      <span>{t("pageLabel", { page: item.page })}</span>
                    )}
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
                        aria-label={t("glancePaperAria", {
                          title: item.paperTitle,
                        })}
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
                        aria-label={t("parallelPaperAria", {
                          title: item.paperTitle,
                        })}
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
                        aria-label={t("quoteIntoNoteAria")}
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
