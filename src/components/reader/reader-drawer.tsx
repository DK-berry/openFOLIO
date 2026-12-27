"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Highlighter,
  Images,
  ListTree,
  Search,
} from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useT } from "@/i18n/client/use-t";
import type { Highlight } from "@/shared";
import { AnnotationIndex, type AnnotationActions } from "./annotation-index";
import {
  readOutlineWithFallback,
  readPageText,
  searchPage,
  type OutlineItem,
  type OutlineResult,
  type PageText,
  type SearchMatch,
} from "./pdf-content";
import type { PageRect } from "./types";
import styles from "./reader.module.css";

const TABS = [
  { id: "outline", labelKey: "tabOutline", icon: ListTree },
  { id: "thumbnails", labelKey: "tabThumbnails", icon: Images },
  { id: "search", labelKey: "tabSearch", icon: Search },
  { id: "annotations", labelKey: "tabAnnotations", icon: Highlighter },
] as const;

export type DrawerTab = (typeof TABS)[number]["id"];

function OutlineTree({
  items,
  active,
  currentPage,
  jump,
  depth = 0,
}: {
  items: OutlineItem[];
  active: OutlineItem | null;
  currentPage: number;
  jump: (page: number) => void;
  depth?: number;
}) {
  return (
    <ul className={styles.outlineList} data-outline-level={depth}>
      {items.map((item, index) => (
        <li key={index}>
          <OutlineBranch
            item={item}
            active={active}
            currentPage={currentPage}
            jump={jump}
            depth={depth}
          />
        </li>
      ))}
    </ul>
  );
}

function OutlineBranch({
  item,
  active,
  currentPage,
  jump,
  depth,
}: {
  item: OutlineItem;
  active: OutlineItem | null;
  currentPage: number;
  jump: (page: number) => void;
  depth: number;
}) {
  const t = useT("reader");
  const [expand, setExpand] = useState(true);
  const hasChildren = item.children.length > 0;
  return (
    <>
      <div className={styles.outlineRow} data-outline-depth={depth}>
        {hasChildren ? (
          <button
            type="button"
            className={styles.outlineToggle}
            aria-label={
              expand ? t("collapseSuboutline") : t("expandSuboutline")
            }
            aria-expanded={expand}
            onClick={() => setExpand((open) => !open)}
          >
            <ChevronRight
              className={expand ? styles.expandedArrow : undefined}
            />
          </button>
        ) : (
          <span className={styles.outlineSpacer} aria-hidden="true" />
        )}
        <button
          type="button"
          className={
            depth === 0 ? styles.outlineTitleTop : styles.outlineTitleNested
          }
          data-outline-title="true"
          disabled={item.page == null}
          aria-current={active === item ? "location" : undefined}
          onClick={() => {
            if (item.page != null) jump(item.page);
          }}
        >
          {item.title}
        </button>
      </div>
      {expand && hasChildren && (
        <OutlineTree
          items={item.children}
          active={active}
          currentPage={currentPage}
          jump={jump}
          depth={depth + 1}
        />
      )}
    </>
  );
}

function activeSection(items: OutlineItem[], page: number): OutlineItem | null {
  let active: OutlineItem | null = null;
  for (const item of items) {
    if (
      item.page != null &&
      item.page <= page &&
      item.page >= (active?.page ?? 0)
    )
      active = item;
    const child = activeSection(item.children, page);
    if (child?.page != null && child.page >= (active?.page ?? 0))
      active = child;
  }
  return active;
}

