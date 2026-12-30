"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  GitCompareArrows,
  LoaderCircle,
  Maximize2,
  X,
} from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { paper as paperSchema, paperList, type Paper } from "@/shared";
import type { ParallelCompareResponseV1, ReaderEchoItemV1 } from "@/shared/reader-companion-v1";
import { annotationToken } from "@/shared/pdf-access";
import { locateEcho } from "./echo-location";
import { useResource } from "../api";
import { usePdfProgress } from "../library/use-pdf-progress";
import { useDesk } from "../desk/provider";
import { loadPdfJs } from "./pdf-viewer";
import { PdfLayout } from "./pdf-layout";
import { fetchParallelCompare } from "./companion-api";
import styles from "./companion.module.css";

type LoadedSecondaryPdf = {
  key: string;
  doc: PDFDocumentProxy;
  location: Awaited<ReturnType<typeof locateEcho>>;
  sizes: Array<{ width: number; height: number }>;
};

function SecondaryPdfPageCanvas({
  doc,
  page,
  scale,
  width,
  height,
  onPaint,
}: {
  doc: PDFDocumentProxy;
  page: number;
  scale: number;
  width: number;
  height: number;
  onPaint?: (success: boolean) => void;
}) {
  const t = useT("reader");
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const surface = canvasRef.current;
    if (!surface) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    let renderedPage: PDFPageProxy | undefined;
    void (async () => {
      try {
        const pdfPage = await doc.getPage(page);
        renderedPage = pdfPage;
        if (cancelled || !surface) return;
        const viewport = pdfPage.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        surface.width = Math.max(1, Math.round(viewport.width * dpr));
        surface.height = Math.max(1, Math.round(viewport.height * dpr));
        task = pdfPage.render({
          canvas: surface,
          viewport,
          transform: [dpr, 0, 0, dpr, 0, 0],
        });
        await task.promise;
        if (!cancelled) onPaint?.(true);
      } catch {
        if (!cancelled) onPaint?.(false);
      } finally {
        renderedPage?.cleanup();
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      renderedPage?.cleanup();
    };
  }, [doc, page, scale, onPaint]);

  useEffect(() => {
    const surface = canvasRef.current;
    return () => {
      if (surface) {
        surface.width = 0;
        surface.height = 0;
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{ width, height, display: "block" }}
      aria-label={t("rightPageCanvasAria", { page })}
    />
  );
}

export function ParallelPickerPopover({
  currentPaperId,
  activePaperId,
  onGlancePaper,
  onSelectPaper,
  onExitParallel,
}: {
  currentPaperId: string;
  activePaperId: string | null;
  onGlancePaper: (id: string, title: string) => void;
  onSelectPaper: (paperId: string) => void;
  onExitParallel: () => void;
}) {
  const t = useT("reader");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { session } = useDesk();
  const papersRes = useResource(open ? "/api/papers" : null, paperList, session);

  useEffect(() => {
    if (!open) return;
    function onOutside(event: PointerEvent) {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    window.addEventListener("pointerdown", onOutside);
    return () => window.removeEventListener("pointerdown", onOutside);
  }, [open]);

  const candidates = useMemo(() => {
    // Reuse the library list. Opening this picker must never contact a
    // publication service just to suggest papers with a shared direction or author.
    const papers = papersRes.data ?? [];
    const current = papers.find((p) => p.id === currentPaperId);
    const authors = new Set(
      current?.authors.map((name) => name.trim().toLowerCase()).filter(Boolean),
    );
    const directions = new Set(current?.directionIds);
    const list = papers.filter((p) => p.id !== currentPaperId);
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? list.filter(
          (p) =>
            p.title.toLowerCase().includes(needle) ||
            p.authors.some((a) => a.toLowerCase().includes(needle)),
        )
      : list;
    return filtered
      .map((paper) => ({
        paper,
        relation: paper.directionIds.some((id) => directions.has(id))
          ? t("relationSameDirection")
          : paper.authors.some((author) => authors.has(author.trim().toLowerCase()))
            ? t("relationSharedAuthor")
            : null,
      }))
      .sort(
        (a, b) =>
          Number(!!b.relation) - Number(!!a.relation) ||
          Number(b.paper.pdfStatus === "ready") - Number(a.paper.pdfStatus === "ready"),
      );
  }, [currentPaperId, papersRes.data, query, t]);

  return (
    <div ref={wrapRef} className={styles.echoWrap}>
      <button
        type="button"
        className={styles.parallelBtn}
        aria-pressed={Boolean(activePaperId)}
        aria-expanded={open}
        data-reader-parallel-btn="true"
        title={activePaperId ? t("exitParallelBtn") : t("parallelBtn")}
        onClick={() => {
          if (activePaperId) {
            onExitParallel();
            setOpen(false);
          } else {
            setOpen((prev) => !prev);
          }
        }}
      >
        <Columns2 aria-hidden="true" />
        <span>{activePaperId ? t("exitParallelBtn") : t("parallelBtn")}</span>
      </button>

      {open && !activePaperId && (
        <div
          className={styles.pickerPopover}
          role="dialog"
          aria-label={t("parallelPickerAria")}
          data-parallel-picker="true"
        >
          <div className={styles.popoverHeader}>
            <div>
              <strong>{t("parallelPickerTitle")}</strong>
              <small>{t("parallelPickerSub")}</small>
            </div>
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label={t("closePickerAria")}
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <div className={styles.pickerSearchWrap}>
            <input
              type="search"
              className={styles.pickerSearchInput}
              placeholder={t("searchParallelPlaceholder")}
              aria-label={t("searchParallelPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className={styles.pickerList}>
            {!papersRes.data ? (
              <div className={styles.echoEmpty}>{t("loadingLibrary")}</div>
            ) : candidates.length === 0 ? (
              <div className={styles.echoEmpty}>
                {t("noParallelCandidates")}
              </div>
            ) : (
              candidates.slice(0, 40).map(({ paper: item, relation }) => (
                <div key={item.id} className={styles.pickerRow}>
                  <button
                    type="button"
                    className={styles.pickerItem}
                    data-glance-candidate={item.id}
                    aria-label={t("glancePaperAria", { title: item.title })}
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                      onGlancePaper(item.id, item.title);
                    }}
                  >
                    <span className={styles.pickerItemTitle}>{item.title}</span>
                    <span className={styles.pickerItemMeta}>
                      {relation && <span>{relation}</span>}
                      {item.pdfStatus === "ready" && (
                        <span className={styles.pdfReadyDot} aria-hidden="true" />
                      )}
                      <span>
                        {item.pdfStatus === "ready"
                          ? t("localPdfReady")
                          : t("abstractCompare")}
                      </span>
                      {item.publishedAt && <span>· {item.publishedAt.slice(0, 4)}</span>}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={styles.paneMiniBtn}
                    aria-label={t("parallelPaperAria", { title: item.title })}
                    data-parallel-candidate={item.id}
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                      onSelectPaper(item.id);
                    }}
                  >
                    <Columns2 aria-hidden="true" />
                    <span>{t("parallelBtn")}</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ParallelCompareCapsule({
  leftPaperId,
  rightPaperId,
  leftTitle,
  rightTitle,
  initialCompare,
}: {
  leftPaperId: string;
  rightPaperId: string;
  leftTitle: string;
  rightTitle: string;
  initialCompare?: ParallelCompareResponseV1 | null;
}) {
  const t = useT("reader");
  const { locale } = useLocale();
  const [open, setOpen] = useState(Boolean(initialCompare));
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ParallelCompareResponseV1 | null>(initialCompare ?? null);
  const pairKey = `${leftPaperId}::${rightPaperId}`;
  const loadedPairRef = useRef<string | null>(initialCompare ? pairKey : null);
  const compareAbortRef = useRef<AbortController | null>(null);
  const compareSeqRef = useRef(0);

  useEffect(() => {
    if (loadedPairRef.current !== pairKey) {
      compareAbortRef.current?.abort();
      compareAbortRef.current = null;
      compareSeqRef.current += 1;
      setLoading(false);
      setData(initialCompare ?? null);
      setOpen(Boolean(initialCompare));
      loadedPairRef.current = initialCompare ? pairKey : null;
    }
  }, [initialCompare, pairKey]);

  useEffect(() => () => compareAbortRef.current?.abort(), []);

  async function toggleCompare() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (loading || (data && loadedPairRef.current === pairKey)) return;
    compareAbortRef.current?.abort();
    const controller = new AbortController();
    compareAbortRef.current = controller;
    const seq = ++compareSeqRef.current;
    const requestedPairKey = pairKey;
    setLoading(true);
    try {
      const res = await fetchParallelCompare(
        { leftPaperId, rightPaperId },
        { leftTitle, rightTitle },
        controller.signal,
        locale,
      );
      if (controller.signal.aborted || seq !== compareSeqRef.current) return;
      loadedPairRef.current = requestedPairKey;
      setData(res);
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
    } finally {
      if (seq === compareSeqRef.current) {
        setLoading(false);
      }
    }
  }

  return (
    <div className={styles.compareFloatingAnchor}>
      <button
        type="button"
        className={styles.comparePillBtn}
        aria-expanded={open}
        data-parallel-compare-pill="true"
        onClick={() => void toggleCompare()}
      >
        <GitCompareArrows aria-hidden="true" />
        <span>{t("compareDiffBtn")}</span>
      </button>

      {open && (
        <section
          className={styles.compareCard}
          aria-label={t("compareCardAria")}
          data-parallel-compare-card="true"
        >
          <div className={styles.popoverHeader}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <strong>{t("compareCardTitle")}</strong>
              {data?.offlineFallback && (
                <span className={styles.offlinePill}>
                  {t("compareOfflineBadge")}
                </span>
              )}
            </div>
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label={t("closeCompareAria")}
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>

          <div className={styles.compareRows}>
            {loading ? (
              <div className={styles.loadingInline} role="status">
                <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                <span>{t("compareLoading")}</span>
              </div>
            ) : (
              data?.rows.map((row) => (
                <div
                  key={row.dimension}
                  className={styles.compareRow}
                  data-compare-dimension={row.dimension}
                >
                  <span className={styles.compareRowLabel}>{row.label}</span>
                  <div className={styles.compareCols}>
                    <div className={styles.compareSide}>
                      <span className={styles.compareSideLabel} title={data.leftTitle}>
                        {t("compareLeftPrefix", { title: data.leftTitle })}
                      </span>
                      {row.leftSummary}
                    </div>
                    <div className={styles.compareSide}>
                      <span className={styles.compareSideLabel} title={data.rightTitle}>
                        {t("compareRightPrefix", { title: data.rightTitle })}
                      </span>
                      {row.rightSummary}
                    </div>
                  </div>
                  <div className={styles.compareDeltaLine}>
                    <strong>{t("compareKeyDelta")}</strong>
                    {row.keyDelta}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}

export function SecondaryParallelPane({
  paperId,
  echo,
  onTitleResolved,
  onClose,
}: {
  paperId: string;
  echo?: ReaderEchoItemV1;
  onTitleResolved?: (title: string) => void;
  onClose: () => void;
}) {
  const t = useT("reader");
  const { session } = useDesk();
  const paperRes = useResource(
    `/api/papers/${encodeURIComponent(paperId)}`,
    paperSchema,
    session,
  );
  const secondaryPaper: Paper | undefined = paperRes.data;
  usePdfProgress(secondaryPaper, session, paperRes.mutate);
  // Plain comparisons only depend on the PDF revision, not edits to metadata.
  const echoPaper = echo ? secondaryPaper : undefined;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<LoadedSecondaryPdf | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [painted, setPainted] = useState<boolean | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (secondaryPaper?.title) onTitleResolved?.(secondaryPaper.title);
  }, [onTitleResolved, secondaryPaper?.title]);

  const hasPdf = secondaryPaper?.pdfStatus === "ready";
  const revision =
    typeof secondaryPaper?.metadata.pdfSha256 === "string"
      ? secondaryPaper.metadata.pdfSha256
      : secondaryPaper?.pdfPath;
  const pdfVersion =
    typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision)
      ? revision
      : null;
  const attachment = secondaryPaper && annotationToken(secondaryPaper);
  const pdfKey = `${session}:${attachment ?? `${paperId}:${revision}`}`;
  if (!hasPdf && loaded !== null) {
    setLoaded(null);
  }

  useEffect(() => {
    if (!hasPdf) return;
    const controller = new AbortController();
    let cancelled = false;
    let loadingTask: ReturnType<(typeof import("pdfjs-dist"))["getDocument"]> | undefined;

    void (async () => {
      try {
        const pdfjs = await loadPdfJs();
        if (cancelled) return;
        loadingTask = pdfjs.getDocument({
          url:
            `/api/papers/${encodeURIComponent(paperId)}/pdf` +
            (pdfVersion ? `?v=${pdfVersion}` : ""),
          httpHeaders: { "X-Library-Session": session },
          verbosity: pdfjs.VerbosityLevel.ERRORS,
        });
        const doc = await loadingTask.promise;
        if (cancelled) return;
        const initialCount = Math.min(doc.numPages, 3);
        const initialBatch = await Promise.all(
          Array.from({ length: initialCount }, async (_, i) => {
            const p = await doc.getPage(i + 1);
            try {
              const vp = p.getViewport({ scale: 1 });
              return { width: vp.width, height: vp.height };
            } finally {
              p.cleanup();
            }
          }),
        );
        if (cancelled) return;
        const fallbackSize = initialBatch[0] ?? { width: 612, height: 792 };
        const sizes: Array<{ width: number; height: number }> = Array.from(
          { length: doc.numPages },
          (_, i) => initialBatch[i] ?? { ...fallbackSize },
        );
        const location = echo && echoPaper && pdfVersion
          ? await locateEcho(doc, echoPaper, echo, session, controller.signal).catch(() => null)
          : null;
        if (cancelled) return;
        if (location) sizes[location.page - 1] = location.size;
        setPainted(null);
        setLoadFailed(false);
        setCurrentPage(location?.page ?? 1);
        setLoaded({ key: pdfKey, doc, sizes, location });
        const containerW = scrollRef.current?.clientWidth ?? 560;
        const firstW = sizes[0]?.width ?? 612;
        if (containerW > 120) {
          setScale(Math.max(0.45, Math.min(1.6, (containerW - 36) / firstW)));
        }

        if (doc.numPages > initialCount) {
          for (
            let start = initialCount + 1;
            start <= doc.numPages && !cancelled;
            start += 16
          ) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (cancelled) return;
            const batch = await Promise.all(
              Array.from(
                { length: Math.min(16, doc.numPages - start + 1) },
                async (_, i) => {
                  const p = await doc.getPage(start + i);
                  try {
                    const vp = p.getViewport({ scale: 1 });
                    return { index: start + i - 1, width: vp.width, height: vp.height };
                  } finally {
                    p.cleanup();
                  }
                },
              ),
            );
            if (cancelled) return;
            setLoaded((prev) => {
              if (!prev || prev.key !== pdfKey) return prev;
              let changed = false;
              const nextSizes = prev.sizes.slice();
              for (const item of batch) {
                const cur = nextSizes[item.index];
                if (
                  !cur ||
                  Math.abs(cur.width - item.width) > 0.5 ||
                  Math.abs(cur.height - item.height) > 0.5
                ) {
                  nextSizes[item.index] = {
                    width: item.width,
                    height: item.height,
                  };
                  changed = true;
                }
              }
              return changed ? { ...prev, sizes: nextSizes } : prev;
            });
          }
        }
      } catch {
        if (!cancelled) setLoadFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      void loadingTask?.destroy().catch(() => {});
    };
  }, [echo, echoPaper, hasPdf, paperId, pdfKey, pdfVersion, session]);

  const activePdf = loaded?.key === pdfKey ? loaded : null;
  const totalPages = activePdf?.sizes.length ?? 0;
  const location = activePdf?.location;
  const unavailable = paperRes.error || loadFailed || (secondaryPaper && !hasPdf) || painted === false;
  const verified = !unavailable && location && painted;

  // Only move the secondary scroller, once per opening. Center the passage
  // when the page is taller than the pane; leave later user scrolls alone.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !location) return;
    const target = scroller.querySelector(`[data-secondary-page="${location.page}"]`);
    if (!target) return;
    const box = target.getBoundingClientRect();
    const offset = Math.min(
      Math.max(0, box.height - scroller.clientHeight),
      Math.max(0, location.rects[0].y * box.height - scroller.clientHeight / 2),
    );
    scroller.scrollTop += box.top - scroller.getBoundingClientRect().top + offset;
  }, [location]);

  // Track visible page via IntersectionObserver + rAF instead of full-DOM onScroll getBoundingClientRect
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !activePdf || totalPages === 0) return;
    const visible = new Set<HTMLElement>();
    let frame = 0;
    const report = () => {
      const { top, bottom } = scroller.getBoundingClientRect();
      let bestPage = 0;
      let maxPixels = 0;
      for (const node of visible) {
        const bounds = node.getBoundingClientRect();
        const pixels =
          Math.min(bottom, bounds.bottom) - Math.max(top, bounds.top);
        if (pixels > maxPixels) {
          maxPixels = pixels;
          bestPage = Number(node.dataset.secondaryPage) || bestPage;
        }
      }
      if (bestPage > 0) {
        setCurrentPage((prev) => (prev === bestPage ? prev : bestPage));
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!(target instanceof HTMLElement)) continue;
          if (isIntersecting) visible.add(target);
          else visible.delete(target);
        }
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(report);
      },
      { root: scroller },
    );
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller
      .querySelectorAll<HTMLElement>("[data-secondary-page]")
      .forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [activePdf, totalPages]);

  function jumpToPage(nextPage: number) {
    if (!totalPages) return;
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    const node = scrollRef.current?.querySelector<HTMLElement>(
      `[data-secondary-page="${clamped}"]`,
    );
    node?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function adjustZoom(delta: number) {
    setScale((prev) => Math.max(0.4, Math.min(2.4, Math.round((prev + delta) * 100) / 100)));
  }

  return (
    <section
      className={styles.parallelRightPane}
      aria-label={t("parallelPaneAria")}
      data-parallel-right-pane="true"
    >
      <header className={styles.paneSubBar}>
        <span
          className={styles.paneSubTitle}
          title={secondaryPaper?.title ?? t("loadingComparePaper")}
        >
          {secondaryPaper?.title ?? t("loadingComparePaper")}
        </span>

        {totalPages > 0 && (
          <div
            className={styles.paneMiniControls}
            aria-label={t("rightControlsAria")}
          >
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label={t("rightZoomOutAria")}
              onClick={() => adjustZoom(-0.15)}
            >
              −
            </button>
            <span>{Math.round(scale * 100)}%</span>
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label={t("rightZoomInAria")}
              onClick={() => adjustZoom(0.15)}
            >
              +
            </button>
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label={t("rightPrevPageAria")}
              disabled={currentPage <= 1}
              onClick={() => jumpToPage(currentPage - 1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <span>
              {currentPage}/{totalPages}
            </span>
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label={t("rightNextPageAria")}
              disabled={currentPage >= totalPages}
              onClick={() => jumpToPage(currentPage + 1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}

        <Link
          href={`/reader/${encodeURIComponent(paperId)}`}
          className={styles.paneMiniBtn}
          aria-label={t("openRightFullscreenAria")}
          title={t("openRightFullscreenTitle")}
        >
          <Maximize2 aria-hidden="true" />
        </Link>
        <button
          type="button"
          className={styles.paneMiniBtn}
          aria-label={t("closeParallelPaneAria")}
          title={t("closeParallelPaneTitle")}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </header>

      {echo && (unavailable || (activePdf && (!location || painted))) && (
        <div className={styles.echoLocation} role="status"
          data-echo-location={verified ? "verified" : "unverified"}>
          {unavailable ? t("echoUnavailable")
            : verified ? t("echoLocated", { page: location.page })
            : t(echo.kind === "paper_snippet" && echo.page ? "echoCannotLocate" : "echoNoAnchor")}
        </div>
      )}
      <div ref={scrollRef} className={styles.secondaryScroll}>
        {!secondaryPaper && paperRes.error && echo ? null : !secondaryPaper ? (
          <div className={styles.loadingInline} role="status">
            <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
            <span>{t("loadingComparePaper")}</span>
          </div>
        ) : hasPdf && !loadFailed ? (
          !activePdf ? (
            <div className={styles.loadingInline} role="status">
              <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
              <span>{t("renderingComparePdf")}</span>
            </div>
          ) : (
            <PdfLayout
              secondary
              viewport={scrollRef}
              documentKey={activePdf.key}
              scale={scale}
              sizes={activePdf.sizes}
              onPage={setCurrentPage}
            >
              {activePdf.sizes.map((size, idx) => {
                const p = idx + 1;
                const width = Math.round(size.width * scale);
                const height = Math.round(size.height * scale);
                return (
                  <div
                    key={p}
                    data-secondary-page={p}
                    className={styles.secondaryPageBox}
                    style={{ width, height }}
                  >
                    {Math.abs(p - currentPage) <= 2 && (
                      <SecondaryPdfPageCanvas
                        doc={activePdf.doc}
                        page={p}
                        scale={scale}
                        width={width}
                        height={height}
                        onPaint={location?.page === p ? setPainted : undefined}
                      />
                    )}
                    {verified && location.page === p && location.rects.map((rect, i) => (
                      <span key={i} aria-hidden="true" data-echo-rect="" className={styles.echoRect}
                        style={{
                          left: `${rect.x * 100}%`, top: `${rect.y * 100}%`,
                          width: `${rect.width * 100}%`, height: `${rect.height * 100}%`,
                        }}
                      />
                    ))}
                  </div>
                );
              })}
            </PdfLayout>
          )
        ) : (
          <article className={styles.secondaryFallbackCard}>
            <span className={styles.notInLibBadge}>
              {secondaryPaper.pdfStatus === "downloading"
                ? t("fetchingPdf")
                : loadFailed ? t("comparePdfFailedBadge") : t("compareNoPdfBadge")}
            </span>
            <h3>{secondaryPaper.title}</h3>
            {secondaryPaper.authors.length > 0 && (
              <small>{secondaryPaper.authors.join(", ")}</small>
            )}
            {typeof secondaryPaper.metadata.aiTldr === "string" &&
              secondaryPaper.metadata.aiTldr.trim() && (
                <p className={styles.glanceDigest}>{secondaryPaper.metadata.aiTldr.trim()}</p>
              )}
            <p>
              {secondaryPaper.abstract?.trim() ||
                t("compareNoAbstractFallback")}
            </p>
          </article>
        )}
      </div>
    </section>
  );
}