function Thumbnail({
  doc,
  page,
  active,
  count,
  jump,
}: {
  doc: PDFDocumentProxy;
  page: number;
  active: boolean;
  count: number;
  jump: (page: number) => void;
}) {
  const t = useT("reader");
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  useEffect(() => {
    const element = button.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      {
        root: element.closest(`.${styles.drawerBody}`),
      },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const surface = canvas.current;
    if (!visible || !surface) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    void (async () => {
      try {
        const pdfPage = await doc.getPage(page);
        if (cancelled) return;
        const natural = pdfPage.getViewport({ scale: 1 });
        const viewport = pdfPage.getViewport({ scale: 120 / natural.width });
        setRatio(natural.width / natural.height);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        surface.width = Math.round(viewport.width * dpr);
        surface.height = Math.round(viewport.height * dpr);
        task = pdfPage.render({
          canvas: surface,
          viewport,
          transform: [dpr, 0, 0, dpr, 0, 0],
        });
        await task.promise;
      } catch {
        // Leave the page number usable if the thumbnail cannot render.
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, visible]);

  return (
    <button
      ref={button}
      type="button"
      className={styles.thumbnail}
      aria-current={active ? "page" : undefined}
      aria-label={
        count
          ? t("thumbnailWithCountAria", { page, count })
          : t("thumbnailAria", { page })
      }
      onClick={() => jump(page)}
    >
      <span
        className={styles.thumbnailPaper}
        style={{ aspectRatio: ratio ?? 612 / 792 }}
      >
        {visible && <canvas ref={canvas} aria-hidden="true" />}
      </span>
      <span>
        {t("pageLabel", { page })}
        {count > 0 && <small className={styles.annotationCount}>{count}</small>}
      </span>
    </button>
  );
}

export function ReaderDrawer({
  open,
  tab,
  onTab,
  doc,
  currentPage,
  highlights,
  onJumpPage,
  onSearchRects,
  ...annotationActions
}: AnnotationActions & {
  open: boolean;
  tab: DrawerTab;
  onTab: (tab: DrawerTab) => void;
  doc: PDFDocumentProxy | null;
  currentPage: number;
  highlights: Highlight[];
  onJumpPage: (page: number, rects?: PageRect[]) => void;
  onSearchRects: (rects: Map<number, PageRect[]>) => void;
}) {
  const t = useT("reader");
  const [outline, setOutline] = useState<{
    doc: PDFDocumentProxy;
    result: OutlineResult | null;
    error: boolean;
  } | null>(null);
  const [outlineRetry, setOutlineRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<SearchMatch | null>(null);
  const [index, setIndex] = useState<{
    doc: PDFDocumentProxy;
    pages: PageText[];
    done: boolean;
  } | null>(null);
  const hasQuery = Boolean(query.trim());
  const currentPageRef = useRef(currentPage);
  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    if (!doc || !open || tab !== "outline") return;
    if (outline?.doc === doc && !outline.error && outline.result) return;
    let cancelled = false;
    void readOutlineWithFallback(doc)
      .then((result) => {
        if (!cancelled) setOutline({ doc, result, error: false });
      })
      .catch(() => {
        if (!cancelled) setOutline({ doc, result: null, error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [doc, open, tab, outlineRetry, outline]);

  useEffect(() => {
    if (!doc || !hasQuery) return;
    if (index?.doc === doc && index.done) return;
    let cancelled = false;
    const source = doc;
    async function loadPages() {
      const anchor = Math.max(
        1,
        Math.min(source.numPages, currentPageRef.current),
      );
      // Prioritize current page and immediate neighbors first, then remaining pages in order
      const order: number[] = [];
      const visited = new Set<number>();
      for (const offset of [0, 1, -1, 2, -2]) {
        const p = anchor + offset;
        if (p >= 1 && p <= source.numPages && !visited.has(p)) {
          visited.add(p);
          order.push(p);
        }
      }
      for (let p = 1; p <= source.numPages; p++) {
        if (!visited.has(p)) order.push(p);
      }
      const pagesByNum = new Map<number, PageText>();
      for (let i = 0; i < order.length && !cancelled; i += 4) {
        const slice = order.slice(i, i + 4);
        const batch = await Promise.allSettled(
          slice.map((pageNum) => source.getPage(pageNum).then(readPageText)),
        );
        if (cancelled) return;
        for (const result of batch) {
          if (result.status === "fulfilled") {
            pagesByNum.set(result.value.page, result.value);
          }
        }
        const sorted = Array.from(pagesByNum.values()).sort(
          (a, b) => a.page - b.page,
        );
        setIndex({
          doc: source,
          pages: sorted,
          done: i + 4 >= order.length,
        });
      }
    }
    void loadPages();
    return () => {
      cancelled = true;
    };
  }, [doc, hasQuery, index?.doc, index?.done]);

  const matches = useMemo(
    () =>
      index?.doc === doc && hasQuery
        ? index.pages.flatMap((page) => searchPage(page, query))
        : [],
    [doc, hasQuery, index, query],
  );
  const selectedIndex = selected
    ? matches.findIndex(
        (match) =>
          match.page === selected.page && match.offset === selected.offset,
      )
    : -1;
  const activeIndex = Math.max(0, selectedIndex);
  const searchRects = useMemo(() => {
    const grouped = new Map<number, PageRect[]>();
    for (const match of matches) {
      const rects = grouped.get(match.page) ?? [];
      rects.push(...match.rects);
      grouped.set(match.page, rects);
    }
    return grouped;
  }, [matches]);
  useEffect(() => {
    onSearchRects(searchRects);
  }, [onSearchRects, searchRects]);

  function visit(index: number) {
    const match = matches[index];
    if (!match) return;
    setSelected(match);
    onJumpPage(match.page, match.rects);
  }

  const counts = useMemo(() => {
    const pages = new Map<number, number>();
    for (const h of highlights) pages.set(h.page, (pages.get(h.page) ?? 0) + 1);
    return pages;
  }, [highlights]);
  const matchedOutline = outline?.doc === doc ? outline : null;
  const outlineItems = matchedOutline?.result?.items ?? null;
  const outlineSource = matchedOutline?.result?.source ?? null;

  return (
    <aside
      className={styles.drawerPane}
      hidden={!open}
      aria-label={t("drawerAria")}
    >
      <div
        className={styles.drawerTabs}
        role="tablist"
        aria-label={t("drawerTabsAria")}
      >
        {TABS.map(({ id, labelKey, icon: Icon }) => (
          <button
            key={id}
            id={`reader-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls="reader-drawer-panel"
            onClick={() => onTab(id)}
          >
            <Icon aria-hidden="true" />
            {t(labelKey)}
          </button>
        ))}
      </div>
      <div
        className={styles.drawerBody}
        role="tabpanel"
        id="reader-drawer-panel"
        aria-labelledby={`reader-tab-${tab}`}
      >
        {tab === "annotations" ? (
          <AnnotationIndex highlights={highlights} {...annotationActions} />
        ) : !doc ? (
          <p className={styles.drawerEmpty}>{t("pdfReadyToBrowse")}</p>
        ) : tab === "outline" ? (
          matchedOutline?.error ? (
            <div className={styles.drawerEmpty}>
              <p>{t("outlineLoadFailed")}</p>
              <button
                type="button"
                className={styles.popBtn}
                style={{ marginTop: 8 }}
                onClick={() => {
                  setOutline(null);
                  setOutlineRetry((n) => n + 1);
                }}
              >
                {t("retryOutline")}
              </button>
            </div>
          ) : outlineItems?.length ? (
            <>
              {outlineSource === "extracted" && (
                <div className={styles.outlineSourceBar}>
                  <span className={styles.outlineSourceTag}>
                    {t("outlineExtractedTag")}
                  </span>
                </div>
              )}
              <OutlineTree
                items={outlineItems}
                active={activeSection(outlineItems, currentPage)}
                currentPage={currentPage}
                jump={onJumpPage}
              />
            </>
          ) : (
            <p className={styles.drawerEmpty}>
              {outlineItems ? t("outlineUnavailable") : t("outlineLoading")}
            </p>
          )
        ) : tab === "thumbnails" ? (
          <div className={styles.thumbnails}>
            {Array.from({ length: doc.numPages }, (_, index) => {
              const page = index + 1;
              return (
                <Thumbnail
                  key={page}
                  doc={doc}
                  page={page}
                  active={page === currentPage}
                  count={counts.get(page) ?? 0}
                  jump={onJumpPage}
                />
              );
            })}
          </div>
        ) : (
          <>
            <form
              className={styles.searchForm}
              onSubmit={(event) => {
                event.preventDefault();
                visit(activeIndex);
              }}
            >
              <Search aria-hidden="true" />
              <input
                type="search"
                aria-label={t("searchPdfPlaceholder")}
                placeholder={t("searchPdfPlaceholder")}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelected(null);
                }}
              />
            </form>
            {hasQuery && (
              <>
                <div className={styles.searchControls}>
                  <button
                    type="button"
                    disabled={!matches.length}
                    onClick={() =>
                      visit((activeIndex - 1 + matches.length) % matches.length)
                    }
                  >
                    {t("prevMatch")}
                  </button>
                  <span role="status">
                    {t("matchProgress", {
                      current: matches.length ? activeIndex + 1 : 0,
                      total: matches.length,
                    })}
                  </span>
                  <button
                    type="button"
                    disabled={!matches.length}
                    onClick={() => visit((activeIndex + 1) % matches.length)}
                  >
                    {t("nextMatch")}
                  </button>
                </div>
                <ul className={styles.searchResults}>
                  {matches.map((match, index) => (
                    <li key={`${match.page}-${match.offset}`}>
                      <button
                        type="button"
                        aria-current={
                          activeIndex === index ? "true" : undefined
                        }
                        onClick={() => visit(index)}
                      >
                        <b>{t("pageLabel", { page: match.page })}</b>
                        <span>{match.snippet}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {!index?.done || index.doc !== doc ? (
                  <p className={styles.drawerEmpty}>{t("searchingPdf")}</p>
                ) : (
                  !matches.length && (
                    <p className={styles.drawerEmpty}>{t("noSearchMatches")}</p>
                  )
                )}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
